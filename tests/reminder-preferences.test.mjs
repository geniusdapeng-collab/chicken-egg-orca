import assert from "node:assert/strict";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { createMandates } from "../src/service/mandates.mjs";
import { createReminderPreferences } from "../src/service/reminder-preferences.mjs";
import { Store } from "../src/service/store.mjs";

const first = "2026-12-01T02:00:00Z";
const day = "2026-12-01";
const inApp = "in_app";
const external = "wechat_subscription";
const problem = (status, code) => (error) => error.status === status && error.code === code;

function setup(t, providerGate) {
  let point = first;
  const clock = () => new Date(point);
  const store = new Store(":memory:");
  const finance = new FinanceService({ clock });
  t.after(() => { store.close(); finance.close(); });
  finance.bootstrap({ userId: "owner" });
  finance.addMember("owner", { userId: "relative", name: "同户亲友" });
  const account = finance.createAccount("owner", { name: "日用", openingMinor: 42000 });
  const preferences = createReminderPreferences({ store, finance, clock, providerGate });
  const worker = createMandates(store, finance, { clock, preferences });
  const date = (value) => { point = value; };
  const mandate = (actor, requested = ["due", "daily"]) => worker.create(actor, { accountIds: [account.id],
    purposes: requested, expiresOn: "2026-12-15", schedule: "09:00", quietStart: "22:00", quietEnd: "07:00" }, `mandate-${actor}`);
  const due = (actor) => finance.createPlan(actor, { accountId: account.id, description: "不应出站的房租明细",
    date: day, amountMinor: 1000, kind: "expense", mandatory: true, key: `due-${actor}` });
  return { store, finance, account, preferences, worker, date, mandate, due };
}

test("默认站内延续既有委托，偏好按当前本人和版本更新，不授予新用途", (t) => {
  const { preferences, mandate } = setup(t);
  assert.deepEqual(preferences.get("owner"), { subscriber: "owner", version: 0, timezone: "Asia/Shanghai",
    channels: [inApp], quiet_hours: null, frequency: "as_due", purposes: null, updatedAt: null, availableChannels: [inApp] });
  assert.equal(preferences.allowsInApp("owner", "due"), true);
  assert.throws(() => preferences.get(undefined), problem(401, "login_required"));
  assert.throws(() => preferences.update("owner", { expected_version: 0, subscriber: "relative", channels: [] }), problem(404, "subscriber_not_found"));
  assert.throws(() => preferences.update("owner", { expected_version: 0, purposes: ["weekly"] }), problem(403, "reminder_purpose_not_authorized"));
  mandate("owner");
  const next = preferences.update("owner", { expected_version: 0, subscriber: "owner", purposes: ["daily"], frequency: "weekly" });
  assert.equal(next.version, 1);
  assert.equal(preferences.allowsInApp("owner", "due"), false);
  assert.equal(preferences.allowsInApp("owner", "daily"), true);
  assert.equal(preferences.get("relative").version, 0);
  assert.throws(() => preferences.update("owner", { expected_version: 0, frequency: "daily" }), problem(409, "stale_version"));
  assert.throws(() => preferences.update("owner", { expected_version: 1, timezone: "UTC" }), problem(422, "unsupported_timezone"));
  assert.throws(() => preferences.update("owner", { expected_version: 1, channels: ["email"] }), problem(422, "invalid_reminder_channels"));
  assert.throws(() => preferences.update("owner", { expected_version: 1, purposes: ["daily", "daily"] }), problem(422, "invalid_reminder_purposes"));
  assert.throws(() => preferences.update("owner", { expected_version: 1, invite: true, channels: [] }), problem(422, "invalid_reminder_preferences"));
  assert.equal(preferences.get("owner").version, 1);
  const muted = preferences.update("owner", { expected_version: 1, channels: [], purposes: null });
  assert.deepEqual(muted.channels, []);
  assert.equal(preferences.allowsInApp("owner", "daily"), false);
  assert.equal(preferences.allowsInApp("relative", "daily"), true);
});

test("上海安静时段半开区间跨夜；每日和周一换挡各自频控，必付事项独立保留", (t) => {
  const { preferences, store } = setup(t);
  assert.throws(() => preferences.update("owner", { expected_version: 0, quiet_hours: { start: "24:00", end: "07:00" } }),
    problem(422, "invalid_quiet_hours"));
  preferences.update("owner", { expected_version: 0, quiet_hours: { start: "22:00", end: "07:00" }, frequency: "daily" });
  const allowed = (purpose, value) => preferences.allowsInApp("owner", purpose, new Date(value));
  assert.equal(allowed("daily", "2026-12-01T13:59:00Z"), true);
  assert.equal(allowed("daily", "2026-12-01T14:00:00Z"), false);
  assert.equal(allowed("daily", "2026-12-01T22:59:00Z"), false);
  assert.equal(allowed("daily", "2026-12-01T23:00:00Z"), true);
  store.put("reminder-items", "owner", "reminder", { id: "reminder", kind: "followup", day: "2026-12-02", state: "dismissed" });
  store.put("reminder-items", "owner", "bill", { id: "bill", kind: "due", day: "2026-12-02", state: "unread" });
  assert.equal(allowed("followup", "2026-12-02T01:00:00Z"), false);
  assert.equal(allowed("due", "2026-12-02T01:00:00Z"), true);
  assert.equal(allowed("followup", "2026-12-03T01:00:00Z"), true);
  preferences.update("owner", { expected_version: 1, quiet_hours: { start: "07:00", end: "07:00" }, frequency: "weekly" });
  assert.equal(allowed("followup", "2026-12-06T01:00:00Z"), false);
  assert.equal(allowed("followup", "2026-12-07T01:00:00Z"), true);
});

test("站外开通须本人渠道受权，服务停用、撤委托、处理和过期均关闭外部意图", (t) => {
  let provider = false;
  const { preferences, store, worker, mandate, due, date } = setup(t, ({ actor, channel }) => {
    if (provider === "fault") throw new Error("provider registry unavailable");
    return provider === true && actor === "owner" && channel === external;
  });
  const authorization = mandate("owner");
  due("owner");
  assert.throws(() => preferences.update("owner", { expected_version: 0, channels: [inApp, external] }), problem(403, "channel_not_authorized"));
  assert.deepEqual(worker.tick(), { emitted: 2, failures: [] });
  const [notice] = worker.inbox("owner").filter(({ kind }) => kind === "due");
  const [summary] = worker.inbox("owner").filter(({ kind }) => kind === "daily");
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "channel_opted_out" });
  provider = true;
  preferences.update("owner", { expected_version: 0, channels: [inApp, external], frequency: "weekly" });
  assert.throws(() => preferences.update("relative", { expected_version: 0, channels: [inApp, external] }), problem(403, "channel_not_authorized"));
  const candidate = preferences.externalDecision("owner", notice.id);
  assert.deepEqual(candidate, { allowed: true, channel: external, message: "有一件事项待查看", path: "/finance#reports" });
  assert.equal(preferences.externalDecision("owner", summary.id).rateWindow, "daily:2026-11-30");
  assert.doesNotMatch(JSON.stringify(candidate), /房租|账|\d{3}|owner|mailto|https/);
  assert.deepEqual(preferences.externalDecision("relative", notice.id), { allowed: false, reason: "notification_unavailable" });
  assert.deepEqual(preferences.externalDecision("owner", null), { allowed: false, reason: "notification_unavailable" });
  provider = "fault";
  assert.deepEqual(preferences.get("owner").availableChannels, [inApp]);
  assert.equal(preferences.allowsInApp("owner", "due"), true);
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "provider_unavailable" });
  provider = true;
  date("2026-12-02T02:00:00Z");
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "mandate_unavailable" });
  date(first);
  store.put("reminder-items", "owner", notice.id, { ...notice, state: "resolved" });
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "notification_unavailable" });
  store.put("reminder-items", "owner", notice.id, notice);
  worker.revoke("owner", authorization.id, { version: authorization.version });
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "mandate_unavailable" });
  preferences.update("owner", { expected_version: 1, channels: [inApp] });
  assert.deepEqual(preferences.externalDecision("owner", notice.id), { allowed: false, reason: "channel_opted_out" });
});

test("发送检查即时重验共享账户。设置偏好不能覆盖撤权，也不影响自己其他事项", (t) => {
  const { preferences, worker, finance, mandate, due, account } = setup(t, ({ actor }) => actor === "relative");
  const grant = finance.grantAccount("owner", { accountId: account.id, userId: "relative", permissions: ["write"], purposes: ["notification", "finance"] });
  mandate("relative", ["due"]);
  due("relative");
  preferences.update("relative", { expected_version: 0, channels: [inApp, external], purposes: ["due"] });
  assert.deepEqual(worker.tick(), { emitted: 1, failures: [] });
  const [item] = worker.inbox("relative");
  assert.equal(preferences.externalDecision("relative", item.id).allowed, true);
  finance.revokeAccount("owner", { grantId: grant.id, version: grant.version });
  assert.deepEqual(preferences.externalDecision("relative", item.id), { allowed: false, reason: "scope_revoked" });
  assert.throws(() => preferences.update("relative", { expected_version: 1, purposes: ["due"] }), problem(403, "reminder_purpose_not_authorized"));
  assert.deepEqual(worker.inbox("relative"), []);
});
