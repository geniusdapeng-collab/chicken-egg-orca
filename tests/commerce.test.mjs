import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCommerce, commerceRoutes, paymentSignature } from "../src/service/commerce.mjs";
import { productHttp } from "../src/service/http.mjs";
import { Store } from "../src/service/store.mjs";

const secret = "contract-test-signing-material-longer-than-32-bytes";
const start = Date.parse("2026-12-01T01:00:00Z");
const invalid = (code, status) => ({ code, status });
const operators = {
  institution: ["institution-operator"],
  editorial: ["editor-author", "editor-review"],
  accounting: ["accounting-operator"],
  market: ["market-operator"],
  partnership: ["partner-operator"],
};
const sample = () => {
  const store = new Store(":memory:");
  let sequence = 0;
  const now = { value: start };
  const key = () => "request-it:" + ++sequence;
  const options = {
    store, fixtureMode: true, fixtureSecret: secret, operators, clock: () => new Date(now.value),
    householdOf: (actor) => ({
      id: actor.startsWith("family-a-") ? "family-a" : actor === "payer-b" ? "family-b" : actor,
      canManage: actor !== "family-a-reader",
    }),
    marketSources: { "paper-source": { approved: true, hosts: ["source.example"], maxAgeHours: 8 } },
    partnership: { approved: true, hosts: ["approved.example"] },
  };
  const service = createCommerce(options);
  const providerEvent = (payload, custom = {}) => {
    const ts = String(Math.floor(now.value / 1000));
    const event = { mode: "fixture", currency: "CNY", occurred_at: new Date(now.value).toISOString(),
      event_id: "event-" + ++sequence, ...payload };
    return service.callback(event, custom.timestamp ?? ts, custom.signature ?? paymentSignature(secret, ts, event));
  };
  const contract = () => service.createContract("institution-operator", {
    title: "试点机构权益", administrator: "contract-admin", expires_at: "2026-12-15T03:00:00Z",
    seat_limit: 3, offer_id: "fixture-month", deliverables: [
      { kind: "seats", title: "家庭席位", expected_minor: 3000 },
      { kind: "sponsorship", title: "指南赞助", expected_minor: 5000 },
    ],
  }, key());
  const order = (offer_id = "fixture-month", requestKey = key(), actor = "family-a-payer") =>
    service.placeOrder(actor, { offer_id, offer_version: 1 }, requestKey);
  return { store, now, key, contract, order, options, service, providerEvent };
};

test("默认关闭真实订单与回调，免费权益不依赖价格、家庭管理员或广告", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const service = createCommerce({ store: ctx.store });
  assert.equal(service.listOffers().payment_mode, "disabled");
  assert.deepEqual(service.listOffers().offers, []);
  assert.equal(service.listEntitlements("local-user").free.chapters, 4);
  assert.ok(service.listEntitlements("local-user").free.exports);
  assert.throws(() => service.placeOrder("local-user", {}, ctx.key()), invalid("payment_closed", 503));
  assert.throws(() => service.callback({}, "1796086800", "fake"), invalid("payment_closed", 503));
  assert.deepEqual(service.listPartners(), { sections: [] });
  assert.equal(service.guide("local-user", "savings").cards.length, 0);
});

test("订单权限、重复报价键、签名、渠道金额、原回执和主动续订", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, now, providerEvent, key } = ctx;
  const requestKey = key();
  const order = ctx.order("fixture-month", requestKey);
  assert.equal(order.status, "pending");
  assert.equal(order.checkout_url, null);
  assert.equal(ctx.order("fixture-month", requestKey).id, order.id);
  assert.throws(() => ctx.order("fixture-year", requestKey), invalid("different_request", 409));
  assert.throws(() => service.getOrder("payer-b", order.id), invalid("order_not_found", 404));
  assert.throws(() => ctx.order("fixture-month", key(), "family-a-reader"), invalid("commerce_role_required", 403));
  assert.throws(() => service.placeOrder("family-a-payer", { offer_id: "fixture-month", offer_version: 2 }, key()),
    invalid("offer_changed", 409));
  const info = { type: "payment.succeeded", order_id: order.id, amount_minor: 1900,
    channel_ref: "tx-100", event_id: "pay-original" };
  assert.throws(() => providerEvent(info, { signature: "00".repeat(32) }), invalid("invalid_payment_signature", 401));
  assert.throws(() => providerEvent({ ...info, amount_minor: 1901 }), invalid("channel_amount", 409));
  const reply = providerEvent(info);
  assert.deepEqual(providerEvent(info), reply);
  assert.throws(() => providerEvent({ ...info, channel_ref: "tx-101" }), invalid("different_request", 409));
  assert.equal(service.getOrder("family-a-reader", order.id).status, "paid");
  let summary = service.listEntitlements("family-a-reader");
  assert.ok(summary.free.basic_ledger);
  assert.equal(summary.tier, "member");
  assert.equal(summary.sources[0].end_at, "2027-01-01T01:00:00.000Z");

  now.value += 60_000;
  const next = ctx.order();
  assert.throws(() => providerEvent({ ...info, order_id: next.id, event_id: "other-event" }),
    invalid("channel_transaction_used", 409));
  providerEvent({ ...info, event_id: "next-event", channel_ref: "tx-200", order_id: next.id });
  summary = service.listEntitlements("family-a-reader");
  assert.equal(summary.sources.find((item) => item.status === "scheduled").start_at, "2027-01-01T01:00:00.000Z");
  assert.equal(summary.sources.length, 2);
  assert.equal(service.reconcile("accounting-operator").direct_subscription.net_minor, 0);
});

test("部分退款、在途额度、重复回执、全退及另一份仍有效的机构权益", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, providerEvent, key } = ctx;
  const order = ctx.order();
  const paid = { type: "payment.succeeded", order_id: order.id, amount_minor: 1900, channel_ref: "paid-before-refund" };
  providerEvent(paid);
  const contract = ctx.contract();
  const batch = service.createBatch("contract-admin", contract.id,
    { count: 1, expires_at: "2026-12-08T01:00:00Z" }, key());
  const receipt = service.redeem("family-a-payer", { code: batch.codes[0] }, key());
  const refundKey = key();
  const input = { kind: "price_adjustment", amount_minor: 300, reason: "测试差价" };
  const partial = service.placeRefund("family-a-payer", order.id, input, refundKey);
  assert.equal(service.placeRefund("family-a-payer", order.id, input, refundKey).id, partial.id);
  assert.throws(() => service.placeRefund("family-a-payer", order.id, { ...input, amount_minor: 1601 }, key()),
    invalid("refund_exceeds_paid", 409));
  assert.throws(() => service.getRefund("payer-b", order.id, partial.id), invalid("order_not_found", 404));
  const outcome = { type: "refund.succeeded", order_id: order.id, refund_id: partial.id, amount_minor: 300,
    channel_ref: "refund-partial" };
  providerEvent({ ...outcome, type: "refund.processing" });
  assert.equal(service.getRefund("family-a-payer", order.id, partial.id).status, "processing");
  assert.equal(service.getOrder("family-a-payer", order.id).refunded_minor, 0);
  providerEvent(outcome);
  providerEvent(outcome);
  assert.equal(service.getOrder("family-a-payer", order.id).refunded_minor, 300);
  assert.equal(service.listEntitlements("family-a-payer").sources.filter((entry) => entry.status === "active").length, 2);
  const full = service.placeRefund("family-a-payer", order.id, { ...input, kind: "full", amount_minor: 1600 }, key());
  providerEvent({ ...outcome, channel_ref: "refund-final", refund_id: full.id, amount_minor: 1600 });
  assert.equal(service.getOrder("family-a-payer", order.id).status, "refunded");
  assert.deepEqual(service.listEntitlements("family-a-payer").sources.filter((item) => item.status === "active")
    .map((item) => item.source), [receipt.source]);
  assert.ok(service.listEntitlements("family-a-payer").free.replay);
});

test("已支付后晚到渠道失败不倒退、过期支付不得凭更名确认、无效日期不移期", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, now, providerEvent, key } = ctx;
  const order = ctx.order();
  const event = { type: "payment.succeeded", order_id: order.id, amount_minor: 1900, channel_ref: "tx-race" };
  providerEvent(event);
  providerEvent({ ...event, type: "payment.failed" });
  assert.equal(service.getOrder("family-a-payer", order.id).status, "paid");
  assert.throws(() => service.placeRefund("family-a-payer", order.id, {
    amount_minor: 100, kind: "unused_period", reason: "错误时间", cutoff_at: "2026-02-31T00:00:00Z",
  }, key()), invalid("invalid_date", 422));
  const expired = ctx.order();
  now.value += 31 * 60_000;
  assert.equal(service.getOrder("family-a-payer", expired.id).status, "closed");
  assert.throws(() => providerEvent({ ...event, order_id: expired.id, channel_ref: "expired-transfer" }),
    invalid("payment_outside_order_window", 409));
  assert.equal(service.listEntitlements("family-a-payer").sources.length, 1);
});

test("机构席位同一家重复复用、竞态只能一家、他人不能读合同，夹具不入正式经营账", async (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, now, key, store } = ctx;
  const contract = ctx.contract();
  assert.throws(() => service.delivery("family-a-payer", contract.id), invalid("contract_not_found", 404));
  const batchKey = key();
  const med = { count: 3, expires_at: "2026-12-08T01:00:00Z" };
  const batch = service.createBatch("contract-admin", contract.id, med, batchKey);
  assert.deepEqual(service.createBatch("contract-admin", contract.id, med, batchKey), batch);
  assert.throws(() => service.createBatch("contract-admin", contract.id, { ...med, count: 1 }, key()),
    invalid("seat_limit", 409));
  const claims = await Promise.allSettled(["family-a-payer", "payer-b"].map(async (actor) =>
    service.redeem(actor, { code: batch.codes[0] }, key())));
  assert.equal(claims.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(claims[1].reason.code, "not_redeemable");
  const first = service.redeem("family-a-payer", { code: batch.codes[0] }, key());
  assert.equal(first.id, claims[0].value.id);
  const delivery = service.delivery("contract-admin", contract.id);
  assert.equal(delivery.allocated_seats, 3);
  assert.equal(delivery.activated_seats, null);
  assert.doesNotMatch(JSON.stringify(delivery), /family-a|payer-b|codes/u);
  service.recordDelivery("institution-operator", contract.id,
    { kind: "sponsorship", receipt: "internal-receipt-11", state: "paid", amount_minor: 1000 }, key());
  assert.equal(service.reconcile("accounting-operator").advertising.net_minor, 0);
  const real = createCommerce({ store, operators, seatSecret: secret });
  assert.equal(real.reconcile("accounting-operator").advertising.net_minor, 0);
  assert.equal(real.listEntitlements("family-a").tier, "free");
  service.freezeContract("contract-admin", contract.id, key());
  assert.throws(() => service.redeem("payer-b", { code: batch.codes[1] }, key()), invalid("benefit_frozen", 409));
  now.value = Date.parse("2026-12-09T01:00:00Z");
  assert.throws(() => service.redeem("payer-b", { code: batch.codes[2] }, key()), invalid("benefit_expired", 409));
});

test("指南独立投放、另一人审批、曝光去重与隐藏阻止当前及后续展示", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, now, key } = ctx;
  const contract = ctx.contract();
  const campaign = service.campaign("editor-author", {
    advertiser: "示例广告主", title: "折扣指南", disclosure: "试点材料", version: 1, contract_id: contract.id,
    destination: "https://advertiser.example/details", column: "savings", pricing_mode: "qualified_exposure",
    start_at: "2026-12-01T00:30:00Z", end_at: "2026-12-02T00:00:00Z",
  }, key());
  assert.deepEqual(service.guide("family-a-payer", "savings").cards, []);
  const approval = { action: "approve", version: 1 };
  assert.throws(() => service.reviewCampaign("editor-author", campaign.id, approval, key()),
    invalid("campaign_review", 409));
  service.reviewCampaign("editor-review", campaign.id, approval, key());
  assert.deepEqual(service.guide("family-a-payer", "care").cards, []);
  const card = service.guide("family-a-payer", "savings").cards[0];
  assert.equal(card.marked_as, "广告");
  assert.equal(card.advertiser, "示例广告主");
  const impression = { display_id: card.display_id, display_token: card.display_token, version: 1,
    card_id: card.id, column: "savings", visible_basis_points: 5_000, visible_ms: 1_000 };
  assert.equal(service.exposure("family-a-payer", impression).qualified, false);
  now.value += 1_000;
  assert.equal(service.exposure("family-a-payer", impression).qualified, true);
  assert.deepEqual(service.exposure("family-a-payer", impression), service.exposure("family-a-payer", impression));
  assert.throws(() => service.exposure("payer-b", impression), invalid("invalid_display", 403));
  service.feedback("family-a-payer", card.id, { action: "complaint", reason: "disturbing" }, key());
  assert.deepEqual(service.guide("family-a-payer", "savings").cards, []);
  assert.equal(service.guide("payer-b", "savings").cards[0].id, card.id);
  const audited = service.campaignReport("editor-review", campaign.id);
  assert.deepEqual([audited.versions[0].qualified_exposures, audited.versions[0].complaints], [1, 1]);
  assert.doesNotMatch(JSON.stringify(audited), /family-a|payer-b/);
  service.reviewCampaign("editor-review", campaign.id, { action: "withdraw", version: 1 }, key());
  assert.deepEqual(service.guide("payer-b", "savings").cards, []);
});

test("行情授权、私域订阅阈值、同事件修订撤回、过期与取消", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, now, key } = ctx;
  assert.throws(() => service.subscribe("family-a-payer", {
    source_id: "blocked-example", currency: "CNY", symbol: "TEST-01", drop_basis_points: 400,
  }, key()), invalid("market_source_closed", 503));
  const subscription = service.subscribe("family-a-payer", {
    source_id: "paper-source", currency: "CNY", symbol: "TEST-01", drop_basis_points: 400,
  }, key());
  const input = { source_id: "paper-source", currency: "CNY", symbol: "TEST-01",
    event_id: "test-quote-41", url: "https://source.example/quote/41", revision: 1,
    observed_at: "2026-12-01T01:00:00Z", expires_at: "2026-12-01T04:00:00Z", comparable: true,
    previous_at: "2026-11-30T03:00:00Z", previous_minor: 10000, price_minor: 9600,
  };
  assert.throws(() => service.publishMarket("market-operator", { ...input, url: "https://unapproved.example/quote" }, key()),
    invalid("invalid_destination", 422));
  service.publishMarket("market-operator", input, key());
  const alert = service.marketAlerts("family-a-payer").alerts[0];
  assert.equal(alert.difference_basis_points, 400);
  assert.equal(alert.state, "active");
  assert.equal(alert.subscription_id, subscription.id);
  assert.equal(service.marketAlerts("payer-b").alerts.length, 0);
  service.publishMarket("market-operator", { ...input, revision: 2, price_minor: 9800 }, key());
  const update = service.marketAlerts("family-a-payer").alerts[0];
  assert.equal(update.id, alert.id);
  assert.equal(update.state, "withdrawn");
  now.value = Date.parse("2026-12-01T04:00:00Z");
  assert.deepEqual(service.marketAlerts("family-a-payer"), { alerts: [] });
  assert.throws(() => service.unsubscribe("payer-b", subscription.id, key()), invalid("subscription_not_found", 404));
  service.unsubscribe("family-a-payer", subscription.id, key());
  assert.equal(service.listSubscriptions("family-a-payer")[0].active, false);
});

test("合作专区受批准、明确进入和机构白名单约束，撤下后不再发跳转", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, key } = ctx;
  const partner = {
    id: "fixture-partner", entity: "演示机构", expires_at: "2026-12-02T01:00:00Z",
    approval_ref: "proof-123", contract_ref: "contract-882", disclosure: "下一页由演示机构承接。",
    complaint: "合同规定的客户支持渠道", destination: "https://approved.example/channels",
  };
  assert.throws(() => service.publishPartner("payer-b", partner, key()), invalid("commerce_operator_required", 403));
  assert.throws(() => service.publishPartner("partner-operator", { ...partner, destination: "https://other.example" }, key()),
    invalid("invalid_destination", 422));
  service.publishPartner("partner-operator", partner, key());
  const sections = service.listPartners().sections;
  assert.equal(sections[0].destination_host, "approved.example");
  assert.equal(sections[0].destination, undefined);
  assert.throws(() => service.authorizePartnerLink("family-a-payer", partner.id, { confirmed: false }, key()),
    invalid("partnership_closed", 403));
  const result = service.authorizePartnerLink("family-a-payer", partner.id, { confirmed: true }, key());
  assert.equal(result.destination, partner.destination);
  assert.doesNotMatch(result.destination, /account|family|payer|amount/);
  service.withdrawPartner("partner-operator", partner.id, key());
  assert.equal(service.listPartners().sections.length, 0);
  assert.throws(() => service.authorizePartnerLink("family-a-payer", partner.id, { confirmed: true }, key()),
    invalid("partner_unavailable", 404));
});

test("公告订阅无须价格和阈值，撤稿保持原事件，夹具公告不会进入实际配置", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, key, options } = ctx;
  service.subscribe("family-a-payer", {
    kind: "announcement", source_id: "paper-source", currency: "CNY", symbol: "TEST-01",
  }, key());
  const input = {
    kind: "announcement", source_id: "paper-source", currency: "CNY", symbol: "TEST-01",
    event_id: "public-announcement-test", title: "演示公告", url: "https://source.example/announcement/41", revision: 1,
    observed_at: "2026-12-01T01:00:00Z", expires_at: "2026-12-01T04:00:00Z",
  };
  service.publishMarket("market-operator", input, key());
  const alert = service.marketAlerts("family-a-payer").alerts[0];
  assert.equal(alert.announcement_title, "演示公告");
  assert.equal(alert.difference_basis_points, null);
  service.publishMarket("market-operator", { ...input, retracted: true, revision: 2 }, key());
  assert.equal(service.marketAlerts("family-a-payer").alerts[0].id, alert.id);
  assert.equal(service.marketAlerts("family-a-payer").alerts[0].state, "withdrawn");
  const real = createCommerce({ ...options, fixtureMode: false });
  assert.deepEqual(real.marketAlerts("family-a-payer").alerts, []);
  assert.deepEqual(real.listSubscriptions("family-a-payer"), []);
});

test("软件许可的部署验收留隔离、培训、数据退出回执，跨合同不可复用", (t) => {
  const ctx = sample();
  t.after(() => ctx.store.close());
  const { service, key } = ctx;
  const licensed = () => service.createContract("institution-operator", {
    title: "演示软件许可", administrator: "contract-admin", expires_at: "2026-12-15T03:00:00Z",
    seat_limit: 3, offer_id: "fixture-month", deliverables: [
      { kind: "license", title: "独立部署", expected_minor: 9000 },
    ],
  }, key());
  const alpha = licensed();
  const beta = licensed();
  const input = {
    isolated_instance: "fixture-instance-01", version: "demo-v0.1", expires_at: "2026-12-14T00:00:00Z",
    isolated_verified: true, demo_data_only: true, deployment_receipt: "deployment-001",
    training_receipt: "training-001", support_plan: "support-001", data_exit_policy: "exit-001",
  };
  assert.throws(() => service.deploymentRecord("contract-admin", alpha.id, input, key()), invalid("commerce_operator_required", 403));
  assert.throws(() => service.deploymentRecord("institution-operator", alpha.id, { ...input, demo_data_only: false }, key()),
    invalid("deployment_evidence", 422));
  const approved = service.deploymentRecord("institution-operator", alpha.id, input, key());
  assert.equal(approved.status, "accepted");
  assert.equal(service.delivery("contract-admin", alpha.id).deployment.training_receipt, "training-001");
  assert.throws(() => service.deploymentRecord("institution-operator", beta.id, input, key()),
    invalid("instance_allocated", 409));
  service.endDeployment("institution-operator", alpha.id, key());
  assert.equal(service.delivery("contract-admin", alpha.id).deployment.status, "withdrawn");
});

test("HTTP 路由可联动且经签名的回调使用独立身份", async (t) => {
  const ctx = sample();
  const service = productHttp({
    identity: { session: (token) => token === "test-session" ? { id: "family-a-payer" } : null },
    apiRoutes: commerceRoutes(ctx.options),
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(async () => { service.close(); await once(service, "close"); ctx.store.close(); });
  const base = `http://127.0.0.1:${service.address().port}`;
  const request = (path, { content, headers = {}, method = "GET" } = {}) => fetch(base + path, {
    method, headers: content ? { "content-type": "application/json", ...headers } : headers,
    body: content && JSON.stringify(content),
  });
  assert.equal((await request("/v1/offers")).status, 200);
  assert.equal((await request("/v1/entitlements")).status, 401);
  const cookie = "chicken_egg_orca_session=test-session";
  const orderResponse = await request("/v1/orders", { method: "POST",
    content: { offer_id: "fixture-month", offer_version: 1 }, headers: { cookie, "idempotency-key": ctx.key() } });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  const ts = String(Math.floor(ctx.now.value / 1000));
  const payload = { mode: "fixture", event_id: "http-test-payment", type: "payment.succeeded", currency: "CNY",
    order_id: order.id, amount_minor: 1900, channel_ref: "x-http-pay", occurred_at: new Date(start).toISOString() };
  const failed = await request("/v1/commerce/provider/callbacks", { method: "POST", content: payload });
  assert.equal(failed.status, 401);
  const callback = await request("/v1/commerce/provider/callbacks", { method: "POST", content: payload,
    headers: { "x-chicken-timestamp": ts, "x-chicken-signature": paymentSignature(secret, ts, payload) } });
  assert.equal(callback.status, 200);
  assert.equal((await (await request("/v1/entitlements", { headers: { cookie } })).json()).tier, "member");
});
