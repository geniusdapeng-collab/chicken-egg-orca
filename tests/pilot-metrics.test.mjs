import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createProduct } from "../src/product-server.mjs";
import { createPilotMetrics, PILOT_GOALS, registerPilotMetricsRoutes } from "../src/service/pilot-metrics.mjs";
import { Store } from "../src/service/store.mjs";

function fixture(t) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let date = "2026-12-01";
  const members = new Map(["alice", "bob", "carol", "dana", "erin"].map((id) => [id, { id, household: "house-" + id, role: "owner" }]));
  members.set("guest", { id: "guest", household: "house-alice", role: "member" });
  const plans = new Map();
  const receipts = new Map();
  const invalidOpenings = new Set();
  const low = new Map();
  const forecastLows = new Set();
  const denyScope = new Set();
  const finance = {
    dashboard(actor, { purpose }) {
      assert.equal(purpose, "report");
      const member = members.get(actor);
      return { household: { id: member.household }, member, plans: plans.get(actor) || [
        { kind: "income", certainty: "confirmed", status: "scheduled", date: "2026-12-05", amountMinor: 0 },
        { kind: "expense", mandatory: true, certainty: "confirmed", status: "scheduled", date: "2026-12-07", amountMinor: 130000 },
      ] };
    },
    forecast(actor, input) {
      assert.equal(input.purpose, "report");
      return { days: input.days, coverage: { source: "ledger", complete: !invalidOpenings.has(actor) },
        baseline: { openingMinor: invalidOpenings.has(actor) ? null : 420000,
          days: [...forecastLows].map((date) => ({ date, floorGapMinor: 120001 })),
        } };
    },
    getBalances(actor, input) {
      assert.equal(input.purpose, "report");
      const accounts = denyScope.has(actor) ? [] : input.accountIds.map((id) => ({
        id, availableMinor: low.get(input.on) ?? 420000, currency: "CNY", kind: "cash",
      }));
      return { accounts, totalAvailableMinor: accounts.reduce((sum, row) => sum + row.availableMinor, 0) };
    },
    getPlan(actor, { planId }) { return plans.get(actor).find(({ id }) => id === planId); },
    listPlans(actor) { return { plans: plans.get(actor) ?? [] }; },
    getTransaction(_, { receiptId }) { return receipts.get(receiptId); },
  };
  const now = () => new Date(date + "T01:00:00Z");
  const options = { store, finance, clock: now, analystActors: ["pilot-analyst"], pseudonymKey: "local-simulation-test-key" };
  function join() {
    for (const candidate of ["alice", "bob", "carol", "dana", "erin"]) {
      pilot.consent(candidate, true);
      pilot.enroll(candidate, "family");
      pilot.observeCalendar(candidate);
    }
  }
  const pilot = createPilotMetrics(options);
  return { pilot, join, options, finance, store, plans, receipts, invalidOpenings, low, forecastLows, denyScope,
    setDay: (value) => { date = value; }, report: (options) => pilot.report("pilot-analyst", options) };
}

test("privacy: opt-in, strict event allowlist, pseudonyms, idempotent retransmission and analyst-only cells", (t) => {
  const { pilot, report, join, store, setDay } = fixture(t);
  const entry = { name: "sim_started", eventId: "event-unique-1", objectId: "game-branch-1", route: "family" };
  assert.throws(() => pilot.recordClient("alice", entry), { status: 403 });
  pilot.consent("alice", true);
  assert.throws(() => pilot.recordClient("alice", { ...entry, amountMinor: 420000 }), { status: 422 });
  assert.throws(() => pilot.recordClient("alice", { ...entry, name: "bridge_confirmed" }), { status: 422 });
  assert.throws(() => pilot.recordClient("alice", { ...entry, objectId: "child@example.test" }), { status: 422 });
  assert.deepEqual(pilot.recordClient("alice", entry), { accepted: true, replayed: false });
  assert.deepEqual(pilot.recordClient("alice", entry), { accepted: true, replayed: true });
  assert.throws(() => pilot.recordClient("alice", { ...entry, name: "sim_settled" }), { status: 409 });
  assert.throws(() => pilot.report("alice"), { status: 403 });
  assert.equal(report().suppressed, true);
  const owner = store.owners("pilot-p0-events")[0];
  const row = store.list("pilot-p0-events", owner)[0];
  assert.equal(row.subject, owner);
  assert.equal(row.world, "simulation");
  assert.equal(JSON.stringify(row).includes("alice"), false);
  assert.equal(JSON.stringify(row).includes("game-branch-1"), false);
  join();
  setDay("2026-12-02");
  assert.equal(report().suppressed, false);
  assert.equal(report().flow, null);
  const anonymous = pilot.consentDevice();
  pilot.recordDevice(anonymous.token, entry);
  pilot.linkDevice("alice", anonymous.token);
  assert.throws(() => pilot.linkDevice("bob", anonymous.token), { status: 409 });
  pilot.revokeDevice(anonymous.token);
  assert.throws(() => pilot.recordDevice(anonymous.token, entry), { status: 401 });
  pilot.consent("alice", false);
  assert.equal(store.list("pilot-p0-events", owner).length, 0);
  assert.equal(report().suppressed, true);
});

test("ordered funnel counts a player once despite repeated replays; an anonymous device is linked only by consent", (t) => {
  const { pilot, join, report, setDay } = fixture(t);
  join();
  const phases = ["sim_started", "sim_settled", "sim_replayed", "bridge_confirmed", "decision_reviewed"];
  let firstDevice;
  for (const actor of ["alice", "bob", "carol", "dana", "erin"]) {
    const { token } = pilot.consentDevice();
    if (actor === "alice") firstDevice = token;
    for (const name of phases.slice(0, 3)) pilot.recordDevice(token, { name, eventId: "device-" + name, objectId: "simulation-object" });
    for (let n = 0; n < 10; n++) pilot.recordDevice(token, { name: "sim_replayed", eventId: "replay-0" + n });
    for (const name of phases.slice(3)) pilot.recordTrusted(actor, { name, eventId: "server-" + name });
    if (actor !== "erin") pilot.linkDevice(actor, token);
  }
  setDay("2026-12-02");
  const flow = report().flow;
  assert.equal(flow.subjects, 6);
  assert.deepEqual(flow.flow.map(({ subjects }) => subjects), [5, 5, 5, 4, 4]);
  assert.equal(flow.flow[3].previousDenominator, 5);
  assert.equal(flow.flow[3].relativeRate, 0.8);
  assert.equal(flow.sideFlows.bridge_without_replay, 1);
  assert.equal(flow.sideFlows.simulation_saves, 5);
  pilot.recordDevice(firstDevice, { name: "sim_started", eventId: "new-visitor-start", objectId: "new-visitor-world" });
  pilot.linkDevice("alice", firstDevice);
  setDay("2026-12-03");
  assert.equal(report().flow.subjects, 7);
  assert.deepEqual(report().flow.flow.map(({ subjects }) => subjects), [6, 5, 5, 4, 4]);
});

test("household weeks require first valid three facts, 28 completed days, and canonical receipts before due", (t) => {
  const { pilot, join, report, setDay, invalidOpenings, plans, receipts } = fixture(t);
  invalidOpenings.add("erin");
  join();
  pilot.consent("guest", true);
  assert.throws(() => pilot.enroll("guest", "young"), { status: 403 });
  assert.equal(pilot.observeCalendar("erin", { coverage: { source: "self-reported scenario" }, days: 14 }).counted, false);
  const sample = (owner, day, row = {}) => {
    const id = "decision-id-" + owner;
    const receipt = "safe-id-" + owner;
    const plan = { id, kind: "expense", certainty: "confirmed", date: "2026-12-24", version: 1, amountMinor: 10000,
      paidMinor: 10000, actualReceiptIds: [receipt], ...row };
    plans.set(owner, [plan]);
    receipts.set(receipt, { planId: id, kind: "expense", amountMinor: 10000, date: "2026-12-23", recordedAt: day + "T01:00:00.000Z" });
    return plan;
  };
  const alice = sample("alice", "2026-12-23");
  const bob = sample("bob", "2026-12-26", { review: { reviewedOn: "2026-12-27", basis: "receipt" } });
  const carol = sample("carol", "2026-12-23", {
    paidMinor: 0, actualReceiptIds: [], review: { reviewedOn: "2026-12-26", basis: "self-report" },
  });
  assert.equal(pilot.observeDecision("alice", alice.id).counted, true);
  assert.equal(pilot.observeDecision("alice", alice.id).counted, false);
  assert.equal(pilot.observeDecision("bob", bob.id).counted, true);
  assert.equal(pilot.observeDecision("carol", carol.id).counted, true);
  setDay("2026-12-28");
  const early = report().enrolled;
  assert.deepEqual([early.enrolled, early.activated, early.unactivated], [5, 4, 1]);
  assert.equal(early.weekFour.eligible, 0);
  assert.equal(early.weekFour.notYetObserved, 4);
  setDay("2026-12-29");
  const outcomes = report().enrolled;
  assert.deepEqual(outcomes.weekFour, { week: 4, eligible: 4, completed: 1, due: 3, notYetObserved: 0, completionRate: 0.25 });
  assert.equal(outcomes.lateEvidence, 1);
  assert.equal(outcomes.reviews.eligible, 0);
  setDay("2027-01-01");
  assert.deepEqual(report().enrolled.reviews, { eligible: 3, inSevenDays: 2, rate: 2 / 3 });
  plans.get("alice")[0] = { ...alice, version: 2, paidMinor: 0 };
  pilot.observeDueDecisions("alice", { from: "2026-12-20", to: "2027-01-01" });
  assert.equal(report().enrolled.weekFour.completed, 0);
});

test("low-balance metrics merge consecutive dates, freeze policy, verify authorization and never auto-expand with small sample", (t) => {
  const { pilot, join, report, setDay, low, forecastLows, denyScope, options, store } = fixture(t);
  join();
  const accountIds = ["cash-fixture"];
  setDay("2026-12-20");
  assert.throws(() => createPilotMetrics({ ...options, tolerances: { days: 14, match: 0, floorMinor: 1 } }), { status: 409 });
  forecastLows.add("2026-12-22"); forecastLows.add("2026-12-23");
  assert.equal(pilot.forecastRisk("alice", accountIds).replayed, false);
  assert.equal(pilot.forecastRisk("alice", accountIds).replayed, true);
  assert.throws(() => pilot.forecastRisk("alice", ["cash-alternative"]), { status: 409, code: "pilot_scope_frozen" });
  assert.throws(() => createPilotMetrics({ ...options, pseudonymKey: "changed-observer-key" }), { status: 409, code: "pilot_key_frozen" });
  setDay("2026-12-21");
  pilot.forecastRisk("alice", accountIds);
  low.set("2026-12-22", -1200);
  low.set("2026-12-23", -1300);
  setDay("2026-12-30");
  denyScope.add("alice");
  assert.throws(() => pilot.realizeRisk("alice", { accountIds, startOn: "2026-12-20", endOn: "2026-12-28" }), { status: 403 });
  denyScope.delete("alice");
  assert.equal(pilot.realizeRisk("alice", { accountIds, startOn: "2026-12-20", endOn: "2026-12-28" }).updated, 9);
  assert.equal(pilot.realizeRisk("alice", { accountIds, startOn: "2026-12-20", endOn: "2026-12-28" }).updated, 0);
  const metrics = report().lowBalance;
  assert.deepEqual([metrics.actualEpisodes, metrics.verifiedAlerts, metrics.matched, metrics.precision, metrics.recall, metrics.medianLeadDays], [1, 1, 1, 1, 1, 2]);
  assert.equal(metrics.readyToEvaluate, false);
  assert.equal(metrics.qualifiesForExpansion, false);
  assert.equal(JSON.stringify(store.list("pilot-p0-risk-realized", "all")).includes("cash-fixture"), false);
  assert.equal(JSON.stringify(store.list("pilot-p0-risk-forecast", "all")).includes("120001"), false);
});

test("an early reversed payment cannot give a late replacement credit before its deadline", (t) => {
  const { pilot, join, report, setDay, plans, receipts } = fixture(t);
  join();
  const id = "family-decision-alice";
  const record = (date) => ({ kind: "expense", amountMinor: 10000, date, recordedAt: date + "T01:00:00Z" });
  plans.set("alice", [{ id, kind: "expense", certainty: "confirmed", date: "2026-12-24", version: 1,
    amountMinor: 10000, paidMinor: 10000, actualReceiptIds: ["early-reversed-payment", "late-replacement"] }]);
  receipts.set("early-reversed-payment", record("2026-12-22"));
  receipts.set("late-replacement", record("2026-12-25"));
  setDay("2026-12-29");
  assert.equal(pilot.observeDecision("alice", id).counted, true);
  assert.equal(report().enrolled.weekFour.completed, 0);
  assert.equal(report().enrolled.lateEvidence, 1);
});

test("performance percentiles, comparable improvement and failure accounting use separate cohorts", (t) => {
  const { pilot, join, report, setDay } = fixture(t);
  join();
  for (let i = 0; i < 5; i++) {
    for (const system of ["candidate", "previous"]) {
      const id = "timing-" + system + i;
      assert.equal(pilot.recordDuration("alice", { id, task: "confirmation", system, complexity: "clear", qualityMatched: true,
        outcome: "success", elapsedMs: system === "candidate" ? 8000 + i : 17000 + i }).replayed, false);
    }
  }
  pilot.recordDuration("alice", { id: "failed-watch", task: "confirmation", system: "candidate", complexity: "clear",
    qualityMatched: false, outcome: "abandoned", elapsedMs: 40000 });
  pilot.recordIncident("alice", "care_forced_debate", "privacy-test");
  setDay("2026-12-02");
  const { latency, improvements, observedBlockingIncident, blockers, goals } = report();
  const found = latency.find(({ group }) => group === "confirmation/candidate/clear");
  assert.deepEqual([found.sample, found.success, found.abandoned, found.medianMs, found.p95Ms], [6, 5, 1, 8002, 8004]);
  assert.equal(improvements[0].reduction > PILOT_GOALS.confirmationImprovement, true);
  assert.equal(observedBlockingIncident, true);
  assert.equal(blockers.care_forced_debate, null);
  assert.equal(goals.weekFourActionRate, 0.5);
});

test("route registration exposes only opt-in anonymous observation endpoints publicly", (t) => {
  const { pilot } = fixture(t);
  const routes = [];
  registerPilotMetricsRoutes({ pilot, route: (method, path, run, opts) => routes.push({ method, path, run, opts }) });
  assert.deepEqual(routes.filter((entry) => entry.opts?.public).map(({ path }) => path), [
    "/v1/pilot/anonymous/consent", "/v1/pilot/anonymous/events", "/v1/pilot/anonymous/consent",
  ]);
  assert.ok(routes.some(({ method, path }) => method === "GET" && path === "/v1/pilot/report"));
});

test("parent self-assessment keeps distinct choice categories and excludes a still-open seven-day window", (t) => {
  const { pilot, join, report, setDay, plans } = fixture(t);
  join();
  const ids = ["alice", "bob", "carol", "dana", "erin"];
  for (const actor of ids) plans.set(actor, [{ id: "family-decision-" + actor, kind: "expense", date: "2026-12-08",
    review: { reviewedOn: "2026-12-09", basis: "self-report" } }]);
  assert.throws(() => pilot.observeParent("alice", {
    planId: "family-decision-alice", choice: "more-costly", pressure: "skip",
  }), { status: 422 });
  setDay("2026-12-09");
  for (const actor of ids) pilot.observeParent(actor, {
    planId: "family-decision-" + actor, choice: "more-costly", pressure: "more-confident",
  });
  setDay("2026-12-15");
  assert.equal(report().parentAutonomy.observed, 0);
  setDay("2026-12-16");
  assert.deepEqual(report().parentAutonomy.choices, [{ choice: "more-costly", due: 5, reviewed: 5, rate: 1 }]);
  assert.equal(report().parentAutonomy.pressure["more-confident"], 5);
});

test("product HTTP applies pilot consent, the 14-day ledger window and analyst permissions", async (t) => {
  const { server } = createProduct({ allowRegistration: true, clock: () => new Date("2026-12-01T02:00:00Z"), pilotConfig: {} });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server, "close"); });
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const request = async (path, body, method = body === undefined ? "GET" : "POST", { anonymous = false } = {}) => {
    const response = await fetch(url + path, {
      method,
      headers: { ...(cookie && !anonymous ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await request("/v1/pilot/consent")).status, 401);
  const device = await request("/v1/pilot/anonymous/consent", { enabled: true });
  assert.equal(device.status, 201);
  assert.equal((await request("/v1/pilot/anonymous/events", { token: device.body.token,
    name: "sim_started", eventId: "device-start-1", objectId: "device-world-1" })).status, 201);
  assert.equal((await request("/v1/auth/register", { name: "合成住户", email: "pilot-http@example.test",
    password: "synthetic test 2026", adult: true })).status, 201);
  assert.equal((await request("/v1/pilot/enrollment", { route: "family" })).status, 403);
  assert.equal((await request("/v1/households", { householdName: "合成试点家庭" })).status, 201);
  const account = await request("/v1/accounts", { name: "日用账户", openingMinor: 420000, asOf: "2026-12-01" });
  assert.equal(account.status, 201);
  assert.equal((await request("/v1/pilot/consent", { enabled: true }, "PUT")).status, 200);
  assert.equal((await request("/v1/pilot/enrollment", { route: "family" })).status, 201);
  assert.equal((await request("/v1/pilot/link", { token: device.body.token, confirmed: false })).status, 422);
  assert.equal((await request("/v1/pilot/link", { token: device.body.token, confirmed: true })).status, 200);
  const plan = (kind, date, amountMinor) => request("/v1/plans", { accountId: account.body.id,
    description: "试点合成计划", date, kind, amountMinor, mandatory: kind === "expense" });
  assert.equal((await plan("income", "2026-12-20", 0)).status, 201);
  assert.equal((await plan("expense", "2026-12-02", 5000)).status, 201);
  assert.deepEqual((await request("/v1/pilot/evidence/calendar", {})).body, { counted: false });
  assert.equal((await plan("income", "2026-12-03", 0)).status, 201);
  assert.deepEqual((await request("/v1/pilot/evidence/calendar", {})).body, { counted: true });
  assert.deepEqual((await request("/v1/pilot/evidence/calendar", {})).body, { counted: false });
  assert.equal((await request("/v1/pilot/report")).status, 403);
  assert.equal((await request("/v1/pilot/events", { name: "bridge_confirmed", eventId: "forged-bridge" })).status, 422);
  assert.equal((await request("/v1/pilot/consent", { enabled: false }, "PUT")).status, 200);
  assert.equal((await request("/v1/pilot/link", { token: device.body.token, confirmed: true })).status, 403);
  assert.equal((await request("/v1/pilot/anonymous/consent", { token: device.body.token }, "DELETE", { anonymous: true })).status, 200);
});
