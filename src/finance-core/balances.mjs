import { add, amount, businessDate, digest, entity, fail, id, instant, keyOnce, listOf, opaque, optionalText, text, today, versioned } from "./common.mjs";

const SOURCES = new Set(["self-reported", "statement", "sure", "fixture"]);

export function latestCalibration(account, on, beforeDay = false, effectiveThrough = null) {
  let latest = null;
  for (const row of account.calibrations ?? []) {
    if (row.asOf > on || (beforeDay && row.asOf === on) || (effectiveThrough && row.effectiveAt > effectiveThrough)) continue;
    if (!latest || row.effectiveAt > latest.effectiveAt ||
      (row.effectiveAt === latest.effectiveAt && row.sequence > latest.sequence)) latest = row;
  }
  return latest;
}

// A known posting time and explicit covered receipt both explain why a real event is already included.
// An untimed receipt first posted after the snapshot cannot establish which side of the boundary it belongs to.
export function movementAtCalibration(transaction, calibration, accountId) {
  if (!transaction.legs.some((leg) => leg.accountId === accountId)) return "outside-account";
  if (!calibration || transaction.date > calibration.asOf) return "subsequent";
  if (transaction.date < calibration.asOf) return "covered";
  if (calibration.coveredReceiptIds.includes(transaction.id) ||
    (transaction.sourceKey && calibration.coveredSourceKeys.includes(transaction.sourceKey))) {
    return transaction.occurredAt && transaction.occurredAt > calibration.effectiveAt ? "uncertain" : "covered";
  }
  if (transaction.occurredAt) return transaction.occurredAt <= calibration.effectiveAt ? "covered" : "subsequent";
  return "uncertain";
}

export function balanceProjection(state, account, on, beforeDay = false) {
  const anchor = latestCalibration(account, on, beforeDay);
  const base = anchor ? anchor.balanceMinor : on < account.asOf ? null : account.openingMinor;
  const start = anchor?.asOf ?? account.asOf;
  const frozenMinor = anchor?.frozenMinor ?? account.frozenMinor;
  const reserveMinor = anchor?.reserveMinor ?? account.reserveMinor;
  const pendingReceiptIds = [];
  if (base === null) return { balanceMinor: null, knownBalanceMinor: null, anchor, frozenMinor, reserveMinor, pendingReceiptIds };
  const deltas = [];
  for (const row of state.transactions) {
    if (row.date < start || row.date > on || (beforeDay && row.date === on)) continue;
    const classification = movementAtCalibration(row, anchor, account.id);
    if (classification === "uncertain") pendingReceiptIds.push(row.id);
    if (classification === "subsequent") {
      for (const leg of row.legs) if (leg.accountId === account.id) deltas.push(leg.signedMinor);
    }
  }
  const knownBalanceMinor = add(base, ...deltas);
  return { balanceMinor: pendingReceiptIds.length ? null : knownBalanceMinor, knownBalanceMinor, anchor, frozenMinor, reserveMinor, pendingReceiptIds };
}

export function conditionAvailable(project) {
  return project.balanceMinor === null ? null : add(project.balanceMinor, -project.frozenMinor, -project.reserveMinor);
}

export function createCalibration(state, actor, account, input, nowISO, currentDate) {
  if (account.ownerId !== actor) fail("forbidden", "仅账户持有人能校准余额", 403);
  if (account.analysisOnly) fail("readonly_portfolio_account", "投资投影使用带凭证的估值记录");
  if (!Object.hasOwn(input, "balanceMinor")) fail("invalid_amount", "请填写核对余额，或明确标记余额未知");
  const measured = input.balanceMinor === null ? null : amount(input.balanceMinor, { signed: account.kind !== "credit" });
  const measuredSigned = account.kind === "credit" && measured ? -measured : measured;
  const expected = input.version ?? input.expectedVersion;
  if (!Number.isSafeInteger(expected) || expected < 1) fail("missing_account_version", "请先刷新并核对账户版本");
  const effectiveFromCaller = input.effectiveAt == null ? null : instant(input.effectiveAt);
  const asOf = businessDate(input.asOf ?? (effectiveFromCaller ? today(new Date(effectiveFromCaller)) : currentDate));
  if (asOf < account.asOf || asOf > currentDate) fail("invalid_calibration_date", "校准日期须在账本起算日与当前业务日之间");
  const effectiveAt = effectiveFromCaller ?? (asOf === currentDate ? nowISO : instant(`${asOf}T23:59:59.999+08:00`));
  if (today(new Date(effectiveAt)) !== asOf || effectiveAt > nowISO) fail("invalid_calibration_instant", "校准时刻须属于所选业务日且已经发生");
  const source = input.source ?? "self-reported";
  if (!SOURCES.has(source)) fail("invalid_source", "余额来源未登记");
  const sourceKey = optionalText(input.sourceKey, "原机构余额编号", 180);
  const sourceWatermark = optionalText(input.sourceWatermark, "原机构水位", 180);
  if ((source === "sure" || source === "statement") && !sourceKey && !sourceWatermark) fail("missing_calibration_source", "同步校准须提供余额凭证号或机构水位");
  const requestedReceipts = [...new Set(listOf(input.coveredReceiptIds ?? [], 2000).map(opaque))].sort();
  const coveredSourceKeys = [...new Set(listOf(input.coveredSourceKeys ?? [], 2000).map((value) => text(value, "机构流水编号", 180)))].sort();
  const recorded = state.transactions.filter((transaction) => transaction.date === asOf &&
    transaction.legs.some((leg) => leg.accountId === account.id));
  const explicitSourceKeys = new Set(coveredSourceKeys);
  for (const receiptId of requestedReceipts) {
    const receipt = entity(state.transactions, receiptId);
    if (!receipt.legs.some((leg) => leg.accountId === account.id)) fail("not_found", "没有可覆盖的账户凭证", 404);
    if (receipt.date > asOf || (receipt.occurredAt && receipt.occurredAt > effectiveAt)) {
      fail("invalid_coverage", "校准余额不能覆盖测量之后发生的流水");
    }
  }
  if (state.transactions.some((row) => row.sourceKey && explicitSourceKeys.has(row.sourceKey) &&
    row.legs.some((leg) => leg.accountId === account.id) &&
    (row.date > asOf || (row.occurredAt && row.occurredAt > effectiveAt)))) {
    fail("invalid_coverage", "校准余额不能覆盖测量之后发生的机构流水");
  }
  const frozenMinor = input.frozenMinor == null ? null : amount(input.frozenMinor);
  const reserveMinor = input.reserveMinor == null ? null : amount(input.reserveMinor);
  const requestedIncludePosted = input.includeSameDayPosted ?? null;
  if (requestedIncludePosted !== null && typeof requestedIncludePosted !== "boolean") fail("invalid_coverage", "请明确是否覆盖同日已显示流水");
  const basis = { accountId: account.id, includeSameDayPosted: requestedIncludePosted, balanceMinor: measuredSigned, requestedAsOf: input.asOf == null ? null : asOf, effectiveFromCaller,
    source, sourceKey, sourceWatermark, requestedReceipts, coveredSourceKeys, frozenMinor, reserveMinor };
  const basisHash = digest(basis);
  account.calibrations ??= [];
  const existing = sourceKey || sourceWatermark ? account.calibrations.find((row) =>
    row.source === source && row.sourceKey === sourceKey && row.sourceWatermark === sourceWatermark) : null;
  const reference = keyOnce(state, actor, "calibrate-balance", input.key, { ...basis, expected }, () => {
    if (existing) {
      if (existing.basisHash !== basisHash) fail("calibration_source_conflict", "同一原机构余额依据对应了不同内容", 409);
      return existing.id;
    }
    versioned(account, expected);
    // When the user attests the current balance includes shown posted transactions, keep the exact set.
    // Historical or timestamped imports must explicitly identify untimed same-day receipts.
    const includeSameDayPosted = input.includeSameDayPosted ?? (!effectiveFromCaller && asOf === currentDate && source === "self-reported");
    const prior = latestCalibration(account, asOf, false, effectiveAt);
    const sameDayPrior = prior?.asOf === asOf ? prior : null;
    const coveredReceiptIds = new Set([...(sameDayPrior?.coveredReceiptIds ?? []), ...requestedReceipts]);
    const stillCoveredSourceKeys = new Set([...(sameDayPrior?.coveredSourceKeys ?? []), ...coveredSourceKeys]);
    if (includeSameDayPosted) {
      for (const receipt of recorded.filter((row) => !row.occurredAt && row.recordedAt <= effectiveAt)) coveredReceiptIds.add(receipt.id);
    }
    const row = {
      id: id(), accountId: account.id, asOf, effectiveAt, balanceMinor: measuredSigned, source, sourceKey, sourceWatermark,
      coveredReceiptIds: [...coveredReceiptIds].sort(), coveredSourceKeys: [...stillCoveredSourceKeys].sort(), frozenMinor: frozenMinor ?? prior?.frozenMinor ?? account.frozenMinor,
      reserveMinor: reserveMinor ?? prior?.reserveMinor ?? account.reserveMinor, sequence: account.version + 1, basisHash,
      recordedAt: nowISO, ownerId: actor,
    };
    account.calibrations.push(row);
    account.version += 1;
    return row.id;
  });
  return entity(account.calibrations, reference);
}

export function calibrationView(row, isOwner) {
  if (!row) return null;
  const { id: anchorId, asOf, effectiveAt, source, recordedAt, sequence } = row;
  const result = { id: anchorId, asOf, effectiveAt, source, recordedAt, sequence };
  return isOwner ? {
    ...result, balanceMinor: row.balanceMinor, sourceKey: row.sourceKey, sourceWatermark: row.sourceWatermark,
    coveredReceiptIds: row.coveredReceiptIds, coveredSourceKeys: row.coveredSourceKeys,
  } : result;
}
