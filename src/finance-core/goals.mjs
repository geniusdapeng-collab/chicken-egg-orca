import { add, amount, businessDate, entity, fail, id, keyOnce, opaque, text, useCurrency, versioned } from "./common.mjs";
import { accessAccount, availableBalance, can, receiptFor } from "./ledger.mjs";

function ownGoal(state, actor, goalId) {
  const goal = entity(state.goals, opaque(goalId));
  if (goal.ownerId !== actor) fail("not_found", "没有可见的目标", 404);
  return goal;
}

function visibleAccount(state, actor, accountId, nowISO, purpose) {
  return can(state, actor, entity(state.accounts, accountId), "view", nowISO, purpose);
}

function reservedOn(state, accountId) {
  return add(
    ...state.allocations.filter((row) => row.accountId === accountId).map(({ remainingMinor }) => remainingMinor),
    ...state.hatches.filter((row) => row.accountId === accountId).map(({ remainingMinor }) => remainingMinor),
    ...state.eggs.filter((row) => row.accountId === accountId).map(({ freeMinor }) => freeMinor),
  );
}

export function goalView(state, actor, goal, nowISO, date, purpose = "finance") {
  const allocations = state.allocations.filter((row) => row.goalId === goal.id && visibleAccount(state, actor, row.accountId, nowISO, purpose));
  const hatches = state.hatches.filter((row) => row.goalId === goal.id && visibleAccount(state, actor, row.accountId, nowISO, purpose)
    && visibleAccount(state, actor, entity(state.eggs, row.eggId).accountId, nowISO, purpose));
  const accounts = [...new Set([...allocations, ...hatches].map(({accountId}) => accountId))].map((accountId) => {
    const account = entity(state.accounts, accountId);
    const balance = availableBalance(state, account, date);
    return { accountId, coverageGapMinor: balance === null ? null : Math.max(0, add(reservedOn(state, accountId), -balance)) };
  });
  const withdrawn = state.movements.filter((row) => row.goalId === goal.id && row.direction === "out" && visibleAccount(state, actor, row.accountId, nowISO, purpose));
  const originalPrincipalMinor = add(...allocations.map(({ remainingMinor }) => remainingMinor));
  const reinvestedMinor = add(...hatches.map(({ remainingMinor }) => remainingMinor));
  return {
    id: goal.id, name: goal.name, currency: goal.currency, targetMinor: goal.targetMinor, deadline: goal.deadline,
    originalPrincipalMinor, principalMinor: originalPrincipalMinor, reinvestedMinor,
    currentMinor: add(originalPrincipalMinor, reinvestedMinor),
    withdrawnMinor: add(...withdrawn.map(({ amountMinor }) => amountMinor)),
    allocations, hatches, accounts, version: goal.version, updatedAt: goal.updatedAt,
  };
}

export function createGoal(state, actor, input, nowISO, date) {
  const fields = { name: text(input.name, "愿望名称"), currency: useCurrency(input.currency),
    targetMinor: input.targetMinor == null ? null : amount(input.targetMinor, { nonzero: true }),
    deadline: input.deadline == null ? null : businessDate(input.deadline) };
  const reference = keyOnce(state, actor, "goal", input.key, fields, () => {
    const goal = { id: id(), ownerId: actor, ...fields, updatedAt: nowISO, version: 1 };
    state.goals.push(goal);
    return goal.id;
  }, false);
  return goalView(state, actor, ownGoal(state, actor, reference), nowISO, date);
}

export function getGoal(state, actor, input, nowISO, date) {
  return goalView(state, actor, ownGoal(state, actor, input.goalId), nowISO, date, input.purpose);
}

export function listGoals(state, actor, input, nowISO, date) {
  return { asOf: nowISO, version: state.version, dataVersion: state.version, goals: state.goals
    .filter((row) => row.ownerId === actor)
    .map((row) => goalView(state, actor, row, nowISO, date, input.purpose)) };
}

function investmentLink(state, sourceId, accountId, actor, nowISO) {
  const transaction = receiptFor(state, actor, sourceId, nowISO);
  const leg = transaction.legs.find((row) => row.accountId === accountId && row.signedMinor > 0);
  const eligible = ["transfer", "reinvest", "income", "external-in"].includes(transaction.kind);
  if (!eligible || !leg) fail("funding_source_mismatch", "来源凭证无法证明目标账户有这笔入金");
  return leg;
}

export function allocateGoal(state, actor, input, nowISO, date) {
  const goal = ownGoal(state, actor, input.goalId);
  const direction = input.direction ?? "in";
  if (!["in", "out"].includes(direction)) fail("invalid_direction", "请指定留存或取回");
  const account = accessAccount(state, actor, input.accountId, "allocate", nowISO);
  if (account.kind === "credit" || account.analysisOnly) fail("invalid_account_kind", "信用额度不可分配为本金");
  const amountMinor = amount(input.amountMinor, { nonzero: true });
  const sourceRef = input.sourceRef == null ? null : opaque(input.sourceRef);
  const allocationId = input.allocationId ?? input.batchId ?? null;
  const expected = input.version ?? input.expectedVersion;
  const fields = { goalId: goal.id, direction, accountId: account.id, amountMinor, sourceRef, allocationId, expected };
  const reference = keyOnce(state, actor, "goal-allocation", input.key, fields, () => {
    versioned(goal, expected);
    let allocation;
    if (direction === "out") {
      allocation = state.allocations.find((row) => row.id === allocationId) ?? state.hatches.find((row) => row.id === allocationId);
      if (!allocation || allocation.goalId !== goal.id || allocation.accountId !== account.id) fail("not_found", "没有可取回的留存批次", 404);
      if (allocation.remainingMinor < amountMinor) fail("allocation_exceeded", "取回金额超过批次余量", 409);
      allocation.remainingMinor -= amountMinor;
      if (allocation.eggId) {
        const egg = entity(state.eggs, allocation.eggId);
        egg.withdrawnMinor = add(egg.withdrawnMinor, amountMinor);
        egg.version += 1;
      }
    } else {
      if (sourceRef) {
        const leg = investmentLink(state, sourceRef, account.id, actor, nowISO);
        const used = add(...state.allocations.filter((row) => row.sourceRef === sourceRef && row.accountId === account.id).map((row) => row.remainingMinor),
          ...state.hatches.filter((row) => row.reinvestmentReceiptId === sourceRef && row.accountId === account.id).map((row) => row.remainingMinor));
        const reversed = add(...state.transactions.filter((row) => row.originalReceiptId === sourceRef).map((row) => row.amountMinor));
        if (amountMinor > add(leg.signedMinor, -used, -reversed)) fail("allocation_exceeded", "同一来源凭证的未分配金额不足", 409);
      } else if (input.confirmed !== true) fail("missing_funding_confirmation", "同账户留存须本人确认");
      const balance = availableBalance(state, account, date);
      if (balance === null) fail("missing_balance", "缺少核对过的账户余额");
      if (add(balance, -reservedOn(state, account.id)) < amountMinor) {
        fail("allocation_exceeded", "账户余额不能覆盖已有和本次留存", 409);
      }
      allocation = { id: id(), goalId: goal.id, actor, accountId: account.id, amountMinor, remainingMinor: amountMinor, sourceRef, date, at: nowISO };
      state.allocations.push(allocation);
    }
    const movement = { id: id(), ...fields, allocationId: allocation.id, date, at: nowISO };
    state.movements.push(movement);
    goal.version += 1;
    goal.updatedAt = nowISO;
    return movement.id;
  });
  return { movement: entity(state.movements, reference), goal: goalView(state, actor, goal, nowISO, date) };
}

export function moveAllocation(state, actor, input, nowISO, date) {
  const goal = ownGoal(state, actor, input.goalId);
  const original = entity(state.allocations, opaque(input.allocationId));
  if (original.goalId !== goal.id) fail("not_found", "没有可见的留存批次", 404);
  const source = accessAccount(state, actor, original.accountId, "allocate", nowISO);
  const target = accessAccount(state, actor, input.accountId, "allocate", nowISO);
  const tx = receiptFor(state, actor, input.sourceRef, nowISO);
  const amountMinor = amount(input.amountMinor, { nonzero: true });
  const fields = { goalId: goal.id, accountId: target.id, originalId: original.id, receiptId: tx.id, amountMinor };
  const reference = keyOnce(state, actor, "funding-move", input.key, fields, () => {
    versioned(goal, input.version ?? input.expectedVersion);
    if (tx.kind !== "transfer" || tx.accountId !== source.id || tx.targetAccountId !== target.id || tx.amountMinor < amountMinor) {
      fail("funding_source_mismatch", "移位须关联同一实际转账的两端");
    }
    const used = add(...state.allocations.filter((row) => row.sourceRef === tx.id && row.accountId === target.id).map((row) => row.remainingMinor));
    const reversed = add(...state.transactions.filter((row) => row.originalReceiptId === tx.id).map((row) => row.amountMinor));
    if (original.remainingMinor < amountMinor || add(tx.amountMinor, -used, -reversed) < amountMinor) fail("allocation_exceeded", "来源或转账余量不足", 409);
    const balance = availableBalance(state, target, date);
    if (balance === null || add(balance, -reservedOn(state, target.id)) < amountMinor) {
      fail("allocation_exceeded", "转入账户的可分配余额不足", 409);
    }
    original.remainingMinor -= amountMinor;
    const moved = { id: id(), goalId: goal.id, parentAllocationId: original.id, actor, accountId: target.id, amountMinor, remainingMinor: amountMinor, sourceRef: tx.id, date, at: nowISO };
    state.allocations.push(moved);
    state.movements.push({ id: id(), allocationId: moved.id, goalId: goal.id, accountId: target.id, direction: "move", amountMinor, date, at: nowISO });
    goal.version += 1;
    goal.updatedAt = nowISO;
    return moved.id;
  });
  return { allocation: entity(state.allocations, reference), goal: goalView(state, actor, goal, nowISO, date) };
}

export function createEgg(state, receipt) {
  if (receipt.kind !== "yield") return null;
  if (!receipt.sourceKey || (!receipt.reference && !receipt.artifactId)) {
    fail("missing_yield_receipt", "净收益须持有真实来源编号及已核对的凭证说明");
  }
  const prior = state.eggs.find((row) => row.receiptId === receipt.id);
  if (prior) return prior;
  const row = { id: id(), receiptId: receipt.id, accountId: receipt.accountId, date: receipt.date, netMinor: receipt.amountMinor,
    freeMinor: receipt.amountMinor, withdrawnMinor: 0, correctedMinor: 0, reconciliationMinor: 0, version: 1 };
  state.eggs.push(row);
  return row;
}

function eggView(state, actor, egg, nowISO, purpose) {
  accessAccount(state, actor, egg.accountId, "view", nowISO, purpose);
  const hatches = state.hatches.filter((row) => row.eggId === egg.id && entity(state.goals, row.goalId).ownerId === actor && visibleAccount(state, actor, row.accountId, nowISO, purpose));
  const pending = hatches.filter((row) => row.pendingReclassificationMinor);
  const canSeeDetails = can(state, actor, entity(state.accounts, egg.accountId), "transactions", nowISO, purpose);
  return { ...egg, receiptId: canSeeDetails ? egg.receiptId : null, availableMinor: egg.freeMinor, reinvestedMinor: add(...hatches.map(({ remainingMinor }) => remainingMinor)),
    pendingReclassificationMinor: add(...pending.map(({ pendingReclassificationMinor }) => pendingReclassificationMinor)),
    collected: state.eggViews.some((row) => row.eggId === egg.id && row.actor === actor), hatches };
}

export function listEggs(state, actor, input, nowISO) {
  if (input.accountId) accessAccount(state, actor, input.accountId, "view", nowISO, input.purpose);
  if (input.goalId) ownGoal(state, actor, input.goalId);
  const from = input.from == null ? null : businessDate(input.from);
  const to = input.to == null ? null : businessDate(input.to);
  if (from && to && from > to) fail("invalid_date_range", "开始日期不能晚于结束日期");
  const scoped = state.eggs.filter((row) => (!input.accountId || input.accountId === row.accountId) &&
    (!from || row.date >= from) && (!to || row.date <= to) &&
    visibleAccount(state, actor, row.accountId, nowISO, input.purpose) &&
    (!input.goalId || state.hatches.some((hatch) => hatch.eggId === row.id && hatch.goalId === input.goalId)));
  return { asOf: nowISO, version: state.version, dataVersion: state.version,
    eggs: scoped.map((row) => eggView(state, actor, row, nowISO, input.purpose)),
    addedDays: new Set(scoped.filter((row) => row.netMinor > row.correctedMinor).map(({ date }) => date)).size,
  };
}

export function collectEgg(state, actor, input, nowISO) {
  const egg = entity(state.eggs, opaque(input.eggId));
  accessAccount(state, actor, egg.accountId, "view", nowISO);
  if (!state.eggViews.some((row) => row.eggId === egg.id && row.actor === actor)) state.eggViews.push({ eggId: egg.id, actor, at: nowISO });
  return eggView(state, actor, egg, nowISO);
}

export function hatchEgg(state, actor, input, nowISO, date) {
  const egg = entity(state.eggs, opaque(input.eggId));
  const goal = ownGoal(state, actor, input.goalId);
  accessAccount(state, actor, egg.accountId, "allocate", nowISO);
  const proof = receiptFor(state, actor, input.reinvestmentReceiptId, nowISO);
  const auto = proof.id === egg.receiptId && proof.automaticallyReinvested;
  if (!auto && (proof.kind !== "reinvest" || proof.accountId !== egg.accountId || proof.date < egg.date)) {
    fail("invalid_reinvestment", "孵化需要已确认的实际再投入凭证");
  }
  const account = accessAccount(state, actor, auto ? egg.accountId : proof.targetAccountId, "allocate", nowISO);
  const amountMinor = amount(input.amountMinor, { nonzero: true });
  const expected = input.version ?? input.expectedVersion;
  const fields = { eggId: egg.id, goalId: goal.id, amountMinor, reinvestmentReceiptId: proof.id, expected };
  const reference = keyOnce(state, actor, "hatch", input.key, fields, () => {
    versioned(egg, expected);
    const already = add(...state.hatches.filter((row) => row.reinvestmentReceiptId === proof.id).map(({ amountMinor }) => amountMinor),
      ...state.allocations.filter((row) => row.sourceRef === proof.id).map(({ remainingMinor }) => remainingMinor));
    const revoked = add(...state.transactions.filter((row) => row.originalReceiptId === proof.id).map(({ amountMinor }) => amountMinor));
    if (amountMinor > egg.freeMinor || amountMinor > add(proof.amountMinor, -already, -revoked)) fail("allocation_exceeded", "收益或再投入凭证余量不足", 409);
    const row = { id: id(), ...fields, actor, accountId: account.id, remainingMinor: amountMinor, pendingReclassificationMinor: 0,
      automatic: Boolean(auto), date: proof.date, at: nowISO };
    state.hatches.push(row);
    egg.freeMinor -= amountMinor;
    egg.version += 1;
    goal.version += 1;
    goal.updatedAt = nowISO;
    return row.id;
  });
  return { hatch: entity(state.hatches, reference), egg: eggView(state, actor, egg, nowISO), goal: goalView(state, actor, goal, nowISO, date) };
}

export function applyCorrection(state, transaction, nowISO) {
  if (!transaction.originalReceiptId) return;
  const egg = state.eggs.find((row) => row.receiptId === transaction.originalReceiptId);
  let remaining = transaction.amountMinor;
  if (egg) {
    const free = Math.min(remaining, egg.freeMinor);
    egg.freeMinor -= free;
    remaining -= free;
    egg.correctedMinor = add(egg.correctedMinor, transaction.amountMinor);
    for (const hatch of state.hatches.filter((row) => row.eggId === egg.id).reverse()) {
      const impact = Math.min(remaining, hatch.remainingMinor);
      if (!impact) continue;
      hatch.remainingMinor -= impact;
      if (!hatch.automatic) hatch.pendingReclassificationMinor = add(hatch.pendingReclassificationMinor, impact);
      remaining -= impact;
      const goal = entity(state.goals, hatch.goalId);
      goal.version += 1;
      goal.updatedAt = nowISO;
    }
    egg.reconciliationMinor = add(egg.reconciliationMinor, remaining);
    egg.version += 1;
  } else {
    // If the independent movement was reversed, restore the already-received undivided net egg.
    for (const hatch of state.hatches.filter((row) => row.reinvestmentReceiptId === transaction.originalReceiptId).reverse()) {
      const impact = Math.min(remaining, hatch.remainingMinor);
      if (!impact) continue;
      hatch.remainingMinor -= impact;
      remaining -= impact;
      const parent = entity(state.eggs, hatch.eggId);
      parent.freeMinor = add(parent.freeMinor, impact);
      parent.version += 1;
      const goal = entity(state.goals, hatch.goalId);
      goal.version += 1;
      goal.updatedAt = nowISO;
    }
    for (const allocation of state.allocations.filter((row) => row.sourceRef === transaction.originalReceiptId).reverse()) {
      const impact = Math.min(remaining, allocation.remainingMinor);
      if (!impact) continue;
      allocation.remainingMinor -= impact;
      remaining -= impact;
      const goal = entity(state.goals, allocation.goalId);
      goal.version += 1;
      goal.updatedAt = nowISO;
    }
  }
}
