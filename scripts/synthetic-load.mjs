#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createProduct } from "../src/product-server.mjs";
import { createIdentity } from "../src/service/identity.mjs";
import { Store } from "../src/service/store.mjs";

const fixture = { day: "2026-12-01", clock: () => new Date("2026-12-01T02:00:00Z") };
const options = parseOptions(process.argv.slice(2));
const result = await measure(options);
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
if (!result.pass) process.exitCode = 1;

function parseOptions(args) {
  const values = { households: 1000, sessions: 20, rate: 10, seconds: 10 };
  for (const arg of args) {
    const [key, value] = arg.replace(/^--/, "").split("=");
    if (!/^--(?:households|sessions|rate|seconds)=[0-9]+$/.test(arg)) throw new Error(`未知参数 ${arg}`);
    values[key] = Number(value);
  }
  assert.ok(values.households >= 1 && values.households <= 2000 &&
    values.sessions >= 1 && values.sessions <= 50 && values.sessions <= values.households &&
    values.rate >= 1 && values.rate <= 50 && values.seconds >= 1 && values.seconds <= 60,
  "用法 node scripts/synthetic-load.mjs [--households=1000 --sessions=20 --rate=10 --seconds=10]");
  return values;
}

async function seed({ finance, identity, households, sessions }) {
  const clients = [];
  for (let i = 0; i < households; i++) {
    const session = i < sessions ? await identity.register({ name: `合成住户 ${i + 1}`, email: `load-${i}@example.test`,
      password: "synthetic load benchmark", adult: true }) : null;
    const actor = session?.user.id ?? `load-fixture-person-${i + 1}`;
    finance.bootstrap({ userId: actor, name: `合成住户 ${i + 1}`, householdName: `容量演练 ${i + 1}` });
    const openingMinor = 100_000 + i;
    const { id: accountId } = finance.createAccount(actor, { name: "合成活期", openingMinor, asOf: fixture.day, key: `seed-account-${i}` });
    finance.createPlan(actor, { accountId, description: "合成下期入账", amountMinor: 200_000, kind: "income", date: "2026-12-06", key: `seed-income-${i}` });
    finance.createPlan(actor, { accountId, description: "合成必付", amountMinor: 79_000, kind: "expense", mandatory: true,
      date: "2026-12-07", key: `seed-due-${i}` });
    if (session) {
      const draft = finance.createDraft(actor, { kind: "expense", accountId, date: fixture.day, amountMinor: 100,
        description: "合成已付", sourceKey: `seed-receipt-${i}`, key: `seed-draft-${i}` });
      finance.confirmDraft(actor, { draftId: draft.id, version: draft.version, confirmDigest: draft.confirmDigest, key: `seed-confirm-${i}` });
      clients.push({ cookie: session.cookie.split(";")[0], accountId, balanceMinor: openingMinor - 100 });
    }
  }
  return clients;
}

async function measure({ households, sessions, rate, seconds }) {
  const directory = await mkdtemp(join(tmpdir(), "chicken-egg-load-"));
  const database = { product: join(directory, "product.sqlite"), finance: join(directory, "finance.sqlite") };
  let server;
  let store;
  try {
    const launch = createProduct({ database, clock: fixture.clock });
    server = launch.server;
    store = new Store(database.product);
    const identity = createIdentity(store, { clock: () => fixture.clock().valueOf(), allowRegistration: true });
    const seedStart = performance.now();
    const clients = await seed({ finance: launch.finance, identity, households, sessions });
    const seedMs = Math.round(performance.now() - seedStart);
    store.close();
    store = undefined;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const latencies = new Map();
    const errors = [];
    const timing = { active: 0, peak: 0 };

    async function call(client, path, status, label, body, key) {
      const started = performance.now();
      timing.active++;
      timing.peak = Math.max(timing.peak, timing.active);
      try {
        const response = await fetch(origin + path, {
          method: body ? "POST" : "GET",
          headers: { Cookie: client.cookie, ...(body ? { "Content-Type": "application/json", "Idempotency-Key": key } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(8_000),
        });
        const json = await response.json();
        if (response.status !== status) throw new Error(`${label} HTTP ${response.status} ${json.code ?? "unknown"}`);
        return json;
      } finally {
        timing.active--;
        const group = latencies.get(label) ?? [];
        group.push(performance.now() - started);
        latencies.set(label, group);
      }
    }

    async function verifyReads(label) {
      return Promise.all(clients.map(async (client, i) => {
        try {
          const home = await call(client, "/v1/home", 200, label);
          assert.equal(home.totalAvailableMinor, client.balanceMinor);
          assert.deepEqual(home.accounts.map(({ id }) => id), [client.accountId]);
          assert.equal(home.plans.length, 2);
        } catch (error) { errors.push(`${label} 会话 ${i + 1}: ${error.message}`); }
      }));
    }

    await verifyReads("ledgerRead");
    if (sessions > 1) {
      const denied = await call(clients[0], `/v1/balances?accountId=${clients[1].accountId}`, 404, "crossHousehold");
      assert.equal(denied.code, "not_found");
    }

    const count = rate * seconds;
    const lanes = Array.from({ length: sessions }, () => Promise.resolve());
    const pacing = [];
    let verified = 0;
    let replayed = 0;
    const startedAt = new Date().toISOString();
    const burstStart = performance.now();
    const middleRead = wait(seconds * 500).then(() => verifyReads("ledgerRead"));
    for (let i = 0; i < count; i++) {
      const due = burstStart + i * (1000 / rate);
      const delay = due - performance.now();
      if (delay > 0) await wait(delay);
      const lane = i % sessions;
      const client = clients[lane];
      lanes[lane] = lanes[lane].then(async () => {
        pacing.push(Math.max(0, performance.now() - due));
        const body = { world: "real", text: "查余额，再试算", accountIds: [client.accountId], startDate: fixture.day };
        const key = randomUUID();
        try {
          const submitted = await call(client, "/v1/tasks/dispatch", 201, "planDispatch", body, key);
          assert.equal(submitted.status, "complete");
          const readback = await call(client, `/v1/tasks/${submitted.id}`, 200, "planReadback");
          assert.equal(readback.id, submitted.id);
          assert.equal(readback.steps.find(({ kind }) => kind === "balance")?.result.totalAvailableMinor, client.balanceMinor);
          assert.equal(readback.steps.find(({ kind }) => kind === "forecast")?.result.baseline.openingMinor, client.balanceMinor + 100);
          assert.equal(readback.steps.find(({ kind }) => kind === "forecast")?.result.days, 14);
          if (i < sessions) {
            const again = await call(client, "/v1/tasks/dispatch", 201, "idempotentReplay", body, key);
            assert.equal(again.id, submitted.id);
            replayed++;
          }
          verified++;
        } catch (error) { errors.push(`计划 ${i + 1}: ${error.message}`); }
      });
    }
    await Promise.all(lanes);
    await middleRead;
    const rest = seconds * 1000 - (performance.now() - burstStart);
    if (rest > 0) await wait(Math.ceil(rest));
    const elapsedMs = performance.now() - burstStart;
    await verifyReads("ledgerRead");
    const ms = (value) => Math.round(value * 100) / 100;
    const summary = (values = []) => {
      const sorted = values.toSorted((a, b) => a - b);
      const select = (ratio) => values.length ? ms(sorted[Math.ceil(ratio * sorted.length) - 1]) : null;
      return { count: values.length, p50Ms: select(0.5), p95Ms: select(0.95), maxMs: select(1) };
    };
    const routes = Object.fromEntries([...latencies].map(([label, values]) => [label, summary(values)]));
    const pacingSummary = summary(pacing);
    return {
      synthetic: true, node: process.version, sqlite: process.versions.sqlite, startedAt,
      households, sessions, seededAccounts: households, seedMs, targetRatePerSecond: rate, configuredSeconds: seconds,
      schedule: { elapsedMs: ms(elapsedMs), effectiveTasksPerSecond: ms(count * 1000 / elapsedMs), delay: pacingSummary },
      httpPeakOutstanding: timing.peak, dispatched: count, verified, replayVerified: replayed, routes,
      pass: !errors.length && timing.peak >= sessions && verified === count && replayed === Math.min(sessions, count) &&
        routes.ledgerRead.p95Ms <= 2000 && routes.planDispatch.p95Ms <= 5000 && pacingSummary.p95Ms <= 1000 / rate,
      errors,
    };
  } finally {
    store?.close();
    if (server?.listening) {
      server.close();
      await once(server, "close");
    }
    await rm(directory, { recursive: true, force: true });
  }
}
