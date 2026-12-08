import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { createAccountingJobs } from "../src/service/accounting-jobs.mjs";
import { Store, digest } from "../src/service/store.mjs";
import { createSure } from "../src/service/sure.mjs";

const owner = "home-owner";
const guest = "home-guest";
const day = "2026-12-01";
const syntheticKey = "only-for-fake-local-tests";
const syntheticGuestKey = "another-fake-local-test-key";
const encryptionKey = Buffer.alloc(32, 43).toString("base64");
const allAccounts = ["sure-local-a", "sure-local-b"].map((id) => ({ id, name: "合成账户", currency: "CNY",
  cash_balance_cents: 420000, balance_cents: 420000, account_type: "depository" }));
const code = (expected) => (error) => error.code === expected;

function backend() {
  const remote = {
    posts: [], listCalls: [], detailCalls: [], rows: new Map(), forceTwoPages: false,
    async request(url, options) {
      assert.equal(url.origin, "https://sure.synthetic.test");
      const credential = options.headers["X-Api-Key"];
      assert.ok([syntheticKey, syntheticGuestKey].includes(credential));
      if (url.pathname === "/api/v1/accounts") return Response.json({ accounts: allAccounts });
      if (url.pathname === "/api/v1/transactions" && options.method === "POST") {
        const { transaction } = JSON.parse(options.body);
        remote.posts.push(transaction);
        const matching = [...remote.rows.values()].find((row) =>
          row.account.id === transaction.account_id && row.external_id === transaction.external_id);
        const id = "transaction-" + (remote.rows.size + 1);
        const receipt = matching ?? {
          id, entry_id: "entry-" + id, account: { id: transaction.account_id }, currency: transaction.currency, date: transaction.date,
          name: transaction.name, source: transaction.source, external_id: transaction.external_id,
          signed_amount_cents: (transaction.nature === "expense" ? -1 : 1) * Math.round(100 * Number(transaction.amount)),
        };
        remote.rows.set(receipt.id, receipt);
        await remote.afterPost?.(receipt);
        return Response.json(receipt, { status: matching ? 200 : 201 });
      }
      if (url.pathname === "/api/v1/transactions") {
        const page = Number(url.searchParams.get("page"));
        remote.listCalls.push(page);
        const accountId = url.searchParams.get("account_id");
        assert.equal(url.searchParams.get("start_date"), day);
        assert.equal(url.searchParams.get("end_date"), day);
        await remote.afterList?.();
        const matched = [...remote.rows.values()].filter((row) => row.account.id === accountId);
        const transactions = remote.forceTwoPages && page === 1 ? [] : matched;
        return Response.json({ transactions, pagination: { total_pages: remote.forceTwoPages ? 2 : 1 } });
      }
      const detail = /^\/api\/v1\/transactions\/([\w-]+)$/u.exec(url.pathname)?.[1];
      if (detail) {
        remote.detailCalls.push(detail);
        if (remote.detailOverride) return remote.detailOverride(detail, credential);
        const row = remote.rows.get(detail);
        return Response.json(row ?? {}, { status: row ? 200 : 404 });
      }
      throw new Error("测试未定义的原账路径: " + url.pathname);
    },
  };
  return remote;
}

async function fixture(t, { actor = owner, maxAttempts = 6, forceTwoPages = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "egg-sure-tasks-"));
  let point = Date.parse("2026-12-01T01:00:00Z");
  const clock = () => new Date(point);
  const opened = new Set();
  const options = { enabled: true, clock, maxAttempts, retryMs: 50 };
  const remote = backend();
  remote.forceTwoPages = forceTwoPages;
  function open() {
    const finance = new FinanceService({ filename: join(dir, "fin.sqlite"), clock });
    const store = new Store(join(dir, "app.sqlite"));
    const sure = createSure(store, {
      origin: "https://sure.synthetic.test", encryptionKey, clock: () => clock().valueOf(), writeEnabled: true, request: remote.request,
    });
    const jobs = createAccountingJobs({ store, finance, sure, ...options });
    const handles = { finance, store, sure, jobs, close() {
      if (!opened.delete(handles)) return;
      finance.close();
      store.close();
    } };
    opened.add(handles);
    return handles;
  }
  t.after(() => {
    for (const handle of opened) handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const first = open();
  first.finance.bootstrap({ userId: owner });
  const cash = first.finance.createAccount(owner, { name: "Synthetic Connected", openingMinor: 420000, asOf: day,
    source: "sure", externalAccountId: allAccounts[0].id });
  let grant = null;
  if (actor !== owner) {
    first.finance.addMember(owner, { userId: guest });
    grant = first.finance.grantAccount(owner, { userId: guest, accountId: cash.id, permissions: ["write"] });
  }
  await first.sure.connect(actor, { apiKey: syntheticKey });
  await first.sure.bindAccount(actor, { localAccountId: cash.id, sureAccountId: allAccounts[0].id });
  const input = (overrides = {}) => {
    const draft = first.finance.createDraft(actor, {
      kind: "expense", accountId: cash.id, date: day, description: "合成支出", amountMinor: 10000,
      ...overrides,
    });
    return { draftId: draft.id, version: draft.version, confirmDigest: draft.confirmDigest, key: "request-" + draft.id };
  };
  function queueWith(finance) {
    return createAccountingJobs({ store: first.store, finance, sure: first.sure, ...options });
  }
  return { first, actor, grant, input, open, queueWith, remote, cash, advance(ms) { point += ms; } };
}

test("acceptance freezes amount before dispatch. Response loss and disk restart preserve one remote and local receipt", async (t) => {
  const { first, open, advance, remote, input } = await fixture(t, { forceTwoPages: true });
  const confirm = input({ sourceKey: "stable-source" });
  const accepted = first.jobs.submit(owner, confirm);
  assert.equal(accepted.state, "queued");
  assert.equal(accepted.status_url, "/v1/tasks/" + accepted.id);
  assert.equal(first.jobs.submit(owner, confirm).id, accepted.id);
  assert.equal(first.jobs.submit(owner, { ...confirm, key: "second-browser-key" }).id, accepted.id);
  assert.throws(() => first.jobs.submit(owner, { ...confirm, confirmDigest: "a".repeat(64) }), code("idempotency_conflict"));
  assert.throws(() => first.jobs.submit(owner, { ...confirm, key: "third-browser-key", version: 2 }), code("idempotency_conflict"));
  assert.throws(() => first.jobs.read(guest, accepted.id), code("accounting_job_missing"));
  assert.equal(first.jobs.hasRequest(owner, confirm.key), true);
  assert.equal(first.jobs.hasRequest(guest, confirm.key), false);
  assert.equal(first.jobs.has(owner, accepted.id), true);
  assert.equal(first.jobs.has(guest, accepted.id), false);
  assert.equal(first.finance.getDraft(owner, confirm).status, "prepared");
  assert.throws(() => first.finance.updateDraft(owner, { ...confirm, changes: { amountMinor: 9600 } }), code("draft_frozen"));
  assert.equal(remote.posts.length, 0);
  assert.equal(first.finance.dashboard(owner).totalAvailableMinor, 420000);

  remote.afterPost = () => { throw new Error("network reply lost after remote committed"); };
  assert.deepEqual(await first.jobs.tick(), { claimed: 1, posted: 0, unresolved: [{
    id: accepted.id, state: "reconciling", reason: "upstream_or_storage_temporarily_unavailable",
  }] });
  const unknown = first.jobs.read(owner, accepted.id);
  assert.equal(unknown.outcomeUnknown, true);
  assert.equal(unknown.receiptId, undefined);
  assert.equal(remote.rows.size, 1);
  assert.equal(first.finance.dashboard(owner).totalAvailableMinor, 420000);
  first.close();

  const second = open();
  assert.equal((await second.jobs.tick()).claimed, 0);
  advance(100);
  assert.deepEqual(await second.jobs.tick(), { claimed: 1, posted: 1, unresolved: [] });
  const posted = second.jobs.read(owner, accepted.id);
  assert.equal(posted.state, "posted");
  assert.equal(posted.balanceStatus, "awaiting_verification");
  assert.equal(posted.upstreamReceipt, "transaction-1");
  assert.equal(posted.outcomeUnknown, false);
  assert.equal(second.jobs.submit(owner, confirm).receiptId, posted.receiptId);
  assert.equal(second.finance.getTransaction(owner, { receiptId: posted.receiptId }).remoteReceipt.entryId, "entry-transaction-1");
  assert.equal(second.finance.dashboard(owner).totalAvailableMinor, 410000);
  assert.equal(second.finance.listTransactions(owner).transactions.length, 1);
  assert.equal(remote.posts.length, 1);
  assert.deepEqual(remote.listCalls, [1, 2, 1, 2]);
  assert.deepEqual(remote.detailCalls, ["transaction-1"]);
  assert.equal((await second.jobs.tick()).claimed, 0);

  const firstPage = second.jobs.events(owner, accepted.id, { limit: 2 });
  assert.deepEqual(firstPage.events.map(({ kind }) => kind), ["queued", "confirmation_frozen"]);
  assert.equal(firstPage.hasMore, true);
  const later = second.jobs.events(owner, accepted.id, { after: String(firstPage.cursor) });
  assert.equal(later.events.at(-1).state, "posted");
  assert.equal(later.hasMore, false);
  assert.throws(() => second.jobs.events(owner, accepted.id, { after: "-1" }), code("invalid_task_cursor"));
  assert.equal(JSON.stringify(later).includes("合成支出"), false);
  assert.equal(JSON.stringify(later).includes("transaction-1"), false);
});

test("durable intent resumes when product storage accepted before the finance freeze", async (t) => {
  const { first, open, input, queueWith, remote } = await fixture(t);
  const confirm = input();
  const original = first.finance;
  const hooked = new Proxy(original, { get(target, property) {
    if (property === "prepareConfirmation") return () => { throw new Error("simulated crash before freeze"); };
    const method = target[property];
    return typeof method === "function" ? method.bind(target) : method;
  } });
  const accepted = queueWith(hooked).submit(owner, confirm);
  assert.equal(accepted.state, "queued");
  assert.equal(first.finance.getDraft(owner, confirm).status, "draft");
  assert.equal(first.finance.listTransactions(owner).transactions.length, 0);
  first.close();

  const worker = open();
  assert.equal((await worker.jobs.tick()).posted, 1);
  assert.equal(worker.jobs.read(owner, accepted.id).state, "posted");
  assert.equal(remote.posts.length, 1);
});

test("authorization revoked during Sure page read halts new POST and hides details", async (t) => {
  const { first, input, grant, remote } = await fixture(t, { actor: guest });
  const confirm = input();
  const accepted = first.jobs.submit(guest, confirm);
  remote.afterList = () => {
    first.finance.revokeAccount(owner, { grantId: grant.id, version: grant.version });
  };
  assert.equal((await first.jobs.tick()).unresolved[0].state, "blocked_authorization");
  const restricted = first.jobs.read(guest, accepted.id);
  assert.equal(restricted.state, "blocked_authorization");
  assert.equal(restricted.draftId, undefined);
  assert.equal(restricted.receiptId, undefined);
  assert.equal(restricted.outcomeUnknown, false);
  assert.equal(first.jobs.submit(guest, confirm).id, accepted.id);
  assert.deepEqual(first.jobs.events(guest, accepted.id).events.map(({ kind }) => kind), ["access_restricted"]);
  assert.equal(remote.listCalls.length, 1);
  assert.equal(remote.posts.length, 0);
  assert.equal(first.finance.listTransactions(owner).transactions.length, 0);
});

test("replaced authorization version requires renewed confirmation rather than reviving the old mandate", async (t) => {
  const { first, input, grant, remote, cash } = await fixture(t, { actor: guest });
  const accepted = first.jobs.submit(guest, input());
  first.finance.revokeAccount(owner, { grantId: grant.id, version: grant.version });
  first.finance.grantAccount(owner, { userId: guest, accountId: cash.id, permissions: ["write"], version: grant.version + 1 });
  assert.equal((await first.jobs.tick()).unresolved[0].state, "blocked_authorization");
  assert.equal(first.jobs.read(guest, accepted.id).state, "blocked_authorization");
  assert.equal(remote.listCalls.length, 0);
  assert.equal(remote.posts.length, 0);
});

test("changing remote binding while scanning or after uncertain write never creates a second source", async (t) => {
  const { first, input, remote, cash, advance } = await fixture(t, { actor: guest });
  const firstJob = first.jobs.submit(guest, input());
  remote.afterList = () => first.sure.bindAccount(guest, { localAccountId: cash.id, sureAccountId: allAccounts[1].id });
  assert.equal((await first.jobs.tick()).unresolved[0].state, "blocked_authorization");
  assert.equal(first.jobs.read(guest, firstJob.id).outcomeUnknown, false);
  assert.equal(remote.posts.length, 0);

  remote.afterList = undefined;
  await first.sure.bindAccount(guest, { localAccountId: cash.id, sureAccountId: allAccounts[0].id });
  const secondJob = first.jobs.submit(guest, input());
  remote.afterPost = () => { throw new Error("upstream wrote but reply lost"); };
  assert.equal((await first.jobs.tick()).unresolved[0].state, "reconciling");
  assert.equal(remote.posts.length, 1);
  assert.equal(first.jobs.read(guest, secondJob.id).outcomeUnknown, true);
  await first.sure.bindAccount(guest, { localAccountId: cash.id, sureAccountId: allAccounts[1].id });
  advance(100);
  assert.equal((await first.jobs.tick()).unresolved[0].state, "blocked_authorization");
  assert.equal(first.jobs.read(guest, secondJob.id).outcomeUnknown, true);
  assert.equal(remote.posts.length, 1);
  assert.equal(first.finance.listTransactions(owner).transactions.length, 0);
});

test("a restarted worker takes an expired lease and an old delayed response cannot replace its receipt", async (t) => {
  const { first, open, remote, input, advance } = await fixture(t);
  const accepted = first.jobs.submit(owner, input());
  const wrote = Promise.withResolvers();
  const release = Promise.withResolvers();
  remote.afterPost = async () => { wrote.resolve(); await release.promise; };
  const old = first.jobs.tick();
  await wrote.promise;
  assert.equal((await first.jobs.tick()).claimed, 0);
  advance(92_000);
  const restarted = open();
  const winner = restarted.jobs.tick();
  try {
    assert.equal((await winner).posted, 1);
  } finally {
    release.resolve();
  }
  assert.equal((await old).unresolved[0].state, "lease_replaced");
  const posted = restarted.jobs.read(owner, accepted.id);
  assert.equal(posted.state, "posted");
  assert.equal(posted.attempt, 2);
  assert.equal(restarted.finance.listTransactions(owner).transactions.length, 1);
  assert.equal(remote.posts.length, 1);
});

test("a known remote ID is read directly on retry and conflicting details require human review", async (t) => {
  const { first, open, remote, input, advance } = await fixture(t);
  const accepted = first.jobs.submit(owner, input());
  remote.detailOverride = () => Response.json({}, { status: 503 });
  assert.equal((await first.jobs.tick()).unresolved[0].state, "reconciling");
  assert.equal(remote.posts.length, 1);
  assert.equal(first.jobs.read(owner, accepted.id).outcomeUnknown, true);
  first.close();

  const restarted = open();
  remote.detailOverride = (id) => Response.json({ ...remote.rows.get(id), signed_amount_cents: -555 });
  advance(100);
  const result = await restarted.jobs.tick();
  assert.equal(result.unresolved[0].reason, "sure_receipt_conflict");
  assert.equal(result.unresolved[0].state, "needs_review");
  assert.deepEqual(remote.detailCalls, ["transaction-1", "transaction-1"]);
  assert.deepEqual(remote.listCalls, [1]);
  advance(5000);
  assert.equal((await restarted.jobs.tick()).claimed, 0);
  assert.equal(remote.posts.length, 1);
  assert.equal(restarted.finance.listTransactions(owner).transactions.length, 0);
});

test("read-only reconciliation and disabled config do not initiate a write, bounded attempts retain uncertainty", async (t) => {
  const { first, input, remote, advance } = await fixture(t, { maxAttempts: 2 });
  const confirm = input();
  const drafts = first.finance.getDraft(owner, confirm);
  const source = { ...drafts.fields, id: drafts.id, sourceKey: "read-only-source" };
  assert.equal(await first.sure.writeConfirmed(owner, source, { readOnly: true, beforeWrite() { assert.fail("read only"); } }), null);
  assert.equal(remote.posts.length, 0);

  const disabled = createAccountingJobs({ store: first.store, finance: first.finance, sure: first.sure });
  assert.equal(disabled.enabled, false);
  assert.throws(() => disabled.submit(owner, confirm), code("accounting_jobs_disabled"));
  assert.deepEqual(await disabled.tick(), { claimed: 0, posted: 0, unresolved: [] });

  const accepted = first.jobs.submit(owner, confirm);
  assert.equal(disabled.has(owner, accepted.id), true);
  assert.equal(disabled.hasRequest(owner, confirm.key), true);
  assert.equal(disabled.forDraft(owner, confirm.draftId).id, accepted.id);
  assert.equal(disabled.readRequest(owner, confirm).id, accepted.id);
  assert.equal(disabled.readDraftConfirmation(owner, { ...confirm, key: "fresh-confirmation-key" }).id, accepted.id);
  assert.throws(() => disabled.readRequest(owner, { ...confirm, confirmDigest: "0".repeat(64) }), code("idempotency_conflict"));
  assert.throws(() => disabled.readDraftConfirmation(owner, { ...confirm, key: "fresh-confirmation-key",
    confirmDigest: "0".repeat(64) }), code("idempotency_conflict"));
  assert.equal(disabled.has(guest, accepted.id), false);
  assert.equal(disabled.forDraft(guest, confirm.draftId), null);
  assert.throws(() => disabled.submit(owner, confirm), code("accounting_jobs_disabled"));
  remote.afterPost = () => { throw new Error("ambiguous time out"); };
  await first.jobs.tick();
  advance(100);
  remote.afterList = () => { throw new Error("continuing outage"); };
  assert.equal((await first.jobs.tick()).unresolved[0].reason, "retry_limit_reached");
  const last = first.jobs.read(owner, accepted.id);
  assert.equal(last.outcomeUnknown, true);
  assert.equal(last.state, "needs_review");
  assert.equal(last.attempt, 2);
  advance(5000);
  assert.deepEqual(await first.jobs.tick(), { claimed: 0, posted: 0, unresolved: [] });
  assert.equal(remote.posts.length, 1);
});

test("two actors share the upstream source lease, and each credential must read back its own authorized receipt", async (t) => {
  const { first, input, cash, remote } = await fixture(t, { actor: guest });
  await first.sure.connect(owner, { apiKey: syntheticKey });
  await first.sure.bindAccount(owner, { localAccountId: cash.id, sureAccountId: allAccounts[0].id });
  await first.sure.connect(guest, { apiKey: syntheticGuestKey });
  const confirm = input({ sourceKey: "shared-origin" });
  const draft = first.finance.getDraft(guest, confirm);
  const upstreamInput = { ...draft.fields, id: draft.id };
  const wrote = Promise.withResolvers();
  const release = Promise.withResolvers();
  remote.afterPost = async () => { wrote.resolve(); await release.promise; };
  const firstWrite = first.sure.writeConfirmed(owner, upstreamInput);
  await wrote.promise;
  try {
    await assert.rejects(first.sure.writeConfirmed(guest, upstreamInput), code("sure_pending"));
    await assert.rejects(first.sure.writeConfirmed(guest, { ...upstreamInput, amountMinor: 10001 }), code("sure_payload_changed"));
    assert.equal(remote.listCalls.length, 1);
    assert.equal(remote.detailCalls.length, 0);
  } finally {
    release.resolve();
  }
  const ownerReceipt = await firstWrite;
  assert.equal(ownerReceipt.externalId, digest({ account: allAccounts[0].id, sourceKey: "shared-origin" }));
  remote.detailOverride = (id, credential) =>
    Response.json(credential === syntheticGuestKey ? {} : remote.rows.get(id), { status: credential === syntheticGuestKey ? 403 : 200 });
  await assert.rejects(first.sure.writeConfirmed(guest, upstreamInput), code("sure_permission"));
  remote.detailOverride = undefined;
  const guestReceipt = await first.sure.writeConfirmed(guest, upstreamInput);
  assert.equal(guestReceipt.id, ownerReceipt.id);
  assert.deepEqual(remote.detailCalls, [ownerReceipt.id, ownerReceipt.id]);
  assert.equal(remote.posts.length, 1);
});

test("two members confirming the same stable source post one upstream and one local receipt", async (t) => {
  const { first, input, cash, remote } = await fixture(t, { actor: guest });
  await first.sure.connect(owner, { apiKey: syntheticKey });
  await first.sure.bindAccount(owner, { localAccountId: cash.id, sureAccountId: allAccounts[0].id });
  const guestInput = input({ sourceKey: "same-family-statement-line" });
  const original = first.finance.getDraft(guest, guestInput);
  const ownerDraft = first.finance.createDraft(owner, original.fields);
  const ownerInput = { draftId: ownerDraft.id, version: ownerDraft.version, confirmDigest: ownerDraft.confirmDigest,
    key: "owner-shared-confirmation" };
  const firstTask = first.jobs.submit(owner, ownerInput);
  const secondTask = first.jobs.submit(guest, guestInput);
  assert.deepEqual(await first.jobs.tick(), { claimed: 2, posted: 2, unresolved: [] });
  const ownerResult = first.jobs.read(owner, firstTask.id);
  const guestResult = first.jobs.read(guest, secondTask.id);
  assert.equal(ownerResult.receiptId, guestResult.receiptId);
  assert.equal(first.finance.listTransactions(owner).transactions.length, 1);
  assert.equal(remote.posts.length, 1);
});

test("a different authorized actor adopts an uncertain legacy source without changing its external ID", async (t) => {
  const { first, input, cash, remote, advance } = await fixture(t, { actor: guest });
  await first.sure.connect(owner, { apiKey: syntheticKey });
  await first.sure.bindAccount(owner, { localAccountId: cash.id, sureAccountId: allAccounts[0].id });
  const confirm = input({ sourceKey: "legacy-statement-source" });
  const local = first.finance.getDraft(guest, confirm);
  const source = { ...local.fields, id: local.id };
  const externalId = digest({ user: owner, account: allAccounts[0].id, sourceKey: source.sourceKey });
  const fingerprint = digest({ account_id: allAccounts[0].id, date: day, amount: "100.00", minor: 10000, name: source.description,
    currency: "CNY", source: "chicken_egg", external_id: externalId, nature: "expense" });
  first.store.put("sure-outbox", owner, externalId, { id: externalId, fingerprint, generation: 5, state: "reconciling",
    leaseUntil: Date.parse("2026-12-01T01:00:45Z") });
  const row = { id: "legacy-transaction", entry_id: "legacy-entry", account: { id: allAccounts[0].id }, currency: "CNY", date: day,
    name: source.description, source: "chicken_egg", external_id: externalId, signed_amount_cents: -10000 };
  remote.rows.set(row.id, row);

  await assert.rejects(first.sure.writeConfirmed(guest, source), code("sure_pending"));
  assert.equal(remote.listCalls.length, 0);
  advance(46_000);
  const receipt = await first.sure.writeConfirmed(guest, source, { verifyDetail: true });
  assert.equal(receipt.externalId, externalId);
  assert.deepEqual(remote.listCalls, [1]);
  assert.deepEqual(remote.detailCalls, [row.id]);
  assert.equal((await first.sure.writeConfirmed(owner, source)).externalId, externalId);
  assert.equal(remote.posts.length, 0);

  const orphan = { ...source, sourceKey: "legacy-with-no-origin" };
  const unknown = digest({ user: "old-user", account: allAccounts[0].id, sourceKey: orphan.sourceKey });
  first.store.put("sure-outbox", "old-user", unknown, { id: unknown, generation: 1, state: "reconciling" });
  await assert.rejects(first.sure.writeConfirmed(guest, orphan), code("sure_receipt_conflict"));
  assert.deepEqual(remote.listCalls, [1]);
  assert.equal(remote.posts.length, 0);
});
