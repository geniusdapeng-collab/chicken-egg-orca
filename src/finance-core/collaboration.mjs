import { add, businessDate, entity, fail, id, instant, keyOnce, listOf, opaque, optionalText, text, versioned } from "./common.mjs";
import { accessAccount, can, receiptFor } from "./ledger.mjs";

function activeInHousehold(state, actor) {
  return state.members.some((row) => row.id === actor && !row.removedAt);
}

function redactShare(state, share, now) {
  const current = share.status === "accepted" && (!share.expiresAt || share.expiresAt > now) &&
    activeInHousehold(state, share.ownerId) && activeInHousehold(state, share.recipientId);
  const goal = entity(state.goals, share.goalId);
  const activeById = (rows, ids) => (current ? rows.filter((row) => row.goalId === goal.id && ids.includes(row.id) &&
    entity(state.accounts, row.accountId).ownerId === share.ownerId) : []);
  const allocations = activeById(state.allocations, share.allocationIds);
  const hatches = activeById(state.hatches, share.hatchIds);
  const principalMinor = current ? add(...allocations.map((row) => row.remainingMinor)) : null;
  const reinvestedMinor = current ? add(...hatches.map((row) => row.remainingMinor)) : null;
  return { id: share.id, label: share.label, status: share.status, version: share.version,
    expiresAt: share.expiresAt, active: current, currency: goal.currency,
    principalMinor, reinvestedMinor, currentMinor: current ? add(principalMinor, reinvestedMinor) : null };
}

export function offerGoal(state, actor, input, now) {
  if (!activeInHousehold(state, actor)) fail("forbidden", "已退出家庭的成员不能发起家庭共享", 403);
  const recipientId = opaque(input.userId ?? input.recipientId);
  if (actor === recipientId || !activeInHousehold(state, recipientId)) fail("not_found", "没有可用的接收成员", 404);
  const goal = entity(state.goals, opaque(input.goalId));
  if (goal.ownerId !== actor) fail("not_found", "没有可共享的目标", 404);
  const allocationIds = [...new Set(listOf(input.allocationIds ?? []))].map(opaque);
  const hatchIds = [...new Set(listOf(input.hatchIds ?? []))].map(opaque);
  if (!allocationIds.length && !hatchIds.length) fail("missing_share_scope", "请勾选实际共享的份额");
  function checkOwnership(rows, ids) {
    for (const selected of ids) {
      const row = entity(rows, selected);
      if (row.goalId !== goal.id || entity(state.accounts, row.accountId).ownerId !== actor) {
        fail("forbidden", "只能共享自己所有的目标金额份额", 403);
      }
    }
  }
  checkOwnership(state.allocations, allocationIds);
  checkOwnership(state.hatches, hatchIds);
  const expiresAt = input.expiresAt == null ? null : instant(input.expiresAt);
  if (expiresAt && expiresAt <= now) fail("invalid_expiry", "到期时间须在未来");
  const fields = { goalId: goal.id, recipientId, allocationIds, hatchIds, label: text(input.label ?? goal.name, "共享名称", 100), expiresAt };
  state.goalShares ??= [];
  const reference = keyOnce(state, actor, "offer-goal", input.key, fields, () => {
    const row = { ...fields, id: id(), ownerId: actor, status: "offered", version: 1, createdAt: now };
    state.goalShares.push(row);
    return row.id;
  });
  return redactShare(state, entity(state.goalShares, reference), now);
}

export function changeGoalShare(state, actor, input, now, action) {
  const share = entity(state.goalShares ?? [], opaque(input.shareId));
  if (!activeInHousehold(state, actor) || ![share.ownerId, share.recipientId].includes(actor)) fail("not_found", "没有可用的共享目标", 404);
  const fields = { id: share.id, version: input.version };
  const reference = keyOnce(state, actor, `share-goal-${action}`, input.key, fields, () => {
    versioned(share, input.version);
    if (action === "accept") {
      if (share.recipientId !== actor || !activeInHousehold(state, share.ownerId) || (share.expiresAt !== null && share.expiresAt <= now)) {
        fail("not_found", "没有可用的共享目标", 404);
      }
      if (share.status === "revoked") fail("share_revoked", "该份额已撤回", 409);
      if (share.status === "offered") {
        share.status = "accepted";
        share.acceptedAt = now;
        share.version += 1;
      }
    } else if (share.status !== "revoked") {
      share.status = "revoked";
      share.revokedAt = now;
      share.version += 1;
    }
    return share.id;
  });
  return redactShare(state, entity(state.goalShares, reference), now);
}

export function listGoalShares(state, actor, now) {
  return { asOf: now, shares: (state.goalShares ?? []).filter((row) => [row.ownerId,row.recipientId].includes(actor) && activeInHousehold(state, actor))
    .map((row) => ({ ...redactShare(state,row,now), direction: row.ownerId === actor ? "outgoing" : "incoming" })) };
}

function packageAccess(state, actor, packageId, now) {
  const packet = entity(state.educationPackages ?? [], opaque(packageId));
  if (packet.ownerId !== actor) fail("not_found", "没有可见的课包", 404);
  accessAccount(state, actor, packet.accountId, "transactions", now);
  return packet;
}

export function createEducationPackage(state, actor, input, now) {
  const receipt = receiptFor(state, actor, input.receiptId, now);
  if (receipt.kind !== "expense") fail("invalid_original_receipt", "课包须绑定已经核过的实际支出");
  const totalLessons = input.totalLessons;
  if (!Number.isInteger(totalLessons) || totalLessons < 1 || totalLessons > 200) fail("invalid_lesson_count", "课包份数须为 1–200");
  const fields = { label: text(input.label, "课包名称", 100), receiptId: receipt.id, accountId: receipt.accountId,
    totalLessons, expiresOn: input.expiresOn == null ? null : businessDate(input.expiresOn) };
  if (fields.expiresOn && fields.expiresOn < receipt.date) fail("invalid_due_date", "到期日不能早于付款日");
  state.educationPackages ??= [];
  const reference = keyOnce(state, actor, "education-package", input.key, fields, () => {
    if (state.educationPackages.some((row) => row.receiptId === receipt.id)) fail("receipt_claimed", "此凭证已绑定课包", 409);
    const row = { id: id(), ...fields, ownerId: actor, createdAt: now, version: 1, attendance: [] };
    state.educationPackages.push(row);
    return row.id;
  });
  return packageAccess(state, actor, reference, now);
}

export function recordAttendance(state, actor, input, now, today) {
  const packet = packageAccess(state, actor, input.packageId, now);
  const status = input.status;
  if (!["attended", "absent", "cancelled"].includes(status)) fail("invalid_attendance", "须填写到课、未到或已取消");
  const date = businessDate(input.date);
  if (date > today && status !== "cancelled") fail("future_attendance", "到课结果须在课程当天或之后才能核对");
  if (date < entity(state.transactions, packet.receiptId).date || (packet.expiresOn && date > packet.expiresOn)) {
    fail("lesson_outside_package", "到课日期须在课包有效期内");
  }
  const fields = { packageId: packet.id, lessonId: opaque(input.lessonId), status, date, note: optionalText(input.note, "到课备注", 100), version: input.version };
  const reference = keyOnce(state, actor, "education-attendance", input.key, fields, () => {
    versioned(packet, input.version);
    const previous = packet.attendance.find((row) => row.lessonId === fields.lessonId);
    const occupied = packet.attendance.filter((row) => row.status === "attended" && row.lessonId !== fields.lessonId).length;
    if (status === "attended" && occupied >= packet.totalLessons) fail("lesson_balance_exceeded", "已用课次达到课包额度", 409);
    const row = { ...fields, id: previous?.id ?? id(), updatedAt: now };
    if (previous) Object.assign(previous, row);
    else packet.attendance.push(row);
    packet.version += 1;
    return row.id;
  });
  return { attendance: entity(packet.attendance, reference), package: packet };
}

export function semesterReport(state, actor, input, now) {
  const from = businessDate(input.from);
  const to = businessDate(input.to);
  if (from > to) fail("invalid_date_range", "开始日期不能晚于结束日期");
  const packages = (state.educationPackages ?? []).filter((packet) => packet.ownerId === actor &&
    can(state, actor, entity(state.accounts, packet.accountId), "transactions", now, input.purpose))
    .map((packet) => {
      const receipt = entity(state.transactions, packet.receiptId);
      const paidMinor = receipt.date >= from && receipt.date <= to ? receipt.amountMinor : 0;
      const refundedMinor = add(...state.transactions.filter((row) => row.originalReceiptId === receipt.id && row.date >= from && row.date <= to).map(({ amountMinor }) => amountMinor));
      const attendance = packet.attendance.filter((row) => row.date >= from && row.date <= to);
      return { id: packet.id, label: packet.label, totalLessons: packet.totalLessons, expiresOn: packet.expiresOn, version: packet.version,
        receiptId: receipt.id, attendance, attended: attendance.filter((row) => row.status === "attended").length,
        paidMinor, refundedMinor, netPaidMinor: add(paidMinor, -refundedMinor) };
    }).filter((row) => row.paidMinor || row.refundedMinor || row.attendance.length ||
      !row.expiresOn || row.expiresOn >= from);
  return { from, to, asOf: now, version: state.version, packages,
    paidMinor: add(...packages.map((row) => row.paidMinor)),
    refundedMinor: add(...packages.map((row) => row.refundedMinor)), attended: packages.reduce((total,row) => total+row.attended,0) };
}
