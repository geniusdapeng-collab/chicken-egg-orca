import { add, advance, amount, businessDate, entity, fail, id, instant, keyOnce, listOf, opaque, optionalText, text, versioned } from "./common.mjs";
import { accessAccount, can, receiptFor, scopedAccounts } from "./ledger.mjs";
import { balanceProjection, conditionAvailable, latestCalibration, movementAtCalibration } from "./balances.mjs";

function ownerPlan(state, actor, planId, nowISO) {
  const plan = entity(state.plans, opaque(planId));
  if (plan.ownerId !== actor) fail("not_found", "没有可见的计划", 404);
  if (plan.accountId) accessAccount(state, actor, plan.accountId, "view", nowISO);
  return plan;
}

export function award(state, actor, planId, stage, date) {
  const existing = state.rewards.find((row) => row.actor === actor && row.planId === planId && row.stage === stage);
  if (existing) return existing;
  const used = add(...state.rewards.filter((row) => row.actor === actor && row.date === date).map((row) => row.points - row.reversed));
  const points = Math.min(stage === "saved" ? 10 : 15, Math.max(0, 50 - used));
  const reward = { id: id(), actor, planId, stage, points, date, reversed: 0, reversalReason: null };
  state.rewards.push(reward);
  return reward;
}

export function createPlan(state, actor, input, nowISO, date) {
  const fields = normalizePlan(state, actor, input, nowISO);
  const key = input.key ?? input.decisionId;
  const reference = keyOnce(state, actor, "create-plan", key, fields, () => {
    if (input.observedImpactVersion != null && input.observedImpactVersion !== state.version) {
      fail("stale_snapshot", "当前事实已变化，请重新预览", 409, { currentVersion: state.version });
    }
    return appendPlan(state, actor, fields, nowISO, date).id;
  });
  return planView(state, ownerPlan(state, actor, reference, nowISO), actor, nowISO);
}

export function normalizePlan(state, actor, input, nowISO) {
  const accountId = input.accountId == null ? null : opaque(input.accountId);
  if (accountId) accessAccount(state, actor, accountId, "plan", nowISO);
  const kind = input.kind ?? "expense";
  if (!["income", "expense", "reminder"].includes(kind)) fail("invalid_plan_kind", "计划须为收入、支出或提醒");
  const certainty = input.certainty ?? "confirmed";
  if (!["confirmed", "estimate", "candidate"].includes(certainty)) fail("invalid_certainty", "计划缺少有效的确定程度");
  const amountMinor = input.amountMinor == null ? null : amount(input.amountMinor);
  if (amountMinor === 0 && kind === "expense") fail("invalid_amount", "支出计划金额须大于零");
  return {
    accountId, kind, certainty, amountMinor,
    date: businessDate(input.date ?? input.dueOn),
    description: text(input.description ?? input.item, "计划事项", 240),
    mandatory: kind === "expense" && input.mandatory === true,
    decisionId: optionalText(input.decisionId, "决定编号", 160),
    source: optionalText(input.source, "来源", 160),
  };
}

export function appendPlan(state, actor, fields, nowISO, date) {
  const plan = { id: id(), ownerId: actor, ...fields, version: 1, status: "scheduled", actualReceiptIds: [],
    createdAt: nowISO, updatedAt: nowISO, review: null, sharedWith: [] };
  state.plans.push(plan);
  if (plan.decisionId) award(state, actor, plan.id, "saved", date);
  return plan;
}

export function paidPlan(state, plan) {
  return add(...plan.actualReceiptIds.map((id) => {
    const receipt = entity(state.transactions, id);
    const reversed = state.transactions.filter((candidate) => candidate.originalReceiptId === id);
    return add(receipt.amountMinor, -add(...reversed.map((row) => row.amountMinor)));
  }));
}

export function attachReceipt(state, actor, planId, receiptId, nowISO) {
  const plan = ownerPlan(state, actor, planId, nowISO);
  const receipt = receiptFor(state, actor, receiptId, nowISO);
  if (plan.actualReceiptIds.includes(receipt.id)) return plan;
  if (plan.status === "cancelled" || plan.status === "not-purchased") fail("plan_closed", "此计划已结束，请先更正复盘", 409);
  if (plan.kind === "reminder" || (plan.kind === "expense" && receipt.kind !== "expense") ||
    (plan.kind === "income" && !["income", "yield"].includes(receipt.kind)) ||
    (plan.accountId && plan.accountId !== receipt.accountId)) {
    fail("receipt_mismatch", "该凭证与计划的账户或类型不一致", 409);
  }
  if (state.plans.some((row) => row.id !== plan.id && row.actualReceiptIds.includes(receipt.id))) fail("receipt_claimed", "同一凭证已核对给另一个计划", 409);
  plan.actualReceiptIds.push(receipt.id);
  plan.version += 1;
  plan.updatedAt = nowISO;
  return plan;
}

export function updatePlan(state, actor, input, nowISO) {
  const plan = ownerPlan(state, actor, input.planId, nowISO);
  const action = input.action ?? "edit";
  const fields = { action, expected: input.version ?? input.expectedVersion, changes: input.changes, planId: plan.id };
  const reference = keyOnce(state, actor, "update-plan", input.key, fields, () => {
    versioned(plan, fields.expected);
    if (!["edit", "reschedule", "cancel", "reopen", "mute"].includes(action)) fail("invalid_action", "未识别的计划操作");
    if (action === "cancel" && plan.actualReceiptIds.length) fail("has_actual_payment", "已付款计划不能取消，请复盘或核对退款", 409);
    if (action === "cancel") plan.status = "cancelled";
    else if (action === "reopen") plan.status = "scheduled";
    else if (action === "mute") plan.muted = true;
    else {
      if (plan.status !== "scheduled") fail("plan_closed", "先重新打开已结束计划", 409);
      const next = normalizePlan(state, actor, { ...plan, ...input.changes }, nowISO);
      if (plan.actualReceiptIds.length && (next.accountId !== plan.accountId || next.kind !== plan.kind)) {
        fail("has_actual_payment", "已核对的计划不能更换账户或方向", 409);
      }
      Object.assign(plan, next);
    }
    plan.version += 1;
    plan.updatedAt = nowISO;
    return plan.id;
  });
  return planView(state, ownerPlan(state, actor, reference, nowISO), actor, nowISO);
}

export function reviewPlan(state, actor, input, nowISO, date) {
  const plan = ownerPlan(state, actor, input.planId, nowISO);
  const outcome = input.outcome;
  if (!["as-planned", "changed", "not-purchased", "rescheduled", "worthwhile", "cancelled"].includes(outcome)) {
    fail("invalid_outcome", "未识别的复盘结果");
  }
  const receiptIds = [...new Set(listOf(input.actualReceiptIds ?? []))].map(opaque);
  const note = optionalText(input.note, "复盘备注", 500);
  const expected = input.version ?? input.expectedVersion;
  const reference = keyOnce(state, actor, "review-plan", input.key, { planId: plan.id, outcome, receiptIds, note, expected, date: input.date }, () => {
    versioned(plan, expected);
    if (plan.status === "cancelled") fail("plan_closed", "该计划已经取消", 409);
    const noPurchase = ["not-purchased", "cancelled"].includes(outcome);
    if (noPurchase && (receiptIds.length || plan.actualReceiptIds.length)) {
      fail("has_actual_payment", "此计划已有实际付款，请用更正或退款流程", 409);
    }
    for (const receiptId of receiptIds) attachReceipt(state, actor, plan.id, receiptId, nowISO);
    if (outcome === "rescheduled") {
      plan.date = businessDate(input.date ?? input.dueOn);
      plan.status = "scheduled";
    }
    if (noPurchase) plan.status = outcome;
    plan.review = { id: id(), outcome, note, reviewedOn: date, at: nowISO, basis: plan.actualReceiptIds.length ? "receipt" : "self-report" };
    plan.version += 1;
    plan.updatedAt = nowISO;
    if (plan.decisionId) award(state, actor, plan.id, "reviewed", date);
    return plan.id;
  });
  return planView(state, ownerPlan(state, actor, reference, nowISO), actor, nowISO);
}

function planView(state, plan, actor, nowISO, purpose = "finance") {
  const own = plan.ownerId === actor;
  const actualReceiptIds = own ? plan.actualReceiptIds.filter((receiptId) => {
    const receipt = entity(state.transactions, receiptId);
    return receipt.legs.some((leg) => can(state, actor, entity(state.accounts, leg.accountId), "transactions", nowISO, purpose));
  }) : [];
  const paid = own && actualReceiptIds.length === plan.actualReceiptIds.length ? paidPlan(state, plan) : null;
  const review = own && (plan.review?.basis !== "receipt" || paid !== null) ? plan.review : null;
  return {
    id: plan.id, ownerId: own ? plan.ownerId : null, accountId: own ? plan.accountId : null,
    kind: plan.kind, certainty: plan.certainty, amountMinor: plan.amountMinor, date: plan.date,
    description: plan.description, mandatory: own && plan.mandatory, status: plan.status, version: plan.version,
    review, shared: !own, updatedAt: plan.updatedAt, actualReceiptIds,
    paidMinor: paid, remainingMinor: plan.amountMinor == null || paid === null ? null : Math.max(0, add(plan.amountMinor, -paid)),
    muted: !!plan.muted,
  };
}

export function listPlans(state, actor, input, nowISO) {
  if (input.accountId) accessAccount(state, actor, input.accountId, "view", nowISO, input.purpose);
  const from = input.from == null ? null : businessDate(input.from);
  const to = input.to == null ? null : businessDate(input.to);
  if (from && to && from > to) fail("invalid_date_range", "开始日期不能晚于结束日期");
  const plans = state.plans.filter((plan) => (!input.accountId || plan.accountId === input.accountId) &&
    (!from || plan.date >= from) && (!to || plan.date <= to) &&
    ((plan.ownerId === actor && (!plan.accountId || can(state, actor, entity(state.accounts, plan.accountId), "view", nowISO, input.purpose))) ||
    ((!input.purpose || input.purpose === "finance") && plan.sharedWith.some((row) => row.userId === actor && (!row.expiresAt || row.expiresAt > nowISO)))))
    .map((plan) => planView(state, plan, actor, nowISO, input.purpose)).sort((a, b) => a.date.localeCompare(b.date));
  return { plans, version: state.version, dataVersion: state.version, asOf: nowISO };
}

export function getPlan(state, actor, input, nowISO) {
  const item = listPlans(state, actor, {}, nowISO).plans.find((row) => row.id === opaque(input.planId));
  if (!item) fail("not_found", "没有可见的计划", 404);
  return item;
}

export function sharePlan(state, actor, input, nowISO) {
  const plan = ownerPlan(state, actor, input.planId, nowISO);
  const userId = opaque(input.userId);
  if (!state.members.some((item) => item.id === userId && !item.removedAt) || userId === actor) fail("invalid_member", "请选择当前家庭的另一位成员");
  if (input.revoke === true) plan.sharedWith = plan.sharedWith.filter((row) => row.userId !== userId);
  else {
    plan.sharedWith = plan.sharedWith.filter((row) => row.userId !== userId);
    const expiresAt = input.expiresAt == null ? null : instant(input.expiresAt);
    if (expiresAt && expiresAt <= nowISO) fail("invalid_expiry", "共享到期时间须在未来");
    plan.sharedWith.push({ userId, expiresAt });
  }
  plan.version += 1;
  plan.updatedAt = nowISO;
  return planView(state, plan, actor, nowISO);
}

function line(openingMinor, entries, dates, floorMinor, resets = new Map()) {
  let closing = openingMinor;
  let worst = openingMinor;
  let best = openingMinor;
  let minimumOn = dates[0];
  const days = dates.map((date) => {
    const calibrates = resets.has(date);
    const start = calibrates ? resets.get(date) : closing;
    const items = entries.filter((event) => event.date === date);
    const sumsIn = add(...items.filter(({ signedMinor }) => signedMinor >= 0).map(({ signedMinor }) => signedMinor));
    const sumsOut = add(...items.filter(({ signedMinor }) => signedMinor < 0).map(({ signedMinor }) => signedMinor));
    const allKnown = items.every(({ occurredAt }) => occurredAt);
    // Internal transfers cancel in an aggregate, and their legs must not be modeled as two intraday choices.
    const ordered = allKnown ? items.toSorted((a, b) => a.occurredAt.localeCompare(b.occurredAt)) : [];
    let exact = start;
    let exactMin = start;
    for (const item of ordered) {
      if (exact !== null) {
        exact = add(exact, item.signedMinor);
        exactMin = Math.min(exactMin, exact);
      }
    }
    closing = start === null ? null : add(start, sumsIn, sumsOut);
    const dayWorst = start === null ? null : allKnown ? exactMin : add(start, sumsOut);
    const dayBest = start === null ? null : allKnown ? exactMin : Math.min(start, closing);
    if (dayWorst !== null && (worst === null || dayWorst < worst)) {
      worst = dayWorst;
      minimumOn = date;
    }
    if (dayBest !== null) best = best === null ? dayBest : Math.min(best, dayBest);
    return {
      date, openingMinor: start, closingMinor: closing, minimumMinor: dayWorst, calibrationApplied: calibrates,
      bestOrderMinimumMinor: dayBest, orderUnknown: !allKnown && sumsIn > 0 && sumsOut < 0,
      shortfallMinor: dayWorst === null ? null : Math.max(0, -dayWorst),
      floorGapMinor: dayWorst === null ? null : Math.max(0, add(floorMinor, -dayWorst)), events: items,
    };
  });
  return { openingMinor, days, minimumMinor: worst, bestOrderMinimumMinor: best, minimumOn: worst === null ? null : minimumOn,
    shortfallMinor: worst === null ? null : Math.max(0, -worst), floorGapMinor: worst === null ? null : Math.max(0, add(floorMinor, -worst)) };
}

function hypothetical(item, kind, allowedIds) {
  if (typeof item !== "object" || !item) fail("invalid_scenario", "试算项目不合法");
  const accountId = item.accountId ?? (allowedIds.size === 1 ? [...allowedIds][0] : null);
  if (accountId && !allowedIds.has(accountId)) fail("not_found", "没有可见的账户", 404);
  const signedMinor = kind === "income" ? amount(item.amountMinor) : -amount(item.amountMinor, { nonzero: true });
  return { id: null, accountId, date: businessDate(item.date ?? item.dueOn), description: optionalText(item.description, "试算说明", 160) ?? "试算项目",
    signedMinor, occurredAt: null, source: "scenario", mandatory: item.mandatory === true };
}

export function forecast(state, actor, input, nowISO, date) {
  const start = businessDate(input.startDate ?? input.startOn ?? date);
  const count = input.days ?? 14;
  if (!Number.isInteger(count) || count < 1 || count > 90) fail("invalid_forecast_length", "试算为 1–90 天");
  const floorMinor = amount(input.floorMinor ?? 0);
  const dates = Array.from({length: count}, (_, index) => businessDate(advance(start, index)));
  const accounts = scopedAccounts(state, actor, input, nowISO, "view", input.purpose).filter((account) => account.kind === "cash");
  const allowedIds = new Set(accounts.map(({ id }) => id));
  const detailsAllowed = new Set(accounts.filter((account) => can(state, actor, account, "transactions", nowISO, input.purpose)).map(({id}) => id));
  const accountContexts = accounts.map((account) => {
    const resets = new Map();
    const covered = new Map();
    const uncertainOn = [];
    for (const on of dates) {
      const anchor = latestCalibration(account, on);
      covered.set(on, anchor);
      if (anchor?.asOf !== on) continue;
      const projection = balanceProjection(state, account, on);
      const anchorValue = anchor.balanceMinor === null || projection.pendingReceiptIds.length ?
        null : add(anchor.balanceMinor, -projection.frozenMinor, -projection.reserveMinor);
      if (projection.pendingReceiptIds.length) uncertainOn.push(on);
      resets.set(on, anchorValue);
    }
    const opening = resets.has(start) ? resets.get(start) : conditionAvailable(balanceProjection(state, account, start, true));
    return { accountId: account.id, opening, resets, covered, uncertainOn };
  });
  const notionById = new Map(accountContexts.map((context) => [context.accountId, context]));
  const included = (row, leg) => {
    const context = notionById.get(leg.accountId);
    return context && movementAtCalibration(row, context.covered.get(row.date), leg.accountId) === "subsequent";
  };
  const unknownIds = accountContexts.filter(({opening}) => opening === null).map(({accountId}) => accountId);
  const useTemporary = Object.hasOwn(input, "openingMinor");
  const knownOpeningMinor = accountContexts.some(({opening}) => opening !== null) ? add(...accountContexts.map(({opening}) => opening ?? 0)) : null;
  const openingMinor = useTemporary ? (input.openingMinor == null ? null : amount(input.openingMinor, { signed: true })) :
    unknownIds.length ? null : knownOpeningMinor;
  const scopedPlans = useTemporary && input.accountIds?.length === 0 ? [] : listPlans(state, actor, { purpose: input.purpose }, nowISO).plans;
  const options = scopedPlans.filter((plan) => !plan.shared && plan.status === "scheduled" &&
    plan.kind !== "reminder" && (!plan.accountId || allowedIds.has(plan.accountId)) &&
    (!input.knownObligationsOnly || plan.mandatory && plan.kind === "expense" && plan.certainty === "confirmed"));
  const baselinePlans = options.filter((plan) => plan.certainty !== "candidate" && plan.remainingMinor > 0)
    .map((plan) => ({
      id: plan.id, accountId: plan.accountId, date: plan.date, description: plan.description,
      signedMinor: plan.kind === "income" ? plan.remainingMinor : -plan.remainingMinor,
      source: plan.certainty === "estimate" ? "estimate" : "plan", occurredAt: null, mandatory: plan.mandatory,
    }));
  const visibleFacts = state.transactions.filter((row) => row.legs.some((leg) => detailsAllowed.has(leg.accountId)));
  const redactedMovements = new Map();
  for (const row of state.transactions.filter((item) => item.date >= start && item.date <= dates.at(-1))) {
    for (const leg of row.legs.filter((item) => !detailsAllowed.has(item.accountId) && included(row, item))) {
      const key = `${leg.accountId}:${row.date}`;
      const amountBefore = redactedMovements.get(key)?.signedMinor ?? 0;
      redactedMovements.set(key, { id: null, accountId: leg.accountId, date: row.date, description: "仅余额授权的核对变化",
        signedMinor: add(amountBefore, leg.signedMinor), occurredAt: null, source: "balance-change", mandatory: false });
    }
  }
  const actualEvents = visibleFacts.filter((row) => row.date >= start && row.date <= dates.at(-1))
    .flatMap((row) => {
      const legs = row.legs.filter((leg) => detailsAllowed.has(leg.accountId) && included(row, leg));
      if (!legs.length) return [];
      const aggregate = add(...legs.map(({ signedMinor }) => signedMinor));
      return [{ id: row.id, accountId: legs.length === 1 ? legs[0].accountId : null, date: row.date,
        description: row.legs.length > 1 ? "已入账账户调拨" : detailsAllowed.has(legs[0].accountId) ? row.description : "已核对变动", signedMinor: aggregate,
        occurredAt: row.occurredAt, source: "fact", mandatory: false }];
    });
  const actualPerAccount = visibleFacts.filter((row) => row.date >= start && row.date <= dates.at(-1))
    .flatMap((row) => row.legs.filter((leg) => detailsAllowed.has(leg.accountId) && included(row, leg)).map((leg) => ({
      id: row.id, accountId: leg.accountId, date: row.date, description: row.legs.length > 1 ? "已入账账户调拨" : detailsAllowed.has(leg.accountId) ? row.description : "已核对变动",
      signedMinor: leg.signedMinor, occurredAt: row.occurredAt, source: "fact", mandatory: false,
    })));
  const added = [...listOf(input.income ?? []).map((item) => hypothetical(item, "income", allowedIds)),
    ...listOf(input.expenses ?? []).map((item) => hypothetical(item, "expense", allowedIds))];
  const replace = new Map();
  for (const change of listOf(input.changes ?? [])) {
    if (change.action === "move" || change.action === "remove") {
      const original = baselinePlans.find((row) => row.id === change.planId);
      if (!original) fail("not_found", "没有可用于试算的计划", 404);
      replace.set(original.id, change.action === "remove" ? null : { ...original, date: businessDate(change.date ?? change.dueOn), source: "scenario" });
    } else {
      if (!["income", "expense"].includes(change.kind)) fail("invalid_scenario", "试算必须给出收入或支出方向");
      added.push(hypothetical(change, change.kind, allowedIds));
    }
  }
  const scenarioPlans = [...baselinePlans.flatMap((item) => replace.has(item.id) ? replace.get(item.id) ?? [] : item), ...added];
  const noStart = openingMinor === null;
  const permittedBalanceChanges = [...redactedMovements.values()];
  const accountLines = accountContexts.map(({accountId, opening, resets}) => ({ accountId,
    baseline: line(opening, [...actualPerAccount, ...permittedBalanceChanges, ...baselinePlans].filter((row) => row.accountId === accountId), dates, floorMinor, resets),
    scenario: line(opening, [...actualPerAccount, ...permittedBalanceChanges, ...scenarioPlans].filter((row) => row.accountId === accountId), dates, floorMinor, resets),
  }));
  function combined(kind, plans) {
    const unassignedPlans = plans.filter((row) => !row.accountId);
    const aggregateResets = new Map();
    if (!useTemporary) {
      let unassignedMinor = 0;
      for (const [index, date] of dates.entries()) {
        if (accountContexts.some((context) => context.resets.has(date))) {
          const amounts = accountLines.map((row) => row[kind].days[index].openingMinor);
          aggregateResets.set(date, amounts.includes(null) ? null : add(unassignedMinor, ...amounts));
        }
        unassignedMinor = add(unassignedMinor, ...unassignedPlans.filter((row) => row.date === date).map((row) => row.signedMinor));
      }
    }
    return line(openingMinor, [...actualEvents, ...permittedBalanceChanges, ...plans], dates, floorMinor, aggregateResets);
  }
  const unsettled = accountContexts.flatMap(({accountId, uncertainOn}) => uncertainOn.map((on) => ({accountId,on})));
  return { asOf: nowISO, version: state.version, dataVersion: state.version, startDate: start, days: count,
    baseline: combined("baseline", baselinePlans), scenario: combined("scenario", scenarioPlans), accountLines,
    coverage: {
      complete: !noStart && !unknownIds.length && !unsettled.length && options.every((plan) => plan.remainingMinor !== null),
      source: useTemporary ? "self-reported scenario" : "ledger", unknownAccountIds: unknownIds, knownOpeningMinor, unsettled,
      missing: [...noStart ? ["opening balance"] : [], ...unsettled.length ? ["same-day receipt order"] : [],
        ...options.some((plan) => plan.remainingMinor == null) ? ["amount on scheduled item"] : []],
      candidates: options.filter((plan) => plan.certainty === "candidate"),
      overdue: baselinePlans.filter((plan) => plan.date < start),
    },
  };
}
