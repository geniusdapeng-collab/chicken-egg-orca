import { randomBytes } from "node:crypto";
import { FinanceError, add, advance, amount, businessDate, digest, entity, fail, id, instant, keyOnce, listOf, opaque, optionalText, text, today, useCurrency, versioned } from "./common.mjs";
import { FinanceStore } from "./store.mjs";
import * as ledger from "./ledger.mjs";
import * as planning from "./plans.mjs";
import * as goals from "./goals.mjs";
import * as collaboration from "./collaboration.mjs";
import { byMonday, evaluateProgress, weeklyScore } from "./progress.mjs";
import { currencyCode, moneyWeighted, normalizeRate, reportCurrencyValues, timeWeighted } from "./portfolio.mjs";
import { spendingInsights, spendingInsightTransactions } from "./spending-insights.mjs";
export { FinanceError };

const ALL_PERMISSIONS = ["view", "transactions", "draft", "confirm", "plan", "allocate"];
const PURPOSES = new Set(["finance", "report", "notification", "export", "simulation"]);
const draftView = (draft) => ({ ...draft, confirmDigest: ledger.draftDigest(draft) });

function membershipView(member) {
  return { id: member.id, name: member.name, role: member.role, removedAt: member.removedAt ?? null };
}
function newMember(userId, name, role) {
  return { id: userId, name: text(name ?? userId, "姓名", 100), role, removedAt: null };
}
function recipientFor(state, recipient) {
  const target = state.members.find((item) => item.id === opaque(recipient) && !item.removedAt);
  if (!target) fail("not_found", "找不到当前家庭成员", 404);
  return target;
}
function administrator(member) {
  if (member.role !== "owner" || member.removedAt) fail("forbidden", "只有家庭管理员能管理成员", 403);
}
function normalizedPermissions(input) {
  const requested = listOf(input ?? ["read"], 20).flatMap((entry) => {
    if (entry === "read") return ["view", "transactions"];
    if (entry === "write") return ["view", "transactions", "draft", "confirm", "plan"];
    if (!ALL_PERMISSIONS.includes(entry)) fail("invalid_permission", "未识别的账户权限");
    return entry;
  });
  return [...new Set(["view", ...requested])];
}

export class FinanceService {
  #store;
  #clock;

  constructor({ filename = ":memory:", clock = () => new Date() } = {}) {
    this.#store = new FinanceStore(filename);
    this.#clock = clock;
  }

  close() { this.#store.close(); }

  #current(actor, write, operation, financial = false) {
    actor = opaque(actor);
    const now = this.#clock();
    return this.#store.transaction(write, () => {
      const householdId = this.#store.householdFor(actor);
      if (!householdId) fail("no_household", "请先创建或加入家庭账本", 404);
      const state = this.#store.household(householdId);
      const member = entity(state.members, actor);
      const before = write ? JSON.stringify(state) : null;
      const result = operation(state, now.toISOString(), today(now), member);
      if (write && JSON.stringify(state) !== before) {
        state.version += 1;
        if (financial) state.financialVersion += 1;
        this.#store.save(state);
      }
      return result;
    });
  }

  hasHousehold(actor) {
    return !!this.#store.householdFor(opaque(actor));
  }

  bootstrap({ userId, name, householdName }) {
    userId = opaque(userId);
    const date = this.#clock().toISOString();
    return this.#store.transaction(true, () => {
      const existing = this.#store.householdFor(userId);
      if (existing) {
        const state = this.#store.household(existing);
        const member = entity(state.members, userId);
        const household = member.removedAt ? { id: state.household.id, name: "我的个人账本", timezone: state.household.timezone } : state.household;
        return { household, member: membershipView(member) };
      }
      const household = { id: id(), name: text(householdName ?? "我的家庭账本", "家庭名称"), ownerId: userId, timezone: "Asia/Shanghai", createdAt: date };
      const member = newMember(userId, name, "owner");
      const state = { version: 1, financialVersion: 1, household, members: [member], grants: [], accounts: [], drafts: [], transactions: [], evidence: [], goals: [],
        allocations: [], hatches: [], eggs: [], eggViews: [], movements: [], plans: [], previews: [], rewards: [], requests: [], invitations: [], valuations: [],
        confirmations: [], consent: [], portfolioFlows: [], fxRates: [], goalShares: [], educationPackages: [] };
      this.#store.insert(state);
      this.#store.addMember(userId, household.id);
      return { household, member: membershipView(member) };
    });
  }

  addMember(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      administrator(member);
      const userId = opaque(input.userId);
      if (this.#store.householdFor(userId)) fail("already_member", "该成员已有家庭账本", 409);
      const target = newMember(userId, input.name, "member");
      state.members.push(target);
      this.#store.addMember(userId, state.household.id);
      return membershipView(target);
    }, true);
  }

  listMembers(actor) {
    return this.#current(actor, false, (state, now, date, member) => ({
      household: member.removedAt ? { id: state.household.id, name: "我的个人账本", timezone: state.household.timezone } : state.household,
      member: membershipView(member), members: state.members
        .filter((row) => member.removedAt ? row.id === actor : !row.removedAt)
        .map(membershipView),
    }));
  }

  createInvitation(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      administrator(member);
      const expiresAt = input.expiresAt ? instant(input.expiresAt) : new Date(Date.parse(now) + 7 * 24 * 3600 * 1000).toISOString();
      if (expiresAt <= now || Date.parse(expiresAt) - Date.parse(now) > 30 * 24 * 3600 * 1000) fail("invalid_expiry", "邀请期限须在未来 30 天内");
      const intendedUserId = input.userId == null ? null : opaque(input.userId);
      if (intendedUserId && this.#store.householdFor(intendedUserId)) fail("already_member", "该成员已有家庭账本", 409);
      const token = randomBytes(32).toString("base64url");
      const hash = digest(token);
      const invitation = { id: id(), hash, expiresAt, intendedUserId, status: "open", inviterId: actor, createdAt: now };
      state.invitations.push(invitation);
      this.#store.addInvitation(hash, state.household.id);
      return { id: invitation.id, token, expiresAt, status: invitation.status, householdName: state.household.name };
    });
  }

  getInvitation(actor, input) {
    actor = opaque(actor);
    const token = opaque(input.token);
    const now = this.#clock().toISOString();
    return this.#store.transaction(false, () => {
      const hash = digest(token);
      const householdId = this.#store.householdForInvitation(hash);
      if (!householdId) fail("not_found", "没有可用的邀请", 404);
      const state = this.#store.household(householdId);
      const invitation = state.invitations.find((row) => row.hash === hash);
      if (invitation.status !== "open" || invitation.expiresAt <= now ||
        (invitation.intendedUserId && invitation.intendedUserId !== actor)) fail("not_found", "没有可用的邀请", 404);
      return { id: invitation.id, expiresAt: invitation.expiresAt, householdName: state.household.name,
        inviterName: entity(state.members, invitation.inviterId).name, sharedAccounts: [] };
    });
  }

  acceptInvitation(actor, input) {
    actor = opaque(actor);
    const token = opaque(input.token);
    const now = this.#clock().toISOString();
    return this.#store.transaction(true, () => {
      const hash = digest(token);
      const householdId = this.#store.householdForInvitation(hash);
      if (!householdId) fail("not_found", "没有可用的邀请", 404);
      const state = this.#store.household(householdId);
      const invitation = state.invitations.find((row) => row.hash === hash);
      if (invitation.status === "accepted" && invitation.acceptedBy === actor && this.#store.householdFor(actor) === householdId) {
        const saved = entity(state.members, actor);
        if (!saved.removedAt) return { household: state.household, member: membershipView(saved) };
      }
      if (invitation.status !== "open" || invitation.expiresAt <= now ||
        (invitation.intendedUserId && invitation.intendedUserId !== actor)) fail("not_found", "没有可用的邀请", 404);
      if (this.#store.householdFor(actor)) fail("already_member", "该成员已有家庭账本", 409);
      const target = newMember(actor, input.name, "member");
      state.members.push(target);
      invitation.status = "accepted";
      invitation.acceptedBy = actor;
      invitation.acceptedAt = now;
      state.version += 1;
      state.financialVersion += 1;
      this.#store.addMember(actor, state.household.id);
      this.#store.save(state);
      return { household: state.household, member: membershipView(target) };
    });
  }

  revokeInvitation(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      administrator(member);
      const invitation = entity(state.invitations, opaque(input.invitationId));
      if (invitation.status === "accepted") fail("invitation_consumed", "邀请已使用，请在成员管理中操作", 409);
      if (invitation.status === "open") {
        invitation.status = "revoked";
        invitation.revokedAt = now;
        this.#store.removeInvitation(invitation.hash);
      }
      return { id: invitation.id, status: invitation.status };
    });
  }

  removeMember(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      administrator(member);
      const target = recipientFor(state, input.userId);
      if (target.id === actor) fail("forbidden", "管理员可先移交管理权", 403);
      target.removedAt = now;
      const dismissedAccounts = new Set(state.accounts.filter((row) => row.ownerId === target.id).map(({ id }) => id));
      for (const grant of state.grants) {
        if (!grant.revokedAt && (grant.userId === target.id || dismissedAccounts.has(grant.accountId))) {
          grant.revokedAt = now;
          grant.version += 1;
        }
      }
      for (const plan of state.plans) {
        if (plan.ownerId === target.id) plan.sharedWith = [];
        else plan.sharedWith = plan.sharedWith.filter((row) => row.userId !== target.id);
      }
      return membershipView(target);
    }, true);
  }

  createAccount(actor, input) {
    return this.#current(actor, true, (state, now, date) => ledger.createAccount(state, actor, input, date), true);
  }

  grantAccount(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      if (member.removedAt) fail("forbidden", "个人账本不可向原家庭授予权限", 403);
      const account = ledger.accessAccount(state, actor, input.accountId, "view", now);
      if (account.ownerId !== actor) fail("forbidden", "只有账户持有人可授权", 403);
      const target = recipientFor(state, input.userId ?? input.memberId);
      if (target.id === actor) fail("invalid_member", "请选择其他家庭成员");
      const expiresAt = input.expiresAt == null ? null : instant(input.expiresAt);
      if (expiresAt && expiresAt <= now) fail("invalid_expiry", "授权到期时间须在未来");
      const purposes = [...new Set(listOf(input.purposes ?? ["finance"]))];
      if (!purposes.length || purposes.some((scope) => !PURPOSES.has(scope))) fail("invalid_purpose", "未识别用途");
      const permissions = normalizedPermissions(input.permissions ?? input.actions);
      const row = state.grants.find((item) => item.accountId === account.id && item.userId === target.id);
      const changes = { purposes, permissions, expiresAt, revokedAt: null };
      if (row) {
        versioned(row, input.version ?? input.expectedVersion);
        Object.assign(row, changes, { version: row.version + 1, updatedAt: now });
        return row;
      }
      if ((input.version ?? input.expectedVersion ?? 0) !== 0) fail("stale_version", "该授权尚未建立", 409);
      const fresh = { id: id(), accountId: account.id, userId: target.id, grantedBy: actor, ...changes, version: 1, updatedAt: now };
      state.grants.push(fresh);
      return fresh;
    }, true);
  }

  revokeAccount(actor, input) {
    return this.#current(actor, true, (state, now) => {
      const existing = input.grantId ? entity(state.grants, opaque(input.grantId)) : null;
      const account = ledger.accessAccount(state, actor, input.accountId ?? existing?.accountId, "view", now);
      if (account.ownerId !== actor) fail("forbidden", "只有账户持有人可撤回", 403);
      const row = existing ?? state.grants.find((item) => item.accountId === account.id && item.userId === (input.userId ?? input.memberId));
      if (!row || row.accountId !== account.id) fail("not_found", "没有可用的授权", 404);
      if (!row.revokedAt) {
        versioned(row, input.version ?? input.expectedVersion);
        row.revokedAt = now;
        row.version += 1;
      }
      return row;
    }, true);
  }

  listGrants(actor) {
    return this.#current(actor, false, (state, now) => ({ asOf: now, grants: state.grants
      .filter((row) => row.userId === actor || entity(state.accounts, row.accountId).ownerId === actor)
      .map((row) => ({ ...row, active: !row.revokedAt && (!row.expiresAt || row.expiresAt > now) })) }));
  }

  dashboard(actor, input = {}) {
    return this.#current(actor, false, (state, now, date, member) => {
      const balances = ledger.getBalances(state, actor, input, now, date);
      return {
        world: "real",
        household: member.removedAt ? { id: state.household.id, name: "我的个人账本", timezone: state.household.timezone } : state.household,
        member: membershipView(member), accounts: balances.accounts, balances, totalAvailableMinor: balances.totalAvailableMinor, knownAvailableMinor: balances.knownAvailableMinor,
        plans: planning.listPlans(state, actor, input, now).plans,
        goals: goals.listGoals(state, actor, input, now, date).goals,
        eggs: goals.listEggs(state, actor, input, now).eggs,
        asOf: now, version: state.version, dataVersion: state.version, realSnapshotVersion: state.financialVersion,
      };
    });
  }

  calibrateBalance(actor, input) {
    return this.#current(actor, true, (state, now, date) => ledger.calibrateBalance(state, actor, input, now, date), true);
  }

  listCalibrations(actor, input) {
    return this.#current(actor, false, (state, now) => ledger.listCalibrations(state, actor, input, now));
  }

  getBalances(actor, input = {}) {
    return this.#current(actor, false, (state, now, date) => ledger.getBalances(state, actor, input, now, date));
  }

  listTransactions(actor, input = {}) {
    return this.#current(actor, false, (state, now) => ledger.listTransactions(state, actor, input, now));
  }

  getSpendingInsights(actor, input = {}) {
    return this.#current(actor, false, (state, now, date) => spendingInsights(state, actor, input, now, date));
  }

  listSpendingInsightTransactions(actor, input) {
    return this.#current(actor, false, (state, now, date) => spendingInsightTransactions(state, actor, input, now, date));
  }

  getStatementSources(actor, { accountId, sourceKeys }) {
    return this.#current(actor, false, (state, now) => {
      const account = ledger.accessAccount(state, actor, accountId, "draft", now);
      if (!ledger.can(state, actor, account, "transactions", now)) return [];
      const requested = new Set(sourceKeys);
      return state.transactions.filter((row) => row.accountId === account.id && row.ownerId === actor && requested.has(row.sourceKey))
        .map((row) => ledger.receiptView(state, actor, row, now, new Set([account.id])));
    });
  }

  getTransaction(actor, input) {
    return this.#current(actor, false, (state, now) => {
      const receipt = ledger.receiptFor(state, actor, input.receiptId ?? input.transactionId, now);
      const evidence = state.evidence.filter((item) => item.receiptId === receipt.id && item.ownerId === actor);
      return { ...ledger.receiptView(state, actor, receipt, now), evidence };
    });
  }

  createDraft(actor, input) {
    return this.#current(actor, true, (state, now) => {
      const fields = ledger.normalizeDraft(state, actor, input, now);
      const reference = keyOnce(state, actor, "create-draft", input.key, fields, () => ledger.putDraft(state, actor, fields, now).id, false);
      return draftView(ledger.draftFor(state, actor, reference, now));
    });
  }

  listDrafts(actor, input = {}) {
    return this.#current(actor, false, (state, now) => {
      if (input.accountId) ledger.accessAccount(state, actor, input.accountId, "draft", now);
      const drafts = state.drafts.filter((row) => row.ownerId === actor && (!input.accountId || row.fields.accountId === input.accountId)
        && (!input.status || row.status === input.status)
        && [row.fields.accountId, row.fields.targetAccountId].filter(Boolean).every((accountId) =>
          ledger.can(state, actor, entity(state.accounts, accountId), "draft", now)));
      return { drafts: drafts.map(draftView), version: state.version, dataVersion: state.version, asOf: now };
    });
  }

  getDraft(actor, input) {
    return this.#current(actor, false, (state, now) => draftView(ledger.draftFor(state, actor, input.draftId, now)));
  }

  updateDraft(actor, input) {
    return this.#current(actor, true, (state, now) => ledger.patchDraft(state, actor, input, now));
  }

  #confirmAccess(state, actor, input, now) {
    const draft = ledger.draftFor(state, actor, input.draftId, now);
    const account = ledger.accessAccount(state, actor, draft.fields.accountId, "confirm", now);
    if (draft.fields.targetAccountId) ledger.accessAccount(state, actor, draft.fields.targetAccountId, "confirm", now);
    const expected = input.version ?? input.expectedVersion;
    const confirmDigest = ledger.draftDigest(draft);
    if (!draft.receiptId) versioned(draft, expected);
    if (input.confirmDigest != null && input.confirmDigest !== confirmDigest) fail("stale_draft_digest", "草稿内容已变化，请重新核对", 409);
    return { draft, account, confirmDigest };
  }

  #post(state, actor, draft, now, date, remoteReceipt) {
    const row = ledger.postDraft(state, actor, draft, now, date);
    const originalDraft = row.id === draft.receiptId;
    if (remoteReceipt && row.remoteReceipt && row.remoteReceipt.id !== remoteReceipt.id) {
      fail("sure_receipt_conflict", "本地与原账凭证不一致，需人工核对", 409);
    }
    if (remoteReceipt && !originalDraft && !row.remoteReceipt) {
      row.remoteReceipt = { id: opaque(remoteReceipt.id), entryId: optionalText(remoteReceipt.entryId, "原账分录编号", 160) };
    }
    goals.createEgg(state, row);
    if (draft.fields.planId) planning.attachReceipt(state, actor, draft.fields.planId, row.id, now);
    return row;
  }

  confirmationSource(actor, input) {
    return this.#current(actor, false, (state, now) => {
      const { draft, account, confirmDigest } = this.#confirmAccess(state, actor, input, now);
      if (input.key) {
        const prior = state.requests.find((row) => row.actor === actor && row.action === "prepare-confirmation" && row.key === input.key);
        if (prior && prior.hash !== digest({ draftId: draft.id, confirmDigest })) {
          fail("idempotency_conflict", "相同确认编号已用于其他内容", 409);
        }
      }
      return account.source;
    });
  }

  prepareConfirmation(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const { draft, account, confirmDigest } = this.#confirmAccess(state, actor, input, now);
      const fields = { ...draft.fields, sourceKey: draft.fields.sourceKey ?? `chicken-egg:${draft.id}` };
      const reference = keyOnce(state, actor, "prepare-confirmation", input.key, { draftId: draft.id, confirmDigest }, () => {
        const frozen = state.confirmations.find((row) => row.draftId === draft.id);
        if (frozen) return frozen.id;
        if (!draft.receiptId) this.#post(structuredClone(state), actor, { ...draft, fields }, now, date);
        const row = { id: id(), draftId: draft.id, ownerId: actor, fields, confirmDigest, createdAt: now, status: draft.receiptId ? "posted" : "prepared", receiptId: draft.receiptId };
        state.confirmations.push(row);
        if (!draft.receiptId) draft.status = "prepared";
        return row.id;
      });
      const row = entity(state.confirmations, reference);
      return { id: row.id, draftId: draft.id, fields: row.fields, status: row.status,
        confirmDigest: row.confirmDigest, digest: row.confirmDigest, version: draft.version, receiptId: row.receiptId,
        sourceKey: row.fields.sourceKey,
        account: { id: account.id, externalAccountId: account.ownerId === actor ? account.externalAccountId : null, source: account.source, currency: account.currency },
      };
    });
  }

  confirmDraft(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const { draft, confirmDigest } = this.#confirmAccess(state, actor, input, now);
      const prepared = state.confirmations.find((row) => row.draftId === draft.id);
      const reference = keyOnce(state, actor, "confirm-draft", input.key, { draftId: draft.id, confirmDigest }, () => {
        if (draft.receiptId) return draft.receiptId;
        const knownIds = new Set(state.transactions.map((row) => row.id));
        const row = this.#post(state, actor, prepared ? { ...draft, fields: prepared.fields } : draft, now, date, input.remoteReceipt);
        if (!knownIds.has(row.id) && row.kind === "reversal") goals.applyCorrection(state, row, now);
        draft.receiptId = row.id;
        draft.status = "posted";
        if (prepared) {
          prepared.receiptId = row.id;
          prepared.status = "posted";
        }
        return row.id;
      });
      const row = ledger.receiptFor(state, actor, reference, now, "confirm");
      if (input.remoteReceipt && row.remoteReceipt?.id !== input.remoteReceipt.id) {
        fail("sure_receipt_conflict", "本地与原账凭证不一致，需人工核对", 409);
      }
      const transaction = ledger.receiptView(state, actor, row, now, new Set(row.legs.filter((leg) => ledger.can(state, actor, entity(state.accounts, leg.accountId), "confirm", now)).map((leg) => leg.accountId)));
      return { id: row.id, receiptId: row.id, transaction, draft: draftView(draft), status: "posted" };
    }, true);
  }

  createPlan(actor, input) { return this.#current(actor, true, (state, now, date) => planning.createPlan(state, actor, input, now, date), true); }
  updatePlan(actor, input) { return this.#current(actor, true, (state, now) => planning.updatePlan(state, actor, input, now), true); }
  reviewPlan(actor, input) { return this.#current(actor, true, (state, now, date) => planning.reviewPlan(state, actor, input, now, date), true); }
  sharePlan(actor, input) { return this.#current(actor, true, (state, now) => planning.sharePlan(state, actor, input, now), true); }
  getPlan(actor, input) { return this.#current(actor, false, (state, now) => planning.getPlan(state, actor, input, now)); }
  listPlans(actor, input = {}) { return this.#current(actor, false, (state, now) => planning.listPlans(state, actor, input, now)); }

  forecast(actor, input = {}) {
    return this.#current(actor, false, (state, now, date) => planning.forecast(state, actor, input, now, date));
  }

  createBridgePreview(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const transferIntentId = opaque(input.transferIntentId);
      const plan = planning.normalizePlan(state, actor, {
        accountId: input.accountId, date: input.dueOn ?? date,
        description: input.item ?? input.proposedItem, amountMinor: input.amountMinor ?? null,
        kind: input.kind ?? "expense", decisionId: transferIntentId, source: input.source ?? "simulation proposal",
      }, now);
      const fields = { transferIntentId, ...plan };
      const view = ledger.getBalances(state, actor, plan.accountId ? { accountId: plan.accountId } : {}, now, date);
      const snapshotProof = digest({ scopedAccounts: view.accounts.map((row) => ({ id: row.id, version: row.version, availableMinor: row.availableMinor })),
        version: state.financialVersion });
      const confirmDigest = digest({ ...fields, snapshotProof });
      const existing = state.previews.find((row) => row.ownerId === actor && row.transferIntentId === transferIntentId &&
        row.confirmDigest === confirmDigest && row.expiresAt > now);
      const preview = existing ?? { id: id(), ownerId: actor, transferIntentId, plan, snapshotProof, confirmDigest,
        status: "preview", version: 1, expiresAt: new Date(Date.parse(now) + 30 * 60_000).toISOString(), planId: null,
        createdAt: now, realSnapshotVersion: state.financialVersion, scopeIds: view.accounts.map(({ id }) => id) };
      if (!existing) state.previews.push(preview);
      return { ...preview, facts: { availableMinor: view.totalAvailableMinor, date }, planned: false };
    });
  }

  confirmBridgePreview(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const preview = entity(state.previews, opaque(input.previewId));
      if (preview.ownerId !== actor) fail("not_found", "没有可见的计划预览", 404);
      for (const accountId of preview.scopeIds) ledger.accessAccount(state, actor, accountId, "view", now);
      if (preview.plan.accountId) ledger.accessAccount(state, actor, preview.plan.accountId, "plan", now);
      if (input.targetAccountId != null && input.targetAccountId !== preview.plan.accountId) fail("stale_preview", "账户已变化，请重新预览", 409);
      const reference = keyOnce(state, actor, "confirm-bridge", input.key, { transferIntentId: preview.transferIntentId, confirmDigest: input.confirmDigest ?? preview.confirmDigest }, () => {
        const prior = state.plans.find((row) => row.ownerId === actor && row.bridgeIntentId === preview.transferIntentId);
        if (prior) return prior.id;
        versioned(preview, input.version ?? input.expectedVersion);
        if (preview.expiresAt <= now) fail("preview_expired", "预览已过期，请重新预览", 409);
        if (input.confirmDigest && input.confirmDigest !== preview.confirmDigest) fail("stale_preview", "预览内容已变化，请重新核对", 409);
        if (input.realSnapshotVersion != null && input.realSnapshotVersion !== preview.realSnapshotVersion) fail("stale_snapshot", "真实快照已变化，请重新预览", 409);
        const view = ledger.getBalances(state, actor, preview.plan.accountId ? { accountId: preview.plan.accountId } : {}, now, date);
        const snapshotProof = digest({ scopedAccounts: view.accounts.map((row) => ({ id: row.id, version: row.version, availableMinor: row.availableMinor })),
          version: state.financialVersion });
        if (preview.snapshotProof !== snapshotProof) fail("stale_snapshot", "余额或授权已变化，请重新预览", 409);
        const plan = planning.appendPlan(state, actor, preview.plan, now, date);
        plan.bridgeIntentId = preview.transferIntentId;
        preview.planId = plan.id;
        preview.status = "confirmed";
        return plan.id;
      });
      return { planId: reference, plan: planning.getPlan(state, actor, { planId: reference }, now), status: "confirmed" };
    }, true);
  }

  createGoal(actor, input) { return this.#current(actor, true, (state, now, date) => goals.createGoal(state, actor, input, now, date)); }
  getGoal(actor, input) { return this.#current(actor, false, (state, now, date) => goals.getGoal(state, actor, input, now, date)); }
  listGoals(actor, input = {}) { return this.#current(actor, false, (state, now, date) => goals.listGoals(state, actor, input, now, date)); }
  allocateGoal(actor, input) { return this.#current(actor, true, (state, now, date) => goals.allocateGoal(state, actor, input, now, date), true); }
  moveAllocation(actor, input) { return this.#current(actor, true, (state, now, date) => goals.moveAllocation(state, actor, input, now, date), true); }
  listEggs(actor, input = {}) { return this.#current(actor, false, (state, now) => goals.listEggs(state, actor, input, now)); }
  collectEgg(actor, input) { return this.#current(actor, true, (state, now) => goals.collectEgg(state, actor, input, now)); }
  hatchEgg(actor, input) { return this.#current(actor, true, (state, now, date) => goals.hatchEgg(state, actor, input, now, date), true); }

  offerGoalShare(actor, input) { return this.#current(actor, true, (state, now) => collaboration.offerGoal(state, actor, input, now)); }
  acceptGoalShare(actor, input) { return this.#current(actor, true, (state, now) => collaboration.changeGoalShare(state, actor, input, now, "accept")); }
  revokeGoalShare(actor, input) { return this.#current(actor, true, (state, now) => collaboration.changeGoalShare(state, actor, input, now, "revoke")); }
  listGoalShares(actor) { return this.#current(actor, false, (state, now) => collaboration.listGoalShares(state, actor, now)); }

  createEducationPackage(actor, input) { return this.#current(actor, true, (state, now) => collaboration.createEducationPackage(state, actor, input, now)); }
  recordPackageAttendance(actor, input) { return this.#current(actor, true, (state, now, date) => collaboration.recordAttendance(state, actor, input, now, date)); }
  getSemesterReport(actor, input) { return this.#current(actor, false, (state, now) => collaboration.semesterReport(state, actor, input, now)); }

  #progress(state, actor, day, now) {
    return evaluateProgress(state, actor, day, (egg) => {
      const account = entity(state.accounts, egg.accountId);
      return account.ownerId === actor && ledger.can(state, actor, account, "transactions", now);
    });
  }

  listRewards(actor) {
    return this.#current(actor, false, (state, now, date, member) => {
      const progress = this.#progress(state, actor, date, now);
      return { asOf: now, ...progress, title: progress.eligibleTitles.includes(member.title) ? member.title : null };
    });
  }

  setTitle(actor, input) {
    return this.#current(actor, true, (state, now, date, member) => {
      const title = input.title ?? null;
      const progress = this.#progress(state, actor, date, now);
      if (!progress.eligibleTitles.includes(title)) fail("title_not_earned", "该称号尚未解锁");
      member.title = title;
      return { title, eligibleTitles: progress.eligibleTitles };
    });
  }

  createTeam(actor, input) {
    return this.#current(actor, true, (state, now) => {
      const name = text(input.name, "小队名称", 60);
      const reference = keyOnce(state, actor, "create-team", input.key, {name}, () => {
        const team = { id: id(), name, ownerId: actor, inviteHash: null, participants: [], createdAt: now };
        this.#store.insertTeam(team);
        return team.id;
      }, false);
      const team = this.#store.team(reference);
      return { id: team.id, teamId: team.id, name: team.name };
    });
  }

  createTeamInvite(actor, input) {
    return this.#current(actor, true, (state, now) => {
      const team = this.#store.team(opaque(input.teamId));
      if (!team || team.ownerId !== actor) fail("not_found", "没有可用的小队", 404);
      const code = randomBytes(25).toString("base64url");
      team.inviteHash = digest(code);
      team.inviteExpiresAt = new Date(Date.parse(now) + 7 * 24 * 3600 * 1000).toISOString();
      this.#store.saveTeam(team);
      return { code, token: code, expiresAt: team.inviteExpiresAt };
    });
  }

  joinTeam(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const code = input.code ?? input.token;
      const team = input.teamId ? this.#store.team(opaque(input.teamId)) : code ? this.#store.teamForInvite(digest(opaque(code))) : null;
      if (!team) fail("not_found", "没有可用的小队", 404);
      const found = team.participants.find((row) => row.userId === actor);
      const invited = code && team.inviteHash === digest(opaque(code)) && team.inviteExpiresAt > now;
      if (team.ownerId !== actor && !found && !invited) fail("not_found", "没有可用的小队", 404);
      const nickname = text(input.nickname, "用于榜单的自选昵称", 30);
      if (/@[^\s]+|\d{6,}/.test(nickname)) fail("invalid_public_nickname", "榜单昵称请勿填写联系信息或号码");
      const title = input.title ?? null;
      if (!this.#progress(state, actor, date, now).eligibleTitles.includes(title)) fail("title_not_earned", "该称号尚未解锁");
      if (found) Object.assign(found, { nickname, title });
      else team.participants.push({ userId: actor, nickname, title, joinedAt: now });
      this.#store.saveTeam(team);
      return { teamId: team.id, name: team.name, nickname, title, joined: true };
    });
  }

  leaveTeam(actor, input) {
    return this.#current(actor, true, () => {
      const team = this.#store.team(opaque(input.teamId));
      if (!team || (!team.participants.some((row) => row.userId === actor) && actor !== team.ownerId)) fail("not_found", "没有可见的小队", 404);
      team.participants = team.participants.filter((row) => row.userId !== actor);
      this.#store.saveTeam(team);
      return { teamId: team.id, joined: false };
    });
  }

  getTeamWeekly(actor, input) {
    return this.#current(actor, false, (state, now, date) => {
      const team = this.#store.team(opaque(input.teamId));
      if (!team || (team.ownerId !== actor && !team.participants.some((row) => row.userId === actor))) fail("not_found", "没有可见的小队", 404);
      const monday = byMonday(input.weekOf ?? date);
      const selfStates = new Map([[state.household.id, state]]);
      const rows = [];
      for (const person of team.participants) {
        const householdId = this.#store.householdFor(person.userId);
        if (!householdId) continue;
        if (!selfStates.has(householdId)) selfStates.set(householdId, this.#store.household(householdId));
        const playerState = selfStates.get(householdId);
        if (!playerState) continue;
        const progress = this.#progress(playerState, person.userId, date, now);
        const title = progress.eligibleTitles.includes(person.title) ? person.title : null;
        rows.push({ nickname: person.nickname, title, effectiveDays: weeklyScore(playerState, person.userId, monday) });
      }
      rows.sort((a, b) => b.effectiveDays - a.effectiveDays || a.nickname.localeCompare(b.nickname, "zh-CN"));
      let previousScore = -1;
      let rank = 0;
      for (const [index, row] of rows.entries()) {
        if (row.effectiveDays !== previousScore) {
          previousScore = row.effectiveDays;
          rank = index + 1;
        }
        row.rank = rank;
      }
      return { teamId: team.id, name: team.name, weekStart: monday, weekEnd: advance(monday, 6), rows, asOf: now,
        canInvite: team.ownerId === actor, joined: team.participants.some(({ userId }) => userId === actor) };
    });
  }

  reverseReward(actor, input) {
    return this.#current(actor, true, (state) => {
      const reward = entity(state.rewards, opaque(input.rewardId));
      if (reward.actor !== actor) fail("not_found", "没有可见的奖励回执", 404);
      if (!reward.reversalReason) {
        const reason = text(input.reason, "冲销理由");
        if (!["duplicate", "incorrect-assignment"].includes(reason)) fail("invalid_reward_reason", "已完成的真实行动奖励仅可按误授原因更正");
        reward.reversalReason = reason;
        reward.reversed = reward.points;
      }
      return reward;
    });
  }

  exportFinance(actor, input = {}) {
    return this.#current(actor, false, (state, now, date) => {
      const scopes = ledger.scopedAccounts(state, actor, input, now, "transactions", "export").map(({ id }) => id);
      const transactions = [];
      let cursor = null;
      do {
        const part = ledger.listTransactions(state, actor, { accountIds: scopes, purpose: "export", from: input.from, to: input.to, cursor, limit: 100 }, now);
        transactions.push(...part.transactions);
        cursor = part.nextCursor;
      } while (cursor);
      return { version: state.version, generatedAt: now, balances: ledger.getBalances(state, actor, { accountIds: scopes, on: date, purpose: "export" }, now, date),
        transactions, plans: planning.listPlans(state, actor, { purpose: "export" }, now).plans,
        goals: goals.listGoals(state, actor, { purpose: "export" }, now, date).goals };
    });
  }

  recordValuation(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const account = ledger.accessAccount(state, actor, input.accountId, "confirm", now);
      if (account.kind !== "investment") fail("invalid_account_kind", "请选择投资账户");
      const effective = businessDate(input.date);
      if (effective > date || effective < account.asOf) fail("invalid_date", "估值日期不在已覆盖账期内");
      const currency = currencyCode(input.currency ?? account.currency);
      if (currency !== account.currency) fail("currency_mismatch", "估值币种与账户币种不一致");
      const phase = input.phase ?? "close";
      if (!["close", "before-flow", "after-flow"].includes(phase)) fail("invalid_valuation_phase", "请选择资金发生前、后或日末估值");
      const basis = text(input.basis ?? "total-net", "估值口径", 80);
      const fields = { accountId: account.id, date: effective, valueMinor: amount(input.valueMinor), sourceKey: text(input.sourceKey, "估值凭证号"),
        complete: input.complete === true, currency, phase, basis };
      const reference = keyOnce(state, actor, "valuation", input.key, fields, () => {
        const prior = state.valuations.find((row) => row.accountId === account.id && row.sourceKey === fields.sourceKey);
        if (prior) {
          if (prior.validationHash !== digest(fields)) fail("source_conflict", "估值凭证与账本内容不一致", 409);
          return prior.id;
        }
        const row = { id: id(), ...fields, validationHash: digest(fields), recordedAt: now };
        state.valuations.push(row);
        return row.id;
      });
      return entity(state.valuations, reference);
    }, true);
  }

  recordPortfolioFlow(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const account = ledger.accessAccount(state, actor, input.accountId, "confirm", now);
      if (!account.analysisOnly) fail("ledger_flow_required", "已有账本账户须从其正式资金流水核对");
      const effective = businessDate(input.date);
      if (effective > date || effective < account.asOf) fail("invalid_date", "资金流日期不在已覆盖账期内");
      const signedMinor = amount(input.signedMinor, {signed: true, nonzero: true});
      const currency = currencyCode(input.currency ?? account.currency);
      if (currency !== account.currency) fail("currency_mismatch", "资金流币种与账户币种不一致");
      const fields = { accountId: account.id, date: effective, currency, signedMinor, sourceKey: text(input.sourceKey, "资金流凭证号") };
      state.portfolioFlows ??= [];
      const reference = keyOnce(state, actor, "portfolio-flow", input.key, fields, () => {
        const prior = state.portfolioFlows.find((row) => row.accountId === account.id && row.sourceKey === fields.sourceKey);
        if (prior) {
          if (prior.validationHash !== digest(fields)) fail("source_conflict", "资金流凭证与记录不一致", 409);
          return prior.id;
        }
        const row = { id: id(), ...fields, validationHash: digest(fields), recordedAt: now };
        state.portfolioFlows.push(row);
        return row.id;
      });
      return entity(state.portfolioFlows, reference);
    }, true);
  }

  recordFxRate(actor, input) {
    return this.#current(actor, true, (state, now, date) => {
      const rate = normalizeRate(input);
      if (rate.date > date) fail("invalid_date", "需要已经发布的当期汇率");
      state.fxRates ??= [];
      const fields = { ...rate, actor };
      const reference = keyOnce(state, actor, "portfolio-fx", input.key, fields, () => {
        const row = { id: id(), ...fields, recordedAt: now };
        state.fxRates.push(row);
        return row.id;
      });
      return entity(state.fxRates, reference);
    });
  }

  getPortfolioPerformance(actor, input) {
    return this.#current(actor, false, (state, now) => {
      const from = businessDate(input.from);
      const to = businessDate(input.to);
      if (from >= to) fail("invalid_date_range", "起始估值日期须早于结束估值日期");
      const selected = ledger.scopedAccounts(state, actor, input, now, "transactions", input.purpose)
        .filter((row) => row.kind === "investment");
      if (!selected.length) fail("missing_accounts", "请选择已核对的投资账户");
      const currency = currencyCode(input.currency ?? "CNY");
      const accountIds = new Set(selected.map(({id}) => id));
      const latestRates = new Map();
      for (const rate of (state.fxRates ?? []).filter((row) => row.actor === actor && row.to === currency)) {
        latestRates.set(`${rate.date}:${rate.from}`, rate);
      }
      const fxRates = [...latestRates.values()];
      const missing = [];
      const conversions = [];
      const convert = (values, role) => {
        const projection = reportCurrencyValues({ currency, fxRates, values });
        conversions.push(...projection.values.map((row) => ({ ...row, role })));
        missing.push(...projection.missing.map((row) => ({ ...row, role, reason: "missing_fx" })));
        return projection.totalMinor;
      };
      const valuation = (date, phase, role) => {
        const rows = [];
        for (const account of selected) {
          const row = state.valuations.findLast((value) => value.accountId === account.id && value.date === date && (value.phase ?? "close") === phase);
          if (!row?.complete || (row.basis ?? "total-net") !== (input.basis ?? "total-net")) {
            missing.push({ date, accountId: account.id, role, reason: row?.complete ? "valuation_basis_mismatch" : "missing_valuation" });
          } else rows.push({ date, currency: row.currency, amountMinor: row.valueMinor, source: row.id });
        }
        return rows.length < selected.length ? null : convert(rows, role);
      };
      const openings = valuation(from, "close", "opening");
      const endings = valuation(to, "close", "closing");
      const byDay = new Map();
      const insertFlow = (flow) => {
        if (!byDay.has(flow.date)) byDay.set(flow.date, []);
        byDay.get(flow.date).push(flow);
      };
      for (const row of (state.portfolioFlows ?? []).filter((item) => accountIds.has(item.accountId) && item.date > from && item.date <= to)) {
        insertFlow({ date: row.date, currency: row.currency, amountMinor: row.signedMinor, source: row.id });
      }
      for (const row of state.transactions.filter((item) => item.date > from && item.date <= to)) {
        const original = row.originalReceiptId ? entity(state.transactions, row.originalReceiptId) : row;
        if (!["transfer", "external-in", "external-out", "reinvest"].includes(original.kind)) continue;
        const net = add(...row.legs.filter((item) => accountIds.has(item.accountId)).map(({ signedMinor }) => signedMinor));
        if (net) insertFlow({ date: row.date, currency: row.currency, amountMinor: net, source: row.id });
      }
      const flows = [...byDay.entries()].toSorted(([x],[y]) => x.localeCompare(y)).map(([date, rows]) => ({
        date, signedMinor: convert(rows, "external-flow"),
      }));
      const areFlowsComplete = flows.every((row) => row.signedMinor !== null) && openings !== null && endings !== null;
      const netFlowMinor = areFlowsComplete ? add(...flows.map(({signedMinor}) => signedMinor)) : null;
      let time = { ratio: null, reason: "missing_valuation_or_flows" };
      if (areFlowsComplete) {
        const segments = [];
        let anchor = { date: from, value: openings };
        for (const flow of flows.filter((row) => row.signedMinor !== 0)) {
          const before = valuation(flow.date, "before-flow", "twr-before-flow");
          const after = flow.date === to ? endings : valuation(flow.date, "after-flow", "twr-after-flow");
          segments.push({ startDate: anchor.date, endDate: flow.date, startMinor: anchor.value, endMinor: before });
          anchor = { date: flow.date, value: after };
        }
        if (anchor.date !== to) segments.push({ startDate: anchor.date, endDate: to, startMinor: anchor.value, endMinor: endings });
        time = timeWeighted(segments);
      }
      return { currency, from, to, accountIds: [...accountIds], asOf: now, version: state.version,
        openingMinor: openings, closingMinor: endings, externalNetMinor: netFlowMinor,
        netReturnMinor: areFlowsComplete ? add(endings, -openings, -netFlowMinor) : null,
        timeWeighted: time, moneyWeighted: moneyWeighted({from, to, openingMinor: openings, closingMinor: endings, flows: areFlowsComplete ? flows : null}),
        flows, conversions, missing };
    });
  }

  getReturns(actor, input) {
    return this.#current(actor, false, (state, now) => {
      const account = ledger.accessAccount(state, actor, input.accountId, "transactions", now, input.purpose);
      if (account.kind !== "investment") fail("invalid_account_kind", "请选择投资账户");
      if ((input.currency ?? account.currency) !== account.currency) fail("currency_mismatch", "估值币种与账户币种不一致");
      const from = businessDate(input.from);
      const to = businessDate(input.to);
      if (from >= to) fail("invalid_date_range", "起始估值日期须早于结束估值日期");
      const latest = (date) => state.valuations.findLast((row) => row.accountId === account.id && row.date === date && (row.phase ?? "close") === "close");
      const initial = latest(from);
      const closing = latest(to);
      const scope = new Set([account.id]);
      const transactions = state.transactions.filter((row) => row.date > from && row.date <= to && row.legs.some((leg) => leg.accountId === account.id));
      const netFlow = (row) => {
        const primary = row.originalReceiptId ? entity(state.transactions, row.originalReceiptId) : row;
        return ["transfer", "external-in", "external-out", "reinvest"].includes(primary.kind) ?
          row.legs.find((leg) => leg.accountId === account.id).signedMinor : 0;
      };
      const covered = initial?.complete && closing?.complete && (initial.basis ?? "total-net") === (closing.basis ?? "total-net");
      const external = (state.portfolioFlows ?? []).filter((row) => row.accountId === account.id && row.date > from && row.date <= to);
      const externalNetMinor = covered ? add(...transactions.map(netFlow), ...external.map(({ signedMinor }) => signedMinor)) : null;
      const collectedNetYieldMinor = add(...transactions.map((row) => {
        const original = row.originalReceiptId && entity(state.transactions, row.originalReceiptId);
        return row.kind === "yield" ? row.amountMinor : original?.kind === "yield" ? -row.amountMinor : 0;
      }));
      const feesMinor = add(...transactions.map((row) => {
        const original = row.originalReceiptId && entity(state.transactions, row.originalReceiptId);
        return row.kind === "fee" ? row.amountMinor : original?.kind === "fee" ? -row.amountMinor : 0;
      }));
      return {
        from, to, currency: account.currency, accountId: account.id, asOf: now, version: state.version, dataVersion: state.version,
        openingMinor: initial?.valueMinor ?? null, closingMinor: closing?.valueMinor ?? null, externalNetMinor,
        netReturnMinor: covered ? add(closing.valueMinor, -initial.valueMinor, -externalNetMinor) : null,
        collectedNetYieldMinor, feesMinor, coverage: { opening: !!initial, closing: !!closing, externalFlows: !!covered },
        transactions: transactions.map((row) => ledger.receiptView(state, actor, row, now, scope)),
        sourceValuationIds: [initial?.id, closing?.id].filter(Boolean),
      };
    });
  }
}
