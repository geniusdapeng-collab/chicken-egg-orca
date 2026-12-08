import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExternalNotifications, createWeChatNotificationProvider, externalNotificationChannel as channel } from "../src/service/external-notifications.mjs";
import { createReminderPreferences } from "../src/service/reminder-preferences.mjs";
import { Store } from "../src/service/store.mjs";

const start = Date.parse("2026-12-01T01:00:00.000Z");
const expiry = "2026-12-15T01:00:00.000Z";
const reminder = "m:weekly:2026-12-01";
const bound = (actor, overrides = {}) => ({
  actor, id: "binding-" + actor, version: 1, channel, recipient: "synthetic-recipient-" + actor, expiresAt: expiry, consented: true, ...overrides,
});
const activeDecision = (overrides = {}) => ({
  allowed: true, channel, message: "合成余额 4,100 元", path: "/accounts/secret-private-001", ...overrides,
});

function harness(t, overrides = {}) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let point = start;
  let preference = activeDecision();
  let actorBinding = bound("owner");
  const clock = () => new Date(point);
  const settings = { store, preferences: { externalDecision: () => preference },
    provider: { approved: true, send: async () => ({ status: "accepted", receiptId: "remote-001" }) },
    bindingFor: (who) => who === "owner" ? actorBinding : null, clock, ...overrides };
  const service = createExternalNotifications(settings);
  return {
    store, service, settings,
    advance: (ms) => { point += ms; },
    changePreference: (next) => { preference = next; },
    rebind: (next) => { actorBinding = next; },
  };
}

test("queues once, does not expose raw remit data, and calls the provider at most once under concurrency", async (t) => {
  const calls = [];
  let finish;
  const provider = { approved: true, send: (request) => {
    calls.push(request);
    return new Promise((resolve) => { finish = resolve; });
  } };
  const { store, service } = harness(t, { provider });
  assert.equal(service.providerGate({ actor: "owner", channel }), true);
  assert.equal(service.providerGate({ actor: "stranger", channel }), false);
  const queued = service.schedule("owner", reminder);
  assert.equal(queued.state, "queued");
  assert.equal(service.schedule("owner", reminder).id, queued.id);
  assert.equal(service.status("stranger", reminder), null);
  const first = service.dispatch("owner", reminder);
  const second = await service.dispatch("owner", reminder);
  assert.equal(second.state, "sending");
  assert.deepEqual(calls, [{
    recipient: "synthetic-recipient-owner", requestId: queued.id, message: "有一件事项待查看", path: "/finance#reports",
  }]);
  finish({ status: "accepted", receiptId: "verified-remote-001" });
  const delivered = await first;
  assert.equal(delivered.state, "accepted");
  assert.equal(delivered.providerReceipt, "verified-remote-001");
  assert.equal(delivered.acceptedAt, new Date(start).toISOString());
  assert.equal(delivered.readAt, undefined);
  assert.equal((await service.dispatch("owner", reminder)).id, queued.id);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(store.list("external-reminder-deliveries", "owner")), /synthetic-recipient|4,100|secret-private/);
});

test("a real preference decision checks the subscribed channel, expiry, own mandate and acknowledged card", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let instance;
  let accountAllowed = true;
  const finance = {
    getBalances: () => ({ accounts: accountAllowed ? [{ id: "cash" }] : [] }),
    listPlans: () => ({ plans: [{ id: "bill-1", accountId: "cash", date: "2026-12-01", status: "scheduled", remainingMinor: 1_000 }] }),
  };
  const prefs = createReminderPreferences({ store, finance, clock: () => new Date(start), providerGate: (fields) => instance?.providerGate(fields) });
  let callCount = 0;
  instance = createExternalNotifications({ store, preferences: prefs, provider: { approved: true, send: () => {
    callCount += 1;
    return { status: "accepted" };
  } }, bindingFor: bound, clock: () => new Date(start) });
  store.put("mandates", "owner", "m1", { id: "m1", status: "active", expiresOn: "2026-12-01", purposes: ["due", "weekly"],
    accountIds: ["cash"], schedule: "08:00", quietStart: "22:00", quietEnd: "07:00" });
  const due = { id: "m1:due:bill-1", kind: "due", targetId: "bill-1", state: "unread", day: "2026-12-01", accountIds: ["cash"], mandateId: "m1" };
  store.put("reminder-items", "owner", due.id, due);
  assert.equal(instance.schedule("owner", due.id), null);
  prefs.update("owner", { expected_version: 0, channels: ["in_app", channel] });
  assert.equal(instance.discover({ limit: 1 }).queued, 1);
  assert.equal(instance.status("owner", due.id).state, "queued");
  accountAllowed = false;
  assert.equal((await instance.dispatch("owner", due.id)).reason, "scope_revoked");
  assert.equal(callCount, 0);
  assert.equal(instance.schedule("someone-else", due.id), null);
  accountAllowed = true;
  const another = { ...due, id: reminder, kind: "weekly", targetId: null };
  store.put("reminder-items", "owner", reminder, another);
  assert.equal(instance.schedule("owner", reminder).state, "queued");
  store.put("reminder-items", "owner", reminder, { ...another, state: "resolved" });
  assert.equal((await instance.dispatch("owner", reminder)).reason, "notification_unavailable");
  assert.equal(callCount, 0);
});

test("revalidates binding, respects quiet windows and blocks unauthorized providers", async (t) => {
  const { service, rebind, changePreference } = harness(t);
  rebind(bound("somebody-else"));
  assert.equal(service.schedule("owner", reminder), null);
  rebind(bound("owner", { consented: false }));
  assert.equal(service.schedule("owner", reminder), null);
  rebind(bound("owner", { expiresAt: new Date(start).toISOString() }));
  assert.equal(service.schedule("owner", reminder), null);
  rebind(bound("owner"));
  assert.equal(service.schedule("owner", reminder).state, "queued");
  changePreference({ allowed: false, reason: "quiet_window" });
  assert.equal((await service.dispatch("owner", reminder)).state, "queued");
  changePreference(activeDecision());
  rebind(bound("owner", { version: 2, recipient: "changed-recipient" }));
  assert.equal((await service.dispatch("owner", reminder)).reason, "recipient_binding_changed");
  const denied = harness(t, { provider: { approved: false, send: () => assert.fail("unapproved call") } });
  assert.equal(denied.service.enabled, false);
  assert.equal(denied.service.schedule("owner", reminder), null);
});

test("timeout or crash-after-claim persists an unknown result and never issues another send", async (t) => {
  let calls = 0;
  let stopped;
  const provider = { approved: true, send: (_request, { signal }) => {
    calls += 1;
    signal.addEventListener("abort", () => { stopped = true; });
    return new Promise(() => {});
  } };
  const { service, settings, advance } = harness(t, { provider, sendTimeoutMs: 15, attemptLeaseMs: 50 });
  const timed = service.schedule("owner", reminder);
  const timeout = await service.dispatch("owner", reminder);
  assert.equal(timeout.state, "unknown");
  assert.equal(timeout.reason, "provider_timeout");
  assert.equal(stopped, true);
  assert.equal((await service.dispatch("owner", reminder)).id, timed.id);
  assert.equal(calls, 1);
  const crashItem = "other:weekly:2026-12-01";
  service.schedule("owner", crashItem);
  const inflight = service.dispatch("owner", crashItem);
  advance(51);
  const restarted = createExternalNotifications(settings);
  const unknown = await restarted.dispatch("owner", crashItem);
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.reason, "send_interrupted");
  assert.equal((await inflight).reason, "send_interrupted");
  assert.equal((await restarted.dispatch("owner", crashItem)).state, "unknown");
  assert.equal(calls, 2);
});

test("definitive rejection differs from uncertainty and windows prevent duplicate external alerts", async (t) => {
  let calls = 0;
  const { service, changePreference } = harness(t, { provider: { approved: true, send: () => {
    calls += 1;
    if (calls === 1) return { status: "rejected", debug: "secret test payload" };
    return { status: "accepted" };
  } } });
  changePreference(activeDecision({ rateWindow: "weekly:2026-12-01" }));
  service.schedule("owner", reminder);
  const rejected = await service.dispatch("owner", reminder);
  assert.equal(rejected.state, "failed");
  assert.equal(rejected.reason, "provider_rejected");
  assert.doesNotMatch(JSON.stringify(rejected), /secret/);
  assert.equal((await service.dispatch("owner", reminder)).state, "failed");
  const next = "another:weekly:2026-12-01";
  service.schedule("owner", next);
  assert.equal((await service.dispatch("owner", next)).state, "accepted");
  const extra = "last:weekly:2026-12-01";
  service.schedule("owner", extra);
  assert.equal((await service.dispatch("owner", extra)).reason, "frequency_limit");
  assert.equal(calls, 2);
});

test("drains bounded queued work using the same receipt after a SQLite process restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chicken-notifications-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "product.sqlite");
  let store = new Store(file);
  let calls = 0;
  const setup = () => createExternalNotifications({ store, preferences: { externalDecision: () => activeDecision() },
    bindingFor: bound, clock: () => new Date(start), provider: { approved: true, send: () => {
      calls += 1;
      return { status: "accepted" };
    } } });
  let service = setup();
  const row = service.schedule("owner", reminder);
  store.close();

  store = new Store(file);
  try {
    service = setup();
    assert.equal(service.status("owner", reminder).id, row.id);
    const result = await service.tick({ limit: 1 });
    assert.equal(result.deliveries[0].state, "accepted");
    assert.equal(result.deliveries[0].id, row.id);
    assert.deepEqual((await service.tick({ limit: 1 })).deliveries, []);
    assert.equal(calls, 1);
  } finally {
    store.close();
  }
});

test("a verified one-time subscription is reserved before send and never re-used after an unknown result", async (t) => {
  let calls = 0;
  const { service, rebind } = harness(t, { provider: { approved: true, singleUse: true, send: () => {
    calls += 1;
    return { status: calls === 1 ? "unknown" : "accepted" };
  } } });
  assert.equal(service.schedule("owner", reminder), null);
  rebind(bound("owner", { consentId: "verified-proof-one" }));
  service.schedule("owner", reminder);
  const competing = "different:weekly:2026-12-01";
  service.schedule("owner", competing);
  assert.equal((await service.dispatch("owner", reminder)).state, "unknown");
  assert.equal((await service.dispatch("owner", competing)).reason, "subscription_consumed");
  assert.equal(service.providerGate({ actor: "owner", channel }), false);
  assert.equal(calls, 1);
  const later = "future:weekly:2026-12-01";
  rebind(bound("owner", { version: 2, consentId: "verified-proof-one" }));
  assert.equal(service.schedule("owner", later), null);
  rebind(bound("owner", { version: 3, consentId: "verified-proof-two" }));
  assert.equal(service.schedule("owner", later).state, "queued");
  assert.equal((await service.dispatch("owner", later)).state, "accepted");
  assert.equal((await service.dispatch("owner", reminder)).state, "unknown");
  assert.equal(calls, 2);
  const sharedProof = harness(t, { bindingFor: (actor) => bound(actor, { consentId: "same-platform-proof" }),
    provider: { approved: true, singleUse: true, send: () => ({ status: "accepted" }) } });
  sharedProof.service.schedule("one-account", reminder);
  sharedProof.service.schedule("another-account", reminder);
  assert.equal((await sharedProof.service.dispatch("one-account", reminder)).state, "accepted");
  assert.equal((await sharedProof.service.dispatch("another-account", reminder)).reason, "subscription_consumed");
});

test("the approved WeChat adapter sends the fixed inbox message and treats unverified responses as unknown", async () => {
  const calls = [];
  let outcome = { errcode: 0 };
  let ok = true;
  const provider = createWeChatNotificationProvider({ approved: true, templateId: "fixture-template", templateField: "thing02",
    miniProgramState: "trial", getAccessToken: async () => "synthetic-token", request: async (url, init) => {
      calls.push({ url, init });
      return { ok, json: async () => outcome };
    } });
  assert.deepEqual(createWeChatNotificationProvider(), { approved: false });
  assert.equal(provider.singleUse, true);
  const signal = new AbortController().signal;
  const request = { requestId: "synthetic-request", recipient: "synthetic-openid", message: "不得发送私账姓名和金额",
    path: "/v1/transactions/private-id" };
  assert.deepEqual(await provider.send(request, { signal }), { status: "accepted" });
  const { url, init } = calls[0];
  assert.equal(url.origin, "https://api.weixin.qq.com");
  assert.equal(url.pathname, "/cgi-bin/message/subscribe/send");
  assert.equal(url.searchParams.get("access_token"), "synthetic-token");
  assert.equal(init.redirect, "error");
  assert.equal(init.signal, signal);
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { touser: "synthetic-openid", template_id: "fixture-template",
    page: "pages/finance/index?view=inbox", miniprogram_state: "trial", lang: "zh_CN", data: { thing02: { value: "有一件事项待查看" } } });
  outcome = { errcode: 43101 };
  assert.deepEqual(await provider.send(request), { status: "rejected" });
  outcome = { errcode: -1 };
  assert.deepEqual(await provider.send(request), { status: "unknown" });
  ok = false;
  assert.deepEqual(await provider.send(request), { status: "unknown" });
  assert.throws(() => createWeChatNotificationProvider({ approved: true, templateId: "template", templateField: "amount1" }),
    /批准的通用模板/);
});
