import assert from "node:assert/strict";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { newSave } from "../src/game-save.mjs";
import { packRun, startRun } from "../src/game.mjs";
import { createPrivacyLifecycle } from "../src/service/privacy.mjs";
import { Store } from "../src/service/store.mjs";

const day = "2026-12-01";
const failure = (status, code) => (error) => error.status === status && error.code === code;

function fixture(t) {
  let now = new Date(day + "T04:00:00Z").valueOf();
  const clock = () => new Date(now);
  const store = new Store(":memory:");
  const finance = new FinanceService({ clock });
  t.after(() => { store.close(); finance.close(); });
  for (const [id, name] of [["owner", "本人"], ["guest", "同户成员"], ["other", "另户"], ["newcomer", "未建账本"]]) {
    store.put("users", "auth", id, { id, name, email: id + "@example.invalid", adult: true,
      credential: "credential-must-never-export", salt: "salt-must-never-export" });
  }
  finance.bootstrap({ userId: "owner", name: "本人", householdName: "第一个家庭" });
  finance.addMember("owner", { userId: "guest", name: "同户成员" });
  finance.bootstrap({ userId: "other", name: "另户", householdName: "另一个同名家庭" });
  return { store, finance, privacy: createPrivacyLifecycle({ store, finance, clock }),
    advance: (minutes) => { now += minutes * 60_000; } };
}

function confirmed(finance, actor, account, description) {
  const draft = finance.createDraft(actor, { accountId: account.id, date: day, amountMinor: 200, kind: "expense", description,
    sourceKey: "source-" + account.id, reference: "原始凭证" });
  return finance.confirmDraft(actor, { draftId: draft.id, version: draft.version, confirmDigest: draft.confirmDigest, key: "confirm-" + account.id });
}

test("T06：本人全量任务只下载本人资料及获准账务，无账本仍可导出登录资料", (t) => {
  const { store, finance, privacy } = fixture(t);
  const own = finance.createAccount("owner", { name: "同名家用", openingMinor: 42000 });
  const sibling = finance.createAccount("guest", { name: "同名家用", openingMinor: 90000 });
  const other = finance.createAccount("other", { name: "同名家用", openingMinor: 888800 });
  confirmed(finance, "owner", own, "本人流水");
  confirmed(finance, "guest", sibling, "同户私账");
  confirmed(finance, "other", other, "跨户私账");
  store.put("memory", "owner", "memo", { id: "memo", name: "偏好", value: "本人喜欢短内容" });
  store.put("memory", "guest", "memo", { id: "memo", name: "偏好", value: "他人私密偏好" });
  store.put("sure", "owner", "connection", { sealedKey: "不能导出的账务连接密钥" });
  store.put("conversations", "owner", "conversation", { id: "conversation", version: 1, turns: [{ id: "turn", raw: "我想看余额",
    result: { privateFacts: "旧投影不可导出" } }] });
  const ticket = privacy.createExport("owner", {}, "export-default-01");
  assert.equal(ticket.state, "ready");
  assert.equal(ticket.downloadUrl, ticket.statusUrl + "/download");
  assert.deepEqual(privacy.createExport("owner", { include: ["personal", "finance"] }, "export-default-01"), ticket);
  assert.throws(() => privacy.createExport("owner", { include: ["personal"] }, "export-default-01"), failure(409, "different_request"));
  for (const actor of ["guest", "other"]) {
    assert.throws(() => privacy.readExport(actor, ticket.id), failure(404, "privacy_task_not_found"));
    assert.throws(() => privacy.downloadExport(actor, ticket.id), failure(404, "privacy_task_not_found"));
  }
  const output = privacy.downloadExport("owner", ticket.id);
  assert.deepEqual(output.financial.balances.accounts.map(({ id }) => id), [own.id]);
  assert.deepEqual(output.financial.transactions.map(({ description }) => description), ["本人流水"]);
  assert.equal(output.personal.profile.email, "owner@example.invalid");
  assert.equal(output.personal.memories[0].value, "本人喜欢短内容");
  assert.deepEqual(output.personal.conversations[0].turns, [{ id: "turn", raw: "我想看余额" }]);
  assert.doesNotMatch(JSON.stringify(output), /同户私账|跨户私账|密钥|credential-must|salt-must|旧投影|他人私密偏好/);
  assert.doesNotMatch(JSON.stringify(store.list("privacy-exports", "owner")), /本人流水|本人喜欢|看余额/);
  const initial = privacy.createExport("newcomer", {}, "newcomer-export");
  const empty = privacy.downloadExport("newcomer", initial.id);
  assert.equal(empty.financial.status, "no_household");
  assert.equal(empty.personal.profile.name, "未建账本");
});

test("T06：账户和用途按下载时重验，查看余额授权不会自动开放明细", (t) => {
  const { store, finance, privacy } = fixture(t);
  const detail = finance.createAccount("owner", { name: "获准明细", openingMinor: 42000 });
  const summary = finance.createAccount("owner", { name: "仅余额", openingMinor: 66600 });
  const unavailable = finance.createAccount("owner", { name: "普通查看", openingMinor: 19899 });
  confirmed(finance, "owner", detail, "能看交易");
  confirmed(finance, "owner", summary, "这笔只给看余额");
  const grant = (account, permissions, purposes) => finance.grantAccount("owner", { accountId: account.id, userId: "guest", permissions, purposes });
  const granted = grant(detail, ["read"], ["export", "simulation"]);
  grant(summary, ["view"], ["export"]);
  grant(unavailable, ["read"], ["finance"]);
  store.put("statements", "guest", "previous-detail", { id: "previous-detail", accountId: detail.id,
    rows: [{ description: "过去允许的逐行账单" }] });
  store.put("statements", "guest", "summary-only", { id: "summary-only", accountId: summary.id,
    rows: [{ description: "余额权限不可读取的逐行账单" }] });
  store.put("game-runs", "guest", "linked", { id: "linked", version: 1, startsOn: day, source: "snapshot", activeBranchId: "branch",
    snapshot: { accountIds: [detail.id], openingMinor: 42000 },
    branches: [{ id: "branch", run: packRun(startRun("Y01", { openingMinor: 42000 })) }] });
  assert.throws(() => privacy.createExport("guest", { accountIds: [unavailable.id] }, "restricted-scope"), failure(404, "not_found"));
  const ticket = privacy.createExport("guest", {}, "with-grant-export");
  const result = privacy.downloadExport("guest", ticket.id);
  assert.deepEqual(result.financial.balances.accounts.map(({ id }) => id).sort(), [detail.id, summary.id].sort());
  assert.deepEqual(result.financial.transactions.map(({ description }) => description), ["能看交易"]);
  assert.deepEqual(result.personal.statementPreviews.map(({ id }) => id), ["previous-detail"]);
  assert.equal(result.personal.gameRuns[0].branches[0].run.input, undefined);
  const narrowed = finance.grantAccount("owner", { accountId: detail.id, userId: "guest", permissions: ["view"], purposes: ["export"],
    version: granted.version });
  assert.equal(privacy.readExport("guest", ticket.id).state, "restricted");
  assert.throws(() => privacy.downloadExport("guest", ticket.id), failure(404, "export_scope_lost"));
  const newer = privacy.createExport("guest", {}, "narrower-grant-export");
  const reduced = privacy.downloadExport("guest", newer.id);
  assert.equal(reduced.financial.transactions.length, 0);
  assert.equal(reduced.personal.gameRuns.length, 0);
  assert.equal(reduced.personal.statementPreviews.length, 0);
  const onlyPersonal = privacy.createExport("guest", { include: ["personal"] }, "narrower-personal-export");
  assert.equal(privacy.downloadExport("guest", onlyPersonal.id).personal.statementPreviews.length, 0);
  finance.revokeAccount("owner", { grantId: narrowed.id, version: narrowed.version });
  assert.throws(() => privacy.downloadExport("guest", newer.id), failure(404, "export_scope_lost"));
});

test("任务十分钟过期后重新生成，指定账户和日期不附带全量资料", (t) => {
  const { finance, privacy, advance } = fixture(t);
  const first = finance.createAccount("owner", { name: "已选账户", openingMinor: 42000 });
  const second = finance.createAccount("owner", { name: "未选账户", openingMinor: 50000 });
  const plan = (accountId, date, description) => finance.createPlan("owner", { accountId, date, description, key: description, amountMinor: 100, kind: "expense" });
  plan(first.id, day, "可导出本日计划");
  plan(first.id, "2026-12-04", "日期范围外");
  plan(second.id, day, "账户范围外");
  plan(undefined, day, "独立计划不在账户导出中");
  const filter = { accountIds: [first.id], from: day, to: day };
  const ticket = privacy.createExport("owner", filter, "bounded-export");
  const exported = privacy.downloadExport("owner", ticket.id);
  assert.equal(exported.personal, undefined);
  assert.deepEqual(exported.financial.plans.map(({ description }) => description), ["可导出本日计划"]);
  assert.throws(() => privacy.createExport("owner", { accountIds: [] }, "empty-export"), failure(422, "invalid_export_accounts"));
  assert.throws(() => privacy.createExport("owner", { from: "2026-12-31", to: day }, "bad-date-export"), failure(422, "invalid_date_range"));
  assert.throws(() => privacy.createExport("owner", { actor: "other" }, "attempt-impersonation"), failure(422, "invalid_privacy_scope"));
  advance(10);
  assert.equal(privacy.readExport("owner", ticket.id).state, "expired");
  assert.throws(() => privacy.downloadExport("owner", ticket.id), failure(410, "export_expired"));
  assert.equal(privacy.createExport("owner", filter, "bounded-export").id, ticket.id);
  const fresh = privacy.createExport("owner", filter, "bounded-export-renewed");
  assert.notEqual(fresh.id, ticket.id);
  assert.equal(fresh.state, "ready");
});

test("本人资料删除按范围去除原数据和旧导出投影，并保留正式账务和他人资料", (t) => {
  const { store, finance, privacy } = fixture(t);
  const account = finance.createAccount("owner", { name: "已验证原账", openingMinor: 42000 });
  const transaction = confirmed(finance, "owner", account, "不可删除的已确认记录");
  const memory = { id: "m", name: "偏好", value: "删除后不能下载" };
  store.once("owner", "memory:cached-operation", memory, () => store.put("memory", "owner", memory.id, memory));
  store.put("memory", "guest", memory.id, { ...memory, value: "同户他人的偏好" });
  store.put("simulation-saves", "owner", "save", { id: "save", version: 1, save: newSave() });
  store.put("game-snapshots", "owner", "snapshot", { id: "snapshot" });
  store.put("bridge-origins", "owner", "bridge", { id: "bridge" });
  store.put("conversations", "owner", "conversation", { id: "conversation", turns: [] });
  store.put("harness-tasks", "owner", "task", { id: "task", input: { text: "本人的任务" } });
  store.put("statements", "owner", "statement", { id: "statement", accountId: account.id, rows: [{ line: 2, sourceKey: "original" }] });
  const prior = privacy.createExport("owner", {}, "prior-for-erasure");
  assert.equal(privacy.downloadExport("owner", prior.id).personal.statementPreviews.length, 1);
  const receipt = privacy.requestErasure("owner", { scope: "memories" }, "erase-own-memory");
  assert.equal(receipt.state, "complete_locally");
  assert.equal(receipt.removed, 1);
  assert.equal(receipt.remaining[0].scope, "backup");
  assert.equal(store.get("requests", "owner", "memory:cached-operation").response, memory.id);
  assert.deepEqual(privacy.readErasure("owner", receipt.id), receipt);
  assert.throws(() => privacy.readErasure("guest", receipt.id), failure(404, "privacy_task_not_found"));
  assert.throws(() => privacy.requestErasure("owner", { scope: "financial" }, "invalid-erasure"), failure(422, "unsupported_erasure_scope"));
  assert.throws(() => privacy.requestErasure("owner", { scope: "memories", actor: "guest" }, "cannot-erase-guest"), failure(422, "unsupported_erasure_scope"));
  for (const [scope, expected] of [["simulation", 3], ["conversations", 2], ["statements", 1]]) {
    assert.equal(privacy.requestErasure("owner", { scope }, "erase-" + scope).removed, expected);
  }
  const current = privacy.downloadExport("owner", prior.id);
  for (const field of ["memories", "simulationSaves", "conversations", "tasks", "statementPreviews"]) assert.deepEqual(current.personal[field], []);
  assert.equal(current.financial.transactions[0].id, transaction.receiptId);
  assert.equal(store.get("memory", "guest", memory.id).value, "同户他人的偏好");
  store.put("memory", "owner", "new", { id: "new", name: "新选择", value: "删除后主动创建" });
  assert.deepEqual(privacy.requestErasure("owner", { scope: "memories" }, "erase-own-memory"), receipt);
  assert.equal(store.get("memory", "owner", "new").value, "删除后主动创建");
});
