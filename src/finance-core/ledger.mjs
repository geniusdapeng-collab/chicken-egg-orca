import { balanceProjection, calibrationView, conditionAvailable, createCalibration } from "./balances.mjs";
import { currencyCode } from "./portfolio.mjs";
import { add, amount, businessDate, digest, entity, fail, id, instant, keyOnce, listOf, opaque, optionalText, text, today as businessToday, useCurrency, versioned } from "./common.mjs";

const ACCOUNT_KINDS = new Set(["cash", "investment", "credit"]);
const DRAFT_KINDS = new Set(["income", "expense", "transfer", "repayment", "refund", "yield", "external-in", "external-out", "reinvest", "reversal", "fee"]);
const incoming = new Set(["income", "refund", "yield", "external-in"]);
const internal = new Set(["transfer", "repayment", "reinvest"]);

export function can(state, actor, account, action, nowISO, purpose = "finance") {
  if (!account) return false;
  if (account.ownerId === actor) return true;
  const grant = state.grants.find((row) => row.accountId === account.id && row.userId === actor);
  return !!grant && !grant.revokedAt && (!grant.expiresAt || grant.expiresAt > nowISO)
    && grant.purposes.includes(purpose) && grant.permissions.includes(action);
}

export function accessAccount(state, actor, accountId, action, nowISO, purpose = "finance") {
  const account = entity(state.accounts, opaque(accountId));
  if (!can(state, actor, account, "view", nowISO, purpose)) fail("not_found", "没有可见的账户", 404);
  if (!can(state, actor, account, action, nowISO, purpose)) fail("forbidden", "当前授权不允许该操作", 403);
  return account;
}

export function scopedAccounts(state, actor, input, nowISO, action = "view", purpose = "finance") {
  const selected = input.accountIds ?? (input.accountId ? [input.accountId] : null);
  if (selected) {
    return [...new Set(listOf(selected))].map((accountId) => accessAccount(state, actor, accountId, action, nowISO, purpose));
  }
  return state.accounts.filter((account) => can(state, actor, account, action, nowISO, purpose));
}

export function accountView(state, actor, account, on) {
  const project = balanceProjection(state, account, on);
  const { balanceMinor, knownBalanceMinor, anchor, frozenMinor, reserveMinor, pendingReceiptIds } = project;
  const isOwner = account.ownerId === actor;
  return {
    id: account.id, name: account.name, kind: account.kind, currency: account.currency,
    ownerId: account.ownerId, isOwner, asOf: anchor?.asOf ?? account.asOf, openingAsOf: account.asOf,
    source: anchor?.source ?? account.source, analysisOnly: !!account.analysisOnly,
    balanceMinor, knownBalanceMinor, balanceStatus: pendingReceiptIds.length ? "needs-reconciliation" : balanceMinor === null ? "unknown" : "known",
    calibration: calibrationView(anchor, isOwner), pendingReceiptCount: pendingReceiptIds.length,
    pendingReceiptIds: isOwner ? pendingReceiptIds : [], externalAccountId: isOwner ? account.externalAccountId : null,
    availableMinor: account.kind === "cash" ? conditionAvailable(project) : balanceMinor === null ? null : 0,
    liabilityMinor: account.kind === "credit" && balanceMinor !== null ? Math.max(0, -balanceMinor) : 0,
    frozenMinor, reserveMinor, version: account.version,
  };
}

export function createAccount(state, actor, input, date) {
  const { name, openingMinor, currency, externalAccountId } = input;
  let kind = input.kind ?? "cash";
  if (kind === "checking" || kind === "savings") kind = "cash";
  if (!ACCOUNT_KINDS.has(kind)) fail("invalid_account_kind", "不支持的账户类型");
  const source = input.source ?? "self-reported";
  if (!["self-reported", "fixture", "sure", "statement"].includes(source)) fail("invalid_source", "余额来源未登记");
  const analysisOnly = input.analysisOnly === true;
  if (analysisOnly && kind !== "investment") fail("invalid_account_kind", "原币投资投影账户须属于投资类型");
  const fields = {
    ownerId: actor, name: text(name, "账户名称"), kind, analysisOnly,
    currency: analysisOnly ? currencyCode(currency ?? "CNY") : useCurrency(currency),
    openingMinor: openingMinor == null ? null : amount(openingMinor, { signed: kind !== "credit" }),
    asOf: businessDate(input.asOf ?? date), source, externalAccountId: optionalText(externalAccountId, "原机构账户编号", 180),
    frozenMinor: amount(input.frozenMinor ?? 0), reserveMinor: amount(input.reserveMinor ?? 0),
  };
  if (fields.kind === "credit" && fields.openingMinor !== null) fields.openingMinor = fields.openingMinor === 0 ? 0 : -fields.openingMinor;
  const reference = keyOnce(state, actor, "create-account", input.key, { ...fields, asOf: input.asOf ?? null }, () => {
    if (fields.externalAccountId && state.accounts.some((item) => item.externalAccountId === fields.externalAccountId)) {
      fail("account_exists", "该外部账户已关联", 409);
    }
    const row = { id: id(), ...fields, version: 1 };
    state.accounts.push(row);
    return row.id;
  }, false);
  return accountView(state, actor, entity(state.accounts, reference), date);
}

export function rawBalance(state, account, on, beforeDay = false) {
  return balanceProjection(state, account, on, beforeDay).balanceMinor;
}

export function availableBalance(state, account, on) {
  return conditionAvailable(balanceProjection(state, account, on));
}

export function calibrateBalance(state, actor, input, nowISO, currentDate) {
  const account = accessAccount(state, actor, input.accountId, "view", nowISO);
  const calibration = createCalibration(state, actor, account, input, nowISO, currentDate);
  return { calibration: calibrationView(calibration, true), account: accountView(state, actor, account, currentDate) };
}

export function listCalibrations(state, actor, input, nowISO) {
  const account = accessAccount(state, actor, input.accountId, "view", nowISO);
  const rows = [...account.calibrations ?? []].sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt) || b.sequence - a.sequence);
  return { accountId: account.id, version: account.version, asOf: nowISO,
    calibrations: rows.map((row) => calibrationView(row, account.ownerId === actor)) };
}

export function normalizeDraft(state, actor, input, nowISO, prior = {}) {
  const fields = { ...prior, ...input };
  const account = accessAccount(state, actor, fields.accountId, "draft", nowISO);
  if (account.analysisOnly) fail("readonly_portfolio_account", "原币投资投影只接机构对账数据");
  const kind = fields.kind;
  if (!DRAFT_KINDS.has(kind)) fail("invalid_transaction_kind", "不支持的账务类型");
  const date = businessDate(fields.date);
  if (date < account.asOf) fail("before_opening_balance", "交易日期早于账户起算，需先校对期初记录");
  const targetAccountId = fields.targetAccountId == null ? null : opaque(fields.targetAccountId);
  if (internal.has(kind)) {
    if (!targetAccountId || targetAccountId === account.id) fail("invalid_target", "内部转账需要一个不同的转入账户");
    const target = accessAccount(state, actor, targetAccountId, "draft", nowISO);
    if (target.analysisOnly) fail("readonly_portfolio_account", "原币投资投影只接机构对账数据");
    if (date < target.asOf) fail("before_opening_balance", "交易日期早于转入账户起算，需先校对期初记录");
    if (kind === "repayment" && (account.kind !== "cash" || target.kind !== "credit")) fail("invalid_target", "还款必须从现金账户记至信用账户");
    if (kind === "reinvest" && target.kind !== "investment") fail("invalid_target", "再投入须关联投资账户");
    if (kind === "transfer" && (account.kind === "credit" || target.kind === "credit")) fail("invalid_target", "信用账户请使用消费与还款");
  } else if (targetAccountId) {
    fail("invalid_target", "该类型只有一个记账账户");
  }
  const originalReceiptId = fields.originalReceiptId == null ? null : opaque(fields.originalReceiptId);
  if ((kind === "refund" || kind === "reversal") && !originalReceiptId) fail("missing_original_receipt", "退款或冲回须关联原入账凭证");
  if ((kind === "refund" || kind === "reversal") && originalReceiptId) {
    const original = receiptFor(state, actor, originalReceiptId, nowISO);
    if (original.accountId !== account.id || original.date > date) fail("invalid_original_receipt", "退款或冲回须核对同一账户和原发生日期");
  }
  if (kind === "yield" && account.kind === "credit") fail("invalid_account_kind", "信用额度不能核对为到账现金收益");
  const occurredAt = fields.occurredAt == null ? null : instant(fields.occurredAt);
  if (occurredAt && businessToday(new Date(occurredAt)) !== date) fail("invalid_fact_instant", "到账时刻须属于交易业务日");
  return {
    accountId: account.id, targetAccountId, kind, date, amountMinor: amount(fields.amountMinor, { nonzero: true }),
    currency: useCurrency(fields.currency ?? account.currency),
    description: text(fields.description, "说明", 240),
    reference: optionalText(fields.reference, "凭证说明", 220),
    sourceKey: optionalText(fields.sourceKey, "来源业务编号", 180),
    categoryId: optionalText(fields.categoryId, "分类", 80),
    artifactId: optionalText(fields.artifactId, "凭证编号", 150),
    occurredAt,
    originalReceiptId, planId: fields.planId == null ? null : opaque(fields.planId),
    yieldComponent: kind === "yield" ? (fields.yieldComponent === "dividend" ? "dividend" : "interest") : null,
    automaticallyReinvested: kind === "yield" && fields.automaticallyReinvested === true,
  };
}

export const draftDigest = (draft) => digest({ fields: draft.fields, version: draft.version });
export function draftFor(state, actor, draftId, nowISO, purpose = "finance") {
  const draft = entity(state.drafts, opaque(draftId));
  if (draft.ownerId !== actor) fail("not_found", "没有可见的草稿", 404);
  accessAccount(state, actor, draft.fields.accountId, "draft", nowISO, purpose);
  if (draft.fields.targetAccountId) accessAccount(state, actor, draft.fields.targetAccountId, "draft", nowISO, purpose);
  return draft;
}

export function putDraft(state, actor, input, nowISO) {
  const fields = normalizeDraft(state, actor, input, nowISO);
  const draft = { id: id(), ownerId: actor, fields, createdAt: nowISO, version: 1, status: "draft", receiptId: null };
  state.drafts.push(draft);
  return { ...draft, confirmDigest: draftDigest(draft) };
}

export function patchDraft(state, actor, input, nowISO) {
  const draft = draftFor(state, actor, input.draftId, nowISO);
  versioned(draft, input.version ?? input.expectedVersion);
  if (draft.status !== "draft") fail("draft_frozen", "交易已确认。如需更正请关联原回执", 409);
  draft.fields = normalizeDraft(state, actor, input.changes, nowISO, draft.fields);
  draft.version += 1;
  return { ...draft, confirmDigest: draftDigest(draft) };
}

export function receiptFor(state, actor, receiptId, nowISO, action = "transactions", purpose = "finance") {
  const receipt = entity(state.transactions, opaque(receiptId));
  if (!receipt.legs.some((leg) => {
    const account = state.accounts.find((row) => row.id === leg.accountId);
    return can(state, actor, account, action, nowISO, purpose);
  })) fail("not_found", "没有可见的记账回执", 404);
  return receipt;
}

export function receiptView(state, actor, row, nowISO, scope, purpose = "finance") {
  const visibleIds = scope ?? new Set(scopedAccounts(state, actor, {}, nowISO, "transactions", purpose).map(({ id }) => id));
  const legs = row.legs.filter((leg) => visibleIds.has(leg.accountId));
  const own = row.ownerId === actor;
  const primary = visibleIds.has(row.accountId);
  return {
    id: row.id, kind: row.kind, amountMinor: row.amountMinor, currency: row.currency,
    description: primary && (own || legs.length === row.legs.length) ? row.description : "账户间调拨",
    date: row.date, accountId: primary ? row.accountId : legs[0].accountId,
    targetAccountId: visibleIds.has(row.targetAccountId) ? row.targetAccountId : null,
    sourceKey: own ? row.sourceKey : null, artifactId: own ? row.artifactId : null,
    remoteReceipt: own ? row.remoteReceipt ?? null : null,
    reference: own ? row.reference : null, recordedAt: row.recordedAt, occurredAt: row.occurredAt,
    ownerId: own ? row.ownerId : null, originalReceiptId: own ? row.originalReceiptId : null,
    planId: own ? row.planId : null, categoryId: primary ? row.categoryId : null, legs,
  };
}

export function postDraft(state, actor, draft, nowISO, today) {
  const fields = draft.fields;
  const account = accessAccount(state, actor, fields.accountId, "confirm", nowISO);
  if (fields.targetAccountId) accessAccount(state, actor, fields.targetAccountId, "confirm", nowISO);
  if (fields.date > today || (fields.occurredAt && fields.occurredAt > nowISO)) fail("future_fact", "未来日期应记录为计划");
  const fieldHash = digest({
    amountMinor: fields.amountMinor, kind: fields.kind, date: fields.date,
    targetAccountId: fields.targetAccountId, originalReceiptId: fields.originalReceiptId,
    currency: fields.currency, yieldComponent: fields.yieldComponent, automaticallyReinvested: fields.automaticallyReinvested,
  });
  if (fields.sourceKey) {
    const prior = state.transactions.find((row) => row.accountId === fields.accountId && row.sourceKey === fields.sourceKey);
    if (prior) {
      if (prior.fieldHash !== fieldHash) fail("source_conflict", "来源回执与账本内容不一致", 409);
      if (!state.evidence.some((item) => item.receiptId === prior.id && item.draftId === draft.id)) {
        state.evidence.push({ receiptId: prior.id, draftId: draft.id, ownerId: actor, artifactId: fields.artifactId, reference: fields.reference, recordedAt: nowISO });
      }
      return prior;
    }
  }
  const original = fields.originalReceiptId ? receiptFor(state, actor, fields.originalReceiptId, nowISO) : null;
  let legs;
  if (fields.kind === "refund" || fields.kind === "reversal") {
    if ((fields.kind === "refund" && original.kind !== "expense") || ["refund", "reversal"].includes(original.kind)) {
      fail("invalid_original_receipt", "此回执不支持该退款或冲回操作");
    }
    const posted = state.transactions.filter((row) => row.originalReceiptId === original.id && ["refund", "reversal"].includes(row.kind));
    if (fields.amountMinor > add(original.amountMinor, -add(...posted.map((row) => row.amountMinor)))) {
      fail("refund_exceeded", "已退及本次金额超过原回执", 409);
    }
    legs = original.legs.map((leg) => {
      accessAccount(state, actor, leg.accountId, "confirm", nowISO);
      return { accountId: leg.accountId, signedMinor: leg.signedMinor > 0 ? -fields.amountMinor : fields.amountMinor };
    });
  } else {
    const signedMinor = incoming.has(fields.kind) ? fields.amountMinor : -fields.amountMinor;
    legs = [{ accountId: account.id, signedMinor }];
    if (fields.targetAccountId) legs.push({ accountId: fields.targetAccountId, signedMinor: fields.amountMinor });
  }
  for (const leg of legs) {
    const target = entity(state.accounts, leg.accountId);
    const current = rawBalance(state, target, today);
    if (current !== null) add(current, leg.signedMinor);
  }
  const row = { id: id(), ...fields, fieldHash, ownerId: actor, recordedAt: nowISO, legs };
  state.transactions.push(row);
  for (const leg of legs) entity(state.accounts, leg.accountId).version += 1;
  return row;
}

export function getBalances(state, actor, input, nowISO, defaultDate) {
  const on = businessDate(input.on ?? defaultDate);
  const candidates = scopedAccounts(state, actor, input, nowISO, "view", input.purpose);
  const accounts = candidates.map((row) => accountView(state, actor, row, on));
  const cash = accounts.filter((account) => account.kind === "cash");
  const knownAvailableMinor = cash.some((row) => row.availableMinor !== null) ? add(...cash.map((row) => row.availableMinor ?? 0)) : null;
  return {
    accounts, on, asOf: nowISO, version: state.version, dataVersion: state.version,
    totalAvailableMinor: cash.every((row) => row.availableMinor !== null) ? knownAvailableMinor : null,
    knownAvailableMinor,
    coverage: { knownAccountCount: cash.filter((row) => row.availableMinor !== null).length, unknownAccountIds: cash.filter((row) => row.availableMinor === null).map((row) => row.id) },
  };
}

export function listTransactions(state, actor, input, nowISO) {
  const from = input.from == null ? null : businessDate(input.from);
  const to = input.to == null ? null : businessDate(input.to);
  if (from && to && from > to) fail("invalid_date_range", "开始日期不能晚于结束日期");
  const limit = input.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail("invalid_limit", "分页每页限 1–100 条");
  const scope = new Set(scopedAccounts(state, actor, input, nowISO, "transactions", input.purpose).map(({ id }) => id));
  const scopeKey = digest({ ids: [...scope].sort(), from, to, categoryId: input.categoryId, version: state.version });
  let offset = 0;
  if (input.cursor != null) {
    if (typeof input.cursor !== "string" || input.cursor.length > 96 || !/^\d+\.[a-f0-9]{64}$/.test(input.cursor)) fail("invalid_cursor", "分页游标不合法");
    const [raw, originalScope] = input.cursor.split(".");
    if (originalScope !== scopeKey) fail("stale_cursor", "账户范围或账本已变化，请从第一页重新读取", 409);
    offset = Number(raw);
    if (!Number.isSafeInteger(offset)) fail("invalid_cursor", "分页游标不合法");
  }
  const rows = state.transactions.filter((row) => row.legs.some((leg) => scope.has(leg.accountId)) &&
    (!from || row.date >= from) && (!to || row.date <= to) &&
    (!input.categoryId || (scope.has(row.accountId) && row.categoryId === input.categoryId)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.recordedAt.localeCompare(a.recordedAt) || a.id.localeCompare(b.id));
  return {
    transactions: rows.slice(offset, offset + limit).map((row) => receiptView(state, actor, row, nowISO, scope, input.purpose)),
    nextCursor: offset + limit < rows.length ? `${offset + limit}.${scopeKey}` : null,
    asOf: nowISO, version: state.version, dataVersion: state.version,
    coverage: { accountIds: [...scope], from, to },
  };
}
