import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ServiceError, businessDate, check, minorAmount, requiredText } from "./error.mjs";
import { digest } from "./store.mjs";

const SYSTEM = "commerce";
const DAY = 86_400_000;
const minute = 60_000;
const fixtureOffers = [
  { id: "fixture-month", version: 1, title: "测试家庭会员（月）", currency: "CNY", amount_minor: 1900,
    period: "month", features: ["共同目标", "30 天现金日历", "生活指南免广告"], monthly_intakes: 120 },
  { id: "fixture-year", version: 1, title: "测试家庭会员（年）", currency: "CNY", amount_minor: 19900,
    period: "year", features: ["共同目标", "30 天现金日历", "生活指南免广告"], monthly_intakes: 120 },
];
const free = Object.freeze({
  tier: "free", chapters: 4, replay: true, basic_ledger: true, cash_days: 14, care: true, eggs: true,
  archive: true, exports: true, revoke: true, basic_reminders: true,
});
const sha = (value) => createHash("sha256").update(value).digest("hex");
const mac = (secret, value) => createHmac("sha256", secret).update(value).digest("hex");
const hasSecret = (value) => typeof value === "string" && Buffer.byteLength(value) >= 32;
const nowISO = (milliseconds) => new Date(milliseconds).toISOString();
const dateTime = (value, field) => {
  check(typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    422, "invalid_time", `${field} 需要带时区的时点`);
  businessDate(value.slice(0, 10), field);
  const parsed = Date.parse(value);
  check(Number.isFinite(parsed), 422, "invalid_time", `${field} 的时点无效`);
  return parsed;
};
const integer = (value, field, low, high) => {
  check(Number.isSafeInteger(value) && value >= low && value <= high, 422, "invalid_field",
    `${field} 须为 ${low}–${high} 的整数`);
  return value;
};
const allowedId = (value, field = "编号") => {
  check(typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,119}$/.test(value),
    422, "invalid_id", `${field}格式无效`);
  return value;
};

function equalHex(provided, expected) {
  return typeof provided === "string" && /^[a-fA-F0-9]{64}$/.test(provided) &&
    timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex"));
}

function httpsDestination(value, allowedHosts) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
      (!allowedHosts || allowedHosts.includes(url.hostname))) return url;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw new ServiceError(422, "invalid_destination", "渠道地址不在已核准的 HTTPS 范围");
}

function advancePeriod(start, period) {
  const date = new Date(start);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + (period === "year" ? 12 : 1));
  const limit = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, limit));
  return date.valueOf();
}

export function paymentSignature(secret, timestamp, payload) {
  return mac(secret, `chicken-egg/payment/v1:${timestamp}:${digest(payload)}`);
}

export function createCommerce({
  store, householdOf = (actor) => ({ id: actor, canManage: true }), clock = () => new Date(),
  fixtureMode = false, fixtureSecret, paymentPolicy, seatSecret, exposureSecret, institutionLicensingEnabled = false,
  operators = {}, marketSources = {}, partnership = {}, offers = [],
} = {}) {
  if (!store) throw new TypeError("commerce requires a store");
  const fixtureEnabled = fixtureMode === true && hasSecret(fixtureSecret);
  const providerEnabled = fixtureMode !== true && paymentPolicy?.approved === true &&
    hasSecret(paymentPolicy?.secret) && typeof paymentPolicy?.checkoutUrl === "string" &&
    Array.isArray(paymentPolicy?.hosts) && paymentPolicy.hosts.length > 0;
  const mode = fixtureEnabled ? "fixture" : providerEnabled ? "provider" : "disabled";
  const environment = fixtureMode === true ? "fixture" : "service";
  const storage = store;
  const namespace = (value) => environment + ":" + value;
  store = {
    get: (name, ...values) => storage.get(namespace(name), ...values),
    list: (name, ...values) => storage.list(namespace(name), ...values),
    owners: (name) => storage.owners(namespace(name)),
    put: (name, ...values) => storage.put(namespace(name), ...values),
    once: (owner, ...values) => storage.once(namespace(owner), ...values),
    transaction: (fn) => storage.transaction(fn),
  };
  const paymentSecret = fixtureEnabled ? fixtureSecret : providerEnabled ? paymentPolicy.secret : undefined;
  const redemptionSecret = hasSecret(seatSecret) ? seatSecret : fixtureEnabled ? fixtureSecret : undefined;
  const adsSecret = hasSecret(exposureSecret) ? exposureSecret : fixtureEnabled ? fixtureSecret : undefined;
  const catalog = offers.length ? offers : fixtureEnabled ? fixtureOffers : [];
  const offersById = new Map();
  for (const offer of catalog) {
    const id = allowedId(offer.id, "方案编号");
    check(!offersById.has(id), 422, "duplicate_offer", "方案编号重复");
    offersById.set(id, {
      id, version: integer(offer.version, "报价版本", 1, 100_000), title: requiredText(offer.title, "方案名称"),
      currency: "CNY", amount_minor: minorAmount(offer.amount_minor, "报价"),
      period: offer.period === "month" ? "month" : offer.period === "year" ? "year" : null,
      features: Array.isArray(offer.features) ? offer.features.slice(0, 12).map((f) => requiredText(f, "权益", 80)) : [],
      monthly_intakes: integer(offer.monthly_intakes ?? 0, "每月额度", 0, 1_000_000),
      terms: requiredText(offer.terms ?? (fixtureEnabled ? "本地测试，订单与回调不会收费。" : ""), "方案条款", 800),
    });
    check(offer.currency === "CNY" && offersById.get(id).period, 422, "invalid_offer", "报价周期或币种无效");
  }

  function family(actor, manage = false) {
    check(actor, 401, "login_required", "请先登录");
    const scope = householdOf(actor);
    check(scope?.id, 403, "household_required", "当前没有可办理的家庭");
    if (manage) check(scope.canManage === true, 403, "commerce_role_required", "该操作需要家庭商业管理权限");
    return scope.id;
  }

  function operator(actor, role) {
    check(actor && Array.isArray(operators[role]) && operators[role].includes(actor),
      403, "commerce_operator_required", "当前账号无此业务的运营权限");
  }

  function ownedOrder(actor, id, manage = false) {
    const scope = family(actor, manage);
    const order = store.get("commerce_orders", scope, id);
    check(order?.environment === environment, 404, "order_not_found", "未找到此订单");
    return { scope, order };
  }

  function entitlement(scope, offer, source, start, end) {
    return store.put("commerce_entitlements", scope, source, {
      source, offer_id: offer.id, start_at: start, end_at: end, environment,
      monthly_intakes: offer.monthly_intakes, features: offer.features,
    });
  }

  function viewOrder(order) {
    const { provider_ref: _txn, payer: _payer, ...visible } = order;
    return visible;
  }

  function listOffers() {
    return { currency: "CNY", payment_mode: mode, offers: [...offersById.values()], free };
  }

  function placeOrder(actor, input, key) {
    const scope = family(actor, true);
    check(mode !== "disabled", 503, "payment_closed", "当前环境未开放订阅支付");
    const offerId = allowedId(input.offer_id, "报价编号");
    const version = integer(input.offer_version, "报价版本", 1, 100_000);
    const order = store.once("commerce:member:" + environment + ":" + actor, key, ["order", scope, offerId, version], () => {
      const offer = offersById.get(offerId);
      check(offer && offer.version === version, 409, "offer_changed", "报价已变化，请重新查看");
      const id = randomUUID();
      const checkout = mode === "provider" ? httpsDestination(paymentPolicy.checkoutUrl, paymentPolicy.hosts) : null;
      if (checkout) {
        checkout.searchParams.set("merchant_order", id);
        checkout.searchParams.set("amount_minor", offer.amount_minor.toString());
        checkout.searchParams.set("currency", offer.currency);
      }
      const timestamp = clock().valueOf();
      const created = {
        id, payer: actor, offer, currency: offer.currency, amount_minor: offer.amount_minor,
        refunded_minor: 0, pending_minor: 0, created_at: nowISO(timestamp),
        expires_at: nowISO(timestamp + 30 * minute), status: "pending", mode, environment,
        checkout_url: checkout?.href ?? null, provider_ref: null, activated_at: null,
      };
      store.put("commerce_order_owner", SYSTEM, id, { scope });
      store.put("commerce_orders", scope, id, created);
      return created;
    });
    return viewOrder(order);
  }

  function getOrder(actor, id) {
    const { order } = ownedOrder(actor, id);
    if (order.status === "pending" && Date.parse(order.expires_at) <= clock().valueOf()) {
      return viewOrder({ ...order, status: "closed" });
    }
    return viewOrder(order);
  }

  function listEntitlements(actor) {
    const scope = family(actor);
    const now = clock().valueOf();
    const entries = store.list("commerce_entitlements", scope).filter((item) => item.environment === environment).map((item) => ({
      ...item, status: item.end_at <= item.start_at || item.end_at <= now ? "expired"
        : item.start_at > now ? "scheduled" : "active",
    }));
    const active = entries.filter((item) => item.status === "active");
    return {
      tier: active.length ? "member" : "free", free,
      sources: entries.map((item) => ({
        ...item, start_at: nowISO(item.start_at), end_at: nowISO(item.end_at),
      })),
      features: [...new Set(active.flatMap((item) => item.features))],
      monthly_intakes: Math.max(0, ...active.map((item) => item.monthly_intakes)),
    };
  }

  function placeRefund(actor, id, input, key) {
    const { scope, order } = ownedOrder(actor, id);
    check(order.payer === actor || householdOf(actor)?.canManage === true,
      403, "refund_forbidden", "没有此订单的退款操作权限");
    const amount = minorAmount(input.amount_minor, "退款金额");
    const reason = requiredText(input.reason, "退款原因", 240);
    const kind = input.kind ?? "price_adjustment";
    check(["price_adjustment", "unused_period", "full"].includes(kind), 422, "refund_kind", "请选择有效退款类型");
    const cutoff = kind === "unused_period" ? dateTime(input.cutoff_at, "权益截止") : null;
    const entry = store.once("commerce:member:" + environment + ":" + actor, key, ["refund", id, amount, reason, kind, cutoff], () => {
      const latest = store.get("commerce_orders", scope, id);
      check(["paid", "partially_refunded", "refund_processing"].includes(latest.status),
        409, "order_not_refundable", "该订单未完成支付或已经退款");
      const remainder = latest.amount_minor - latest.refunded_minor;
      check(amount + latest.pending_minor <= remainder, 409, "refund_exceeds_paid", "退款与在途预留合计超过可退金额");
      check(kind !== "full" || amount === remainder, 422, "full_refund_amount", "全部退款应选择剩余实付金额");
      const grant = store.get("commerce_entitlements", scope, "order:" + id);
      check(kind !== "unused_period" || grant && cutoff >= clock().valueOf() && cutoff >= grant.start_at && cutoff < grant.end_at,
        422, "refund_cutoff", "截止时间须在权益区间内");
      const row = { id: randomUUID(), order_id: id, amount_minor: amount, reason, kind,
        status: "requested", cutoff_at: cutoff ? nowISO(cutoff) : null, created_at: nowISO(clock().valueOf()) };
      store.put("commerce_refunds", id, row.id, row);
      store.put("commerce_orders", scope, id, { ...latest, pending_minor: latest.pending_minor + amount, status: "refund_processing" });
      return row;
    });
    return entry;
  }

  function getRefund(actor, orderId, refundId) {
    ownedOrder(actor, orderId);
    const row = store.get("commerce_refunds", orderId, refundId);
    check(row, 404, "refund_not_found", "未找到此退款申请");
    return row;
  }

  function acceptPayment(scope, order, payload, now) {
    check(payload.amount_minor === order.amount_minor, 409, "channel_amount", "支付回执金额与原单不符");
    const transaction = allowedId(payload.channel_ref, "渠道交易号");
    const existing = store.get("commerce_channel_tx", SYSTEM, transaction);
    check(!existing || existing.order_id === order.id, 409, "channel_transaction_used", "渠道交易号已归属另一笔订单");
    if (order.activated_at) {
      check(order.provider_ref === transaction, 409, "different_payment", "原单已有不同入款回执，请对账");
      return;
    }
    const occurredAt = dateTime(payload.occurred_at, "实际支付");
    check(occurredAt <= now && occurredAt >= Date.parse(order.created_at) && occurredAt <= Date.parse(order.expires_at),
      409, "payment_outside_order_window", "渠道支付时点不在原报价有效期，待人工核对");
    const activeUntil = Math.max(occurredAt, ...store.list("commerce_entitlements", scope)
      .filter((item) => item.environment === environment && item.end_at > item.start_at && item.source.startsWith("order:")).map((item) => item.end_at));
    entitlement(scope, order.offer, "order:" + order.id, activeUntil, advancePeriod(activeUntil, order.offer.period));
    store.put("commerce_channel_tx", SYSTEM, transaction, { order_id: order.id });
    store.put("commerce_orders", scope, order.id, { ...order, status: "paid", provider_ref: transaction, activated_at: nowISO(occurredAt) });
  }

  function applyRefund(scope, order, payload, now) {
    const refundId = allowedId(payload.refund_id, "退款编号");
    const row = store.get("commerce_refunds", order.id, refundId);
    check(row, 404, "refund_not_found", "未找到此退款申请");
    check(row.amount_minor === payload.amount_minor, 409, "channel_amount", "退款回执金额与原申请不符");
    const transaction = allowedId(payload.channel_ref, "渠道退款号");
    const existing = store.get("commerce_channel_refunds", SYSTEM, transaction);
    check(!existing || (existing.refund_id === row.id && existing.order_id === order.id),
      409, "channel_refund_used", "渠道退款号已归属另一份申请");
    const succeeded = payload.type === "refund.succeeded";
    if (["succeeded", "failed"].includes(row.status)) {
      check(row.status === (succeeded ? "succeeded" : "failed") && existing,
        409, "refund_already_decided", "退款已有不同终态，需对账");
      return;
    }
    if (payload.type === "refund.processing") {
      store.put("commerce_refunds", order.id, row.id, { ...row, status: "processing" });
      return;
    }
    const pending = order.pending_minor - row.amount_minor;
    const refunded = order.refunded_minor + (succeeded ? row.amount_minor : 0);
    check(pending >= 0 && refunded <= order.amount_minor, 409, "refund_state", "退款余额需要对账");
    const grant = store.get("commerce_entitlements", scope, "order:" + order.id);
    if (succeeded && grant) {
      const cutoff = refunded === order.amount_minor ? Math.min(grant.end_at, now)
        : row.kind === "unused_period" ? Math.min(grant.end_at, Date.parse(row.cutoff_at)) : grant.end_at;
      if (cutoff < grant.end_at) store.put("commerce_entitlements", scope, grant.source,
        { ...grant, end_at: Math.max(grant.start_at, cutoff) });
    }
    const status = pending ? "refund_processing" : refunded === order.amount_minor ? "refunded"
      : refunded > 0 ? "partially_refunded" : "paid";
    store.put("commerce_channel_refunds", SYSTEM, transaction, { order_id: order.id, refund_id: row.id });
    store.put("commerce_refunds", order.id, row.id, {
      ...row, status: succeeded ? "succeeded" : "failed", final_at: nowISO(now),
      ...(succeeded ? {} : { failure: "渠道未确认退款成功" }),
    });
    store.put("commerce_orders", scope, order.id, { ...order, status, refunded_minor: refunded, pending_minor: pending });
  }

  function callback(payload, timestamp, signature) {
    check(paymentSecret, 503, "payment_closed", "当前环境未开放支付回调");
    const now = clock().valueOf();
    check(typeof timestamp === "string" && /^\d{10}$/.test(timestamp) &&
      Math.abs(Number(timestamp) * 1000 - now) <= 5 * minute &&
      equalHex(signature, paymentSignature(paymentSecret, timestamp, payload)),
    401, "invalid_payment_signature", "回调签名无效或超时");
    const eventId = allowedId(payload.event_id, "渠道事件");
    const orderId = allowedId(payload.order_id, "订单号");
    check(payload.currency === "CNY" && payload.mode === mode, 422, "invalid_payment_event", "回调币种或渠道不匹配");
    const types = ["payment.succeeded", "payment.failed", "refund.processing", "refund.succeeded", "refund.failed"];
    check(types.includes(payload.type), 422, "invalid_payment_event", "未支持的支付事件");
    const amount = minorAmount(payload.amount_minor, "回调金额");
    return store.once("commerce:provider:" + environment, "evt:" + sha(eventId), payload, () => {
      const scope = store.get("commerce_order_owner", SYSTEM, orderId)?.scope;
      const order = scope && store.get("commerce_orders", scope, orderId);
      check(order?.environment === environment && order.mode === mode, 404, "order_not_found", "未找到此订单");
      if (payload.type === "payment.succeeded") acceptPayment(scope, order, payload, now);
      else if (payload.type === "payment.failed") {
        check(amount === order.amount_minor, 409, "channel_amount", "支付回执金额与原单不符");
        if (!order.activated_at) store.put("commerce_orders", scope, order.id, { ...order, status: "payment_failed" });
      } else applyRefund(scope, order, payload, now);
      return { event_id: eventId, accepted: true, order_id: order.id };
    });
  }

  function contractFor(actor, id) {
    const contract = store.get("commerce_contracts", SYSTEM, id);
    check(contract?.environment === environment && contract.administrator === actor, 404, "contract_not_found", "未找到此合同");
    return contract;
  }

  function createContract(actor, input, key) {
    operator(actor, "institution");
    check(redemptionSecret, 503, "benefits_closed", "当前环境未开放机构席位");
    const administrator = allowedId(input.administrator ?? actor, "合同管理员");
    const title = requiredText(input.title, "合同名称", 120);
    const expiresAt = dateTime(input.expires_at, "合同截止");
    const seats = integer(input.seat_limit, "席位数量", 1, 10_000);
    const offer = offersById.get(input.offer_id);
    check(offer, 422, "offer_unavailable", "合同权益方案不可用");
    check(input.deliverables === undefined || Array.isArray(input.deliverables) && input.deliverables.length <= 20 &&
      input.deliverables.every((item) => item && typeof item === "object" && !Array.isArray(item)),
    422, "invalid_contract", "履约项须为最多 20 项的对象列表");
    const deliverables = Array.isArray(input.deliverables) ? input.deliverables.map((item) => ({
      kind: item.kind, title: requiredText(item.title, "履约项名称", 120),
      expected_minor: minorAmount(item.expected_minor, "合同标价", { zero: true }),
    })) : [];
    check(new Set(deliverables.map(({ kind }) => kind)).size === deliverables.length &&
      expiresAt > clock().valueOf() && deliverables.every((item) => ["license", "sponsorship", "seats", "training", "support"].includes(item.kind)),
      422, "invalid_contract", "合同期限或履约项无效");
    return store.once("commerce:operator:" + actor, key,
      ["contract", administrator, title, expiresAt, seats, offer.id, deliverables], () => {
        const contract = { id: randomUUID(), administrator, title, expiresAt, seats, offer, deliverables, environment, status: "active" };
        store.put("commerce_contracts", SYSTEM, contract.id, contract);
        return { id: contract.id, title, expires_at: nowISO(expiresAt), seat_limit: seats };
      });
  }

  function codeFor(batchId, index) {
    return mac(redemptionSecret, `chicken-egg/benefit/v1:${batchId}:${index}`).slice(0, 30).toUpperCase();
  }

  function createBatch(actor, id, input, key) {
    check(redemptionSecret, 503, "benefits_closed", "当前环境未开放机构席位");
    const contract = contractFor(actor, id);
    const count = integer(input.count, "本批席位", 1, 100);
    const expiresAt = dateTime(input.expires_at, "兑换截止");
    check(expiresAt > clock().valueOf() && expiresAt <= contract.expiresAt,
      422, "invalid_batch_time", "兑换期限须在合同有效期内");
    const issued = store.once("commerce:operator:" + actor, key, ["batch", id, count, expiresAt], () => {
      const active = store.get("commerce_contracts", SYSTEM, id);
      check(active?.status === "active", 409, "contract_frozen", "合同已停止新增席位");
      const reserved = store.list("commerce_batches", id).reduce((sum, batch) => sum + batch.count, 0);
      check(reserved + count <= contract.seats, 409, "seat_limit", "合同可分配的席位不足");
      const batch = { id: randomUUID(), expiresAt, count, contractId: id };
      store.put("commerce_batches", id, batch.id, batch);
      for (let index = 0; index < count; index += 1) {
        store.put("commerce_codes", SYSTEM, sha(codeFor(batch.id, index)), { batchId: batch.id, contractId: id, environment });
      }
      return batch;
    });
    return {
      id: issued.id, count: issued.count, expires_at: nowISO(issued.expiresAt),
      codes: Array.from({ length: issued.count }, (_, i) => codeFor(issued.id, i)),
    };
  }

  function freezeContract(actor, id, key) {
    return store.once("commerce:operator:" + actor, key, ["freeze", id], () => {
      const contract = contractFor(actor, id);
      store.put("commerce_contracts", SYSTEM, id, { ...contract, status: "frozen" });
      return { id, status: "frozen" };
    });
  }

  function redeem(actor, input, key) {
    check(redemptionSecret, 503, "benefits_closed", "当前环境未开放机构席位");
    const scope = family(actor, true);
    const code = requiredText(input.code, "福利兑换码", 30).toUpperCase();
    const hash = sha(code);
    check(/^[0-9A-F]{30}$/.test(code), 422, "invalid_code", "兑换码格式不正确");
    return store.once("commerce:member:" + environment + ":" + actor, key, ["redeem", scope, hash], () => {
      const existing = store.get("commerce_code_claims", SYSTEM, hash);
      if (existing?.environment === environment) {
        check(existing.scope === scope, 409, "not_redeemable", "该兑换码当前不可兑换");
        return existing.receipt;
      }
      const link = store.get("commerce_codes", SYSTEM, hash);
      check(link?.environment === environment, 404, "not_redeemable", "该兑换码当前不可兑换");
      const contract = store.get("commerce_contracts", SYSTEM, link.contractId);
      const batch = store.get("commerce_batches", contract.id, link.batchId);
      const now = clock().valueOf();
      check(batch.expiresAt > now && contract.expiresAt > now, 409, "benefit_expired", "该兑换码已到期");
      check(contract.status === "active", 409, "benefit_frozen", "该福利已暂停新增兑换");
      const benefitId = randomUUID();
      const grant = entitlement(scope, contract.offer, "benefit:" + benefitId,
        now, Math.min(contract.expiresAt, advancePeriod(now, contract.offer.period)));
      const receipt = { id: benefitId, source: grant.source, offer_title: contract.offer.title, expires_at: nowISO(grant.end_at) };
      store.put("commerce_code_claims", SYSTEM, hash, { scope, receipt, environment });
      store.put("commerce_contract_activations", contract.id, benefitId, { batchId: batch.id });
      return receipt;
    });
  }

  function delivery(actor, id) {
    const contract = contractFor(actor, id);
    const activations = store.list("commerce_contract_activations", id);
    const batches = store.list("commerce_batches", id);
    const deployment = store.get("commerce_deployments", SYSTEM, id);
    const deploymentStatus = deployment?.status === "accepted" && Date.parse(deployment.expires_at) <= clock().valueOf() ? "expired" : deployment?.status;
    return {
      id, title: contract.title, status: contract.status, expires_at: nowISO(contract.expiresAt),
      seat_limit: contract.seats, allocated_seats: batches.reduce((sum, batch) => sum + batch.count, 0),
      activated_seats: activations.length >= 5 && contract.seats >= 5 ? activations.length : null,
      batches: batches.map((batch) => ({ id: batch.id, seats: batch.count, expires_at: nowISO(batch.expiresAt) })),
      deliverables: contract.deliverables.map((item) => {
        const facts = store.list("commerce_delivery_facts", id).map((row) => row.facts).filter((fact) => fact.kind === item.kind);
        return { ...item, accepted_receipts: facts.filter((fact) => fact.state === "accepted").map((fact) => fact.receipt),
          net_received_minor: facts.reduce((total, fact) => total + (fact.state === "reversed" ? -fact.amount_minor : fact.amount_minor), 0) };
      }),
      deployment: deployment ? { ...deployment, status: deploymentStatus } : null,
    };
  }

  function campaign(actor, input, key) {
    operator(actor, "editorial");
    const id = input.id ? allowedId(input.id, "素材编号") : null;
    const column = allowedId(input.column, "栏目");
    const version = integer(input.version, "素材版本", 1, 100_000);
    const start = dateTime(input.start_at, "投放开始");
    const end = dateTime(input.end_at, "投放结束");
    const price = input.pricing_mode;
    check(start < end && ["fixed", "qualified_exposure"].includes(price),
      422, "invalid_campaign", "投放时间或结算口径无效");
    const record = {
      id, column, version, start, end, pricing_mode: price, environment,
      advertiser: requiredText(input.advertiser, "广告主", 160),
      title: requiredText(input.title, "素材标题", 160),
      disclosure: requiredText(input.disclosure, "素材说明", 300),
      contract_id: allowedId(input.contract_id, "投放合同"),
      destination: httpsDestination(input.destination).href,
    };
    return store.once("commerce:editor:" + actor, key, ["campaign", record], () => {
      const prior = id && store.get("commerce_campaigns", SYSTEM, id);
      check(!id || prior?.environment === environment && version > prior.version, 409, "campaign_version", "素材版本未更新或素材不存在");
      const saved = { ...record, id: id ?? randomUUID(), status: "draft", prepared_by: actor };
      store.put("commerce_campaigns", SYSTEM, saved.id, saved);
      store.put("commerce_campaign_versions", saved.id, String(saved.version), saved);
      return saved;
    });
  }

  function reviewCampaign(actor, id, input, key) {
    operator(actor, "editorial");
    const action = input.action;
    check(["approve", "withdraw"].includes(action), 422, "invalid_campaign_action", "请选择审核通过或下架");
    const version = integer(input.version, "素材版本", 1, 100_000);
    return store.once("commerce:editor:" + actor, key, ["review", id, version, action], () => {
      const record = store.get("commerce_campaigns", SYSTEM, id);
      check(record?.environment === environment, 404, "campaign_missing", "未找到素材");
      check(record.version === version, 409, "campaign_version", "素材已更新，请查看新版本");
      check(action !== "approve" || record.status === "draft" && record.prepared_by !== actor && adsSecret,
        409, "campaign_review", "素材需由另一位编辑在已启用指南的环境审核");
      if (action === "approve") {
        const contract = store.get("commerce_contracts", SYSTEM, record.contract_id);
        check(contract?.environment === environment && contract.status === "active" && record.end <= contract.expiresAt &&
          contract.deliverables.some((item) => item.kind === "sponsorship") &&
          (!contract.sponsorship_pricing || contract.sponsorship_pricing === record.pricing_mode),
        409, "campaign_contract", "素材需要符合有效赞助合同及其唯一结算方式");
        store.put("commerce_contracts", SYSTEM, contract.id, { ...contract, sponsorship_pricing: record.pricing_mode });
      }
      const revised = { ...record, status: action === "approve" ? "approved" : "withdrawn",
        reviewed_by: actor, reviewed_at: nowISO(clock().valueOf()) };
      store.put("commerce_campaigns", SYSTEM, id, revised);
      store.put("commerce_campaign_versions", id, String(revised.version), revised);
      return { id, version, status: revised.status };
    });
  }

  function guide(actor, column) {
    check(actor, 401, "login_required", "请先登录");
    const section = allowedId(column || "savings", "栏目");
    const now = clock().valueOf();
    const allowed = adsSecret && !listEntitlements(actor).features.includes("生活指南免广告");
    const campaign = allowed && store.list("commerce_campaigns", SYSTEM)
      .find((item) => item.environment === environment && item.column === section && item.status === "approved" && item.start <= now && now < item.end &&
        !store.get("commerce_hidden", actor, item.id));
    const contract = campaign && store.get("commerce_contracts", SYSTEM, campaign.contract_id);
    if (!campaign || contract?.status !== "active" || contract.expiresAt <= now) return { column: section, cards: [] };
    const displayId = randomUUID();
    const displayToken = [now, mac(adsSecret, `guide:${actor}:${displayId}:${campaign.id}:${campaign.version}:${now}`)].join(".");
    return { column: section, cards: [{
      id: campaign.id, version: campaign.version, marked_as: "广告", advertiser: campaign.advertiser,
      title: campaign.title, description: campaign.disclosure, destination: campaign.destination,
      display_id: displayId, display_token: displayToken,
    }] };
  }

  function feedback(actor, id, input, key) {
    const action = input.action;
    check(["hide", "complaint"].includes(action), 422, "invalid_feedback", "请选择隐藏或投诉");
    const reason = action === "complaint" ? input.reason : null;
    check(!reason || ["misleading", "disturbing", "inappropriate", "other"].includes(reason), 422, "invalid_feedback", "请选择有效投诉原因");
    return store.once("commerce:guide:" + actor, key, ["feedback", id, action, reason], () => {
      const record = store.get("commerce_campaigns", SYSTEM, id);
      check(record?.environment === environment && (record.status === "approved" || store.get("commerce_hidden", actor, id)), 404, "campaign_missing", "未找到素材");
      store.put("commerce_hidden", actor, id, { hidden: true });
      if (action === "complaint") {
        const complaintId = sha(`${actor}:${id}:${record.version}`);
        store.put("commerce_complaints", id, complaintId, { version: record.version, reason: reason || "other" });
      }
      return { id, hidden: true };
    });
  }

  function exposure(actor, input) {
    check(adsSecret, 503, "guide_closed", "当前环境未开放栏目投放");
    const id = allowedId(input.display_id, "展示编号");
    const cardId = allowedId(input.card_id, "素材编号");
    const column = allowedId(input.column, "栏目");
    const version = integer(input.version, "素材版本", 1, 100_000);
    const visible = integer(input.visible_basis_points, "可见比例", 0, 10_000);
    const duration = integer(input.visible_ms, "可见时间", 0, 300_000);
    const [created, signature] = (typeof input.display_token === "string" ? input.display_token : "").split(".");
    const start = Number(created);
    const now = clock().valueOf();
    check(/^\d{13}$/.test(created) && start <= now && now - start <= 10 * minute &&
      equalHex(signature, mac(adsSecret, `guide:${actor}:${id}:${cardId}:${version}:${start}`)),
    403, "invalid_display", "展示回执无效或超时");
    return store.transaction(() => {
      const existing = store.get("commerce_exposures", SYSTEM, id);
      if (existing) return existing;
      const record = store.get("commerce_campaigns", SYSTEM, cardId);
      const contract = record && store.get("commerce_contracts", SYSTEM, record.contract_id);
      check(contract?.status === "active" && contract.expiresAt > now && record?.environment === environment && record.column === column && record?.version === version && record?.status === "approved"
        && !store.get("commerce_hidden", actor, cardId) && start >= record.start && now < record.end,
      409, "campaign_unavailable", "素材已隐藏、已下架或投放结束");
      if (visible < 5_000 || duration < 1_000 || now - start < 1_000) return { id, qualified: false };
      const result = { id, card_id: cardId, column, version, qualified: true };
      return store.put("commerce_exposures", SYSTEM, id, result);
    });
  }

  function campaignReport(actor, id) {
    operator(actor, "editorial");
    const record = store.get("commerce_campaigns", SYSTEM, id);
    check(record, 404, "campaign_missing", "未找到素材");
    const exposures = store.list("commerce_exposures", SYSTEM).filter((item) => item.card_id === id);
    const complaints = store.list("commerce_complaints", id);
    return {
      id, contract_id: record.contract_id, pricing_mode: record.pricing_mode, status: record.status,
      versions: store.list("commerce_campaign_versions", id).map(({ version, status, reviewed_at }) => ({
        version, status, reviewed_at: reviewed_at ?? null,
        qualified_exposures: exposures.filter((item) => item.version === version).length,
        complaints: complaints.filter((item) => item.version === version).length,
      })),
    };
  }

  function deploymentRecord(actor, id, input, key) {
    operator(actor, "institution");
    check(fixtureEnabled || institutionLicensingEnabled === true,
      503, "deployment_closed", "当前环境未开放机构独立交付");
    const contract = store.get("commerce_contracts", SYSTEM, id);
    check(contract?.status === "active" && contract.deliverables.some((item) => item.kind === "license"),
      404, "licence_contract_unavailable", "未找到有效的软件许可合同");
    const instance = allowedId(input.isolated_instance, "隔离实例编号");
    const version = allowedId(input.version, "部署版本");
    const expiresAt = dateTime(input.expires_at, "许可截止");
    check(input.isolated_verified === true && input.demo_data_only === true &&
      expiresAt > clock().valueOf() && expiresAt <= contract.expiresAt,
    422, "deployment_evidence", "许可需有已核实隔离、仅演练数据和合同期内的授权");
    const entry = {
      instance, version, status: "accepted", expires_at: nowISO(expiresAt),
      deployment_receipt: allowedId(input.deployment_receipt, "部署回执"),
      training_receipt: allowedId(input.training_receipt, "培训回执"),
      support_plan: allowedId(input.support_plan, "支持方案"),
      data_exit_policy: allowedId(input.data_exit_policy, "数据退出清单"),
    };
    return store.once("commerce:operator:" + actor, key, ["deployment", id, entry], () => {
      const prior = store.get("commerce_deployment_scope", SYSTEM, instance);
      check(!prior || prior.contract_id === id, 409, "instance_allocated", "隔离实例已归属另一份合同");
      store.put("commerce_deployment_scope", SYSTEM, instance, { contract_id: id });
      return store.put("commerce_deployments", SYSTEM, id, entry);
    });
  }

  function endDeployment(actor, id, key) {
    operator(actor, "institution");
    return store.once("commerce:operator:" + actor, key, ["end-deployment", id], () => {
      const entry = store.get("commerce_deployments", SYSTEM, id);
      check(entry, 404, "deployment_not_found", "未找到已验收的独立交付");
      const ended = { ...entry, status: "withdrawn", withdrawn_at: nowISO(clock().valueOf()) };
      store.put("commerce_deployments", SYSTEM, id, ended);
      return ended;
    });
  }

  function recordDelivery(actor, id, input, key) {
    operator(actor, "institution");
    const contract = store.get("commerce_contracts", SYSTEM, id);
    check(contract?.environment === environment, 404, "contract_not_found", "未找到此合同");
    const kind = allowedId(input.kind, "履约类别");
    const receipt = allowedId(input.receipt, "验收凭证");
    const state = input.state;
    const amount = minorAmount(input.amount_minor, "实际回款", { zero: true });
    check(["accepted", "paid", "reversed"].includes(state) && contract.deliverables.some((item) => item.kind === kind),
      422, "invalid_delivery_receipt", "凭证类别或履约项无效");
    check(state === "accepted" ? amount === 0 : amount > 0, 422, "invalid_delivery_amount", "金额须符合凭证类型");
    const source = state === "reversed" && allowedId(input.source_receipt, "原回款凭证");
    return store.once("commerce:operator:" + actor, key, ["deliver", id, kind, receipt, state, amount, source], () => {
      const compound = sha(receipt);
      const facts = { kind, receipt, state, amount_minor: amount, source: source || null };
      const recordedContract = store.get("commerce_delivery_source", SYSTEM, compound);
      check(!recordedContract || recordedContract.contract_id === id, 409, "delivery_conflict", "凭证已核到另一份合同");
      const original = store.get("commerce_delivery_facts", id, compound);
      if (original) {
        check(digest(facts) === digest(original.facts), 409, "delivery_conflict", "同一凭证已对应其他履约事实");
        return original.facts;
      }
      if (source) {
        const paid = store.get("commerce_delivery_facts", id, sha(source))?.facts;
        check(paid?.state === "paid" && paid.kind === kind, 422, "delivery_source", "找不到待更正的同类回款");
        const previouslyReversed = store.list("commerce_delivery_facts", id).map((row) => row.facts)
          .filter((fact) => fact.source === paid.receipt).reduce((sum, fact) => sum + fact.amount_minor, 0);
        check(previouslyReversed + amount <= paid.amount_minor, 409, "delivery_reversal_limit", "冲回超过验收回款金额");
      }
      store.put("commerce_delivery_facts", id, compound, { facts, environment, at: nowISO(clock().valueOf()) });
      store.put("commerce_delivery_source", SYSTEM, compound, { contract_id: id });
      return facts;
    });
  }

  function reconcile(actor) {
    operator(actor, "accounting");
    const orders = store.owners("commerce_orders").flatMap((scope) => store.list("commerce_orders", scope));
    const subscriptions = orders.filter((order) => order.mode !== "fixture" && order.activated_at)
      .reduce((total, order) => ({
        paid_minor: total.paid_minor + order.amount_minor, refunded_minor: total.refunded_minor + order.refunded_minor,
      }), { paid_minor: 0, refunded_minor: 0 });
    const classified = { institution: 0, advertising: 0 };
    if (environment !== "fixture") for (const id of store.owners("commerce_delivery_facts")) {
      for (const { facts, environment: receiptEnvironment } of store.list("commerce_delivery_facts", id)) {
        if (receiptEnvironment !== environment) continue;
        if (facts.state !== "accepted") {
          const lane = facts.kind === "sponsorship" ? "advertising" : "institution";
          classified[lane] += facts.state === "paid" ? facts.amount_minor : -facts.amount_minor;
        }
      }
    }
    return { currency: "CNY", payment_mode: mode,
      direct_subscription: { ...subscriptions, net_minor: subscriptions.paid_minor - subscriptions.refunded_minor },
      institution: { net_minor: classified.institution }, advertising: { net_minor: classified.advertising } };
  }

  const normalizeSymbol = (value) => {
    const text = requiredText(value, "标的代码", 40).toUpperCase();
    check(/^[A-Z0-9][A-Z0-9.:-]+$/.test(text), 422, "invalid_symbol", "标的代码不合法");
    return text;
  };
  const normalizeCurrency = (value) => {
    check(typeof value === "string" && /^[A-Z]{3}$/.test(value), 422, "invalid_currency", "币种不合法");
    return value;
  };

  function subscribe(actor, input, key) {
    family(actor);
    const sourceId = allowedId(input.source_id, "行情来源");
    const policy = Object.hasOwn(marketSources, sourceId) && marketSources[sourceId];
    check(policy?.approved === true, 503, "market_source_closed", "该行情数据源尚未开放");
    const symbol = normalizeSymbol(input.symbol);
    const currency = normalizeCurrency(input.currency);
    const kind = input.kind ?? "price";
    check(["price", "announcement"].includes(kind), 422, "market_kind", "行情订阅类型无效");
    const threshold = kind === "price" ? integer(input.drop_basis_points, "跌幅阈值", 1, 10_000) : null;
    return store.once("commerce:market:" + actor, key, ["subscribe", sourceId, symbol, currency, kind, threshold], () => {
      const matching = store.list("commerce_market_subs", actor).find((item) =>
        item.active && item.source_id === sourceId && item.symbol === symbol && item.currency === currency && item.kind === kind &&
        item.drop_basis_points === threshold);
      if (matching) return matching;
      const id = randomUUID();
      return store.put("commerce_market_subs", actor, id, {
        id, source_id: sourceId, symbol, currency, kind, drop_basis_points: threshold,
        created_at: nowISO(clock().valueOf()), active: true,
      });
    });
  }

  function unsubscribe(actor, id, key) {
    family(actor);
    return store.once("commerce:market:" + actor, key, ["unsubscribe", id], () => {
      const saved = store.get("commerce_market_subs", actor, id);
      check(saved, 404, "subscription_not_found", "未找到此行情订阅");
      store.put("commerce_market_subs", actor, id, { ...saved, active: false });
      return {};
    });
  }

  function publishMarket(actor, input, key) {
    operator(actor, "market");
    const source = allowedId(input.source_id, "行情来源");
    const policy = Object.hasOwn(marketSources, source) && marketSources[source];
    check(policy?.approved === true && Array.isArray(policy.hosts) && policy.hosts.length > 0,
      503, "market_source_closed", "该行情数据源尚未开放");
    const url = httpsDestination(input.url, policy.hosts).href;
    const quoteId = allowedId(input.event_id, "行情编号");
    const revision = integer(input.revision, "行情修订", 1, 100_000);
    const symbol = normalizeSymbol(input.symbol);
    const currency = normalizeCurrency(input.currency);
    const observedAt = dateTime(input.observed_at, "行情时点");
    const expiresAt = dateTime(input.expires_at, "行情失效");
    const maxAge = integer(policy.maxAgeHours ?? 48, "行情最大有效期", 1, 168) * 3_600_000;
    check(observedAt <= clock().valueOf() && expiresAt > observedAt && expiresAt - observedAt <= maxAge,
      422, "market_timestamp", "行情时点或有效期不符合来源约定");
    const kind = input.kind ?? "price";
    check(["price", "announcement"].includes(kind), 422, "market_kind", "行情事件类型无效");
    const retracted = input.retracted === true;
    const comparable = kind === "price" && !retracted && input.comparable === true;
    const previousAt = comparable ? dateTime(input.previous_at, "前收时点") : null;
    check(previousAt === null || previousAt < observedAt, 422, "market_comparison", "前收须早于当前行情");
    const record = {
      event_id: quoteId, source_id: source, revision, symbol, currency, url, retracted, comparable, kind,
      announcement_title: kind === "announcement" ? requiredText(input.title, "公告标题", 180) : null,
      observed_at: nowISO(observedAt), expires_at: nowISO(expiresAt),
      price_minor: retracted || kind !== "price" ? null : minorAmount(input.price_minor, "行情"),
      previous_minor: comparable ? minorAmount(input.previous_minor, "前收") : null,
      previous_at: previousAt ? nowISO(previousAt) : null,
    };
    return store.once("commerce:market:operator:" + actor, key, ["market", record], () => {
      const previous = store.get("commerce_market_latest", source, quoteId);
      check(!previous || previous.symbol === symbol && previous.currency === currency && previous.kind === kind && previous.observed_at === record.observed_at,
        409, "market_identity", "同一源事件的标的、币种和原始时点不可变");
      if (previous?.revision === revision) {
        check(digest(previous) === digest(record), 409, "market_revision", "同一修订已对应不同事实");
        return previous;
      }
      check(revision > (previous?.revision ?? 0), 409, "market_revision", "必须提交更高修订号");
      store.put("commerce_market_history", source + ":" + quoteId, String(revision), record);
      return store.put("commerce_market_latest", source, quoteId, record);
    });
  }

  function matchesMarket(event, threshold) {
    if (event.kind === "announcement") return !event.retracted;
    if (event.retracted || !event.comparable || !event.previous_minor || !event.price_minor) return false;
    return (event.previous_minor - event.price_minor) * 10_000 >= event.previous_minor * threshold;
  }

  function marketAlerts(actor) {
    family(actor);
    const now = clock().valueOf();
    const alerts = [];
    for (const sub of store.list("commerce_market_subs", actor)) {
      if (!sub.active || !Object.hasOwn(marketSources, sub.source_id) || marketSources[sub.source_id]?.approved !== true) continue;
      for (const event of store.list("commerce_market_latest", sub.source_id)) {
        if (event.symbol !== sub.symbol || event.currency !== sub.currency || event.kind !== sub.kind || event.observed_at < sub.created_at ||
          Date.parse(event.expires_at) <= now) continue;
        const meets = matchesMarket(event, sub.drop_basis_points);
        const previousMatch = !meets && store.list("commerce_market_history", event.source_id + ":" + event.event_id)
          .some((previous) => matchesMarket(previous, sub.drop_basis_points));
        if (!meets && !previousMatch) continue;
        const drop = event.comparable && event.previous_minor
          ? Math.round((event.previous_minor - event.price_minor) * 10_000 / event.previous_minor) : null;
        alerts.push({
          id: sha(`${sub.id}:${event.source_id}:${event.event_id}`), subscription_id: sub.id,
          state: meets ? "active" : "withdrawn", difference_basis_points: drop, ...event,
        });
      }
    }
    return { alerts: alerts.sort((a, b) => b.observed_at.localeCompare(a.observed_at)).slice(0, 100) };
  }

  function publishPartner(actor, input, key) {
    operator(actor, "partnership");
    check(partnership.approved === true && Array.isArray(partnership.hosts) && partnership.hosts.length > 0,
      503, "partnership_closed", "当前环境未开放机构合作专区");
    const expiresAt = dateTime(input.expires_at, "准入有效期");
    const id = allowedId(input.id, "专区编号");
    check(expiresAt > clock().valueOf(), 422, "partner_expired", "准入有效期已届满");
    const entry = {
      id, entity: requiredText(input.entity, "持牌承接主体", 150),
      approval_ref: requiredText(input.approval_ref, "审核回执", 150),
      contract_ref: requiredText(input.contract_ref, "合同编号", 80),
      disclosure: requiredText(input.disclosure, "承接告知", 800),
      complaint: requiredText(input.complaint, "投诉渠道", 160),
      destination: httpsDestination(input.destination, partnership.hosts).href, expires_at: nowISO(expiresAt),
      status: "approved",
    };
    return store.once("commerce:partnership:" + actor, key, ["partner", entry], () => store.put("commerce_partners", SYSTEM, id, entry));
  }

  function listPartners() {
    if (partnership.approved !== true) return { sections: [] };
    const now = clock().valueOf();
    return { sections: store.list("commerce_partners", SYSTEM)
      .filter((entry) => entry.status === "approved" && Date.parse(entry.expires_at) > now)
      .map(({ id, entity, disclosure, complaint, destination }) => ({
        id, entity, disclosure, complaint, destination_host: new URL(destination).hostname,
      })) };
  }

  function authorizePartnerLink(actor, id, input, key) {
    family(actor);
    const now = clock().valueOf();
    check(partnership.approved === true && input.confirmed === true, 403, "partnership_closed", "请先阅读准入告知并主动确认");
    const entry = store.get("commerce_partners", SYSTEM, id);
    check(entry?.status === "approved" && Date.parse(entry.expires_at) > now,
      404, "partner_unavailable", "合作专区未获准或已到期");
    httpsDestination(entry.destination, partnership.hosts);
    return store.once("commerce:partner:" + actor, key, ["link", id, digest(entry)], () => ({
      id, entity: entry.entity, destination: entry.destination, at: nowISO(now),
    }));
  }

  function withdrawPartner(actor, id, key) {
    operator(actor, "partnership");
    return store.once("commerce:partnership:" + actor, key, ["withdraw", id], () => {
      const record = store.get("commerce_partners", SYSTEM, id);
      check(record, 404, "partner_unavailable", "合作专区未找到");
      store.put("commerce_partners", SYSTEM, id, { ...record, status: "withdrawn" });
      return {};
    });
  }

  return {
    listOffers, placeOrder, getOrder, listEntitlements, placeRefund, getRefund, callback,
    createContract, createBatch, freezeContract, redeem, delivery, recordDelivery, reconcile, deploymentRecord, endDeployment,
    campaign, reviewCampaign, guide, feedback, exposure, campaignReport, subscribe, unsubscribe, publishMarket, marketAlerts,
    listSubscriptions: (actor) => store.list("commerce_market_subs", actor),
    publishPartner, listPartners, authorizePartnerLink, withdrawPartner,
  };
}

export function commerceRoutes(options) {
  const c = createCommerce(options);
  return [
    { method: "GET", path: /^\/v1\/offers$/, public: true, run: () => c.listOffers() },
    { method: "POST", path: /^\/v1\/orders$/, status: 201,
      run: async ({ actor, data, key }) => c.placeOrder(actor, await data(), key()) },
    { method: "GET", path: /^\/v1\/orders\/(?<id>[\w-]+)$/,
      run: ({ actor, params }) => c.getOrder(actor, params.id) },
    { method: "GET", path: /^\/v1\/entitlements$/, run: ({ actor }) => c.listEntitlements(actor) },
    { method: "POST", path: /^\/v1\/orders\/(?<id>[\w-]+)\/refunds$/, status: 202,
      run: async ({ actor, params, data, key }) => c.placeRefund(actor, params.id, await data(), key()) },
    { method: "GET", path: /^\/v1\/orders\/(?<id>[\w-]+)\/refunds\/(?<refund>[\w-]+)$/,
      run: ({ actor, params }) => c.getRefund(actor, params.id, params.refund) },
    { method: "POST", path: /^\/v1\/commerce\/provider\/callbacks$/, public: true,
      run: async ({ data, request }) => c.callback(await data(), request.headers["x-chicken-timestamp"], request.headers["x-chicken-signature"]) },
    { method: "POST", path: /^\/v1\/org\/contracts$/, status: 201,
      run: async ({ actor, data, key }) => c.createContract(actor, await data(), key()) },
    { method: "POST", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/batches$/, status: 201,
      run: async ({ actor, params, data, key }) => c.createBatch(actor, params.id, await data(), key()) },
    { method: "POST", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/freeze$/,
      run: ({ actor, params, key }) => c.freezeContract(actor, params.id, key()) },
    { method: "GET", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/delivery$/,
      run: ({ actor, params }) => c.delivery(actor, params.id) },
    { method: "POST", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/delivery$/, status: 201,
      run: async ({ actor, params, data, key }) => c.recordDelivery(actor, params.id, await data(), key()) },
    { method: "PUT", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/deployment$/,
      run: async ({ actor, params, data, key }) => c.deploymentRecord(actor, params.id, await data(), key()) },
    { method: "DELETE", path: /^\/v1\/org\/contracts\/(?<id>[\w-]+)\/deployment$/,
      run: ({ actor, params, key }) => c.endDeployment(actor, params.id, key()) },
    { method: "POST", path: /^\/v1\/benefits\/redeem$/, status: 201,
      run: async ({ actor, data, key }) => c.redeem(actor, await data(), key()) },
    { method: "GET", path: /^\/v1\/commerce\/reconciliation$/, run: ({ actor }) => c.reconcile(actor) },
    { method: "POST", path: /^\/v1\/life-guide\/campaigns$/, status: 201,
      run: async ({ actor, data, key }) => c.campaign(actor, await data(), key()) },
    { method: "POST", path: /^\/v1\/life-guide\/campaigns\/(?<id>[\w-]+)\/review$/,
      run: async ({ actor, params, data, key }) => c.reviewCampaign(actor, params.id, await data(), key()) },
    { method: "GET", path: /^\/v1\/life-guide\/campaigns\/(?<id>[\w-]+)\/report$/,
      run: ({ actor, params }) => c.campaignReport(actor, params.id) },
    { method: "GET", path: /^\/v1\/life-guide$/, run: ({ actor, url }) => c.guide(actor, url.searchParams.get("column")) },
    { method: "POST", path: /^\/v1\/life-guide\/cards\/(?<id>[\w-]+)\/feedback$/,
      run: async ({ actor, params, data, key }) => c.feedback(actor, params.id, await data(), key()) },
    { method: "POST", path: /^\/v1\/life-guide\/exposures$/,
      run: async ({ actor, data }) => c.exposure(actor, await data()) },
    { method: "GET", path: /^\/v1\/market\/subscriptions$/, run: ({ actor }) => c.listSubscriptions(actor) },
    { method: "POST", path: /^\/v1\/market\/subscriptions$/, status: 201,
      run: async ({ actor, data, key }) => c.subscribe(actor, await data(), key()) },
    { method: "DELETE", path: /^\/v1\/market\/subscriptions\/(?<id>[\w-]+)$/, status: 204,
      run: ({ actor, params, key }) => c.unsubscribe(actor, params.id, key()) },
    { method: "POST", path: /^\/v1\/market\/source-events$/, status: 201,
      run: async ({ actor, data, key }) => c.publishMarket(actor, await data(), key()) },
    { method: "GET", path: /^\/v1\/market\/alerts$/, run: ({ actor }) => c.marketAlerts(actor) },
    { method: "GET", path: /^\/v1\/partnerships$/, run: () => c.listPartners() },
    { method: "PUT", path: /^\/v1\/partnerships\/(?<id>[\w.:-]+)$/,
      run: async ({ actor, params, data, key }) => c.publishPartner(actor, { ...(await data()), id: params.id }, key()) },
    { method: "POST", path: /^\/v1\/partnerships\/(?<id>[\w.:-]+)\/enter$/,
      run: async ({ actor, params, data, key }) => c.authorizePartnerLink(actor, params.id, await data(), key()) },
    { method: "DELETE", path: /^\/v1\/partnerships\/(?<id>[\w.:-]+)$/, status: 204,
      run: ({ actor, params, key }) => c.withdrawPartner(actor, params.id, key()) },
  ];
}
