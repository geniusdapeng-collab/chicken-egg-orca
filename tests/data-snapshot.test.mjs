import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createSnapshot, restoreSnapshot } from "../scripts/data-snapshot.mjs";
import { createProduct } from "../src/product-server.mjs";

const clock = () => new Date("2026-12-01T02:00:00Z");
const testProfile = { name: "恢复演练员", email: "restore-test@example.test", password: "synthetic restore password", adult: true };

async function app(directory) {
  const database = { product: join(directory, "product.sqlite"), finance: join(directory, "finance.sqlite") };
  const { server } = createProduct({ database, clock, allowRegistration: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  return {
    async close() { if (server.listening) { server.close(); await once(server, "close"); } },
    async api(path, body, key = randomUUID()) {
      const response = await fetch(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} :
          { "Content-Type": "application/json", "Idempotency-Key": key }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
      return { status: response.status, data: await response.json() };
    },
  };
}

test("a stopped SQLite pair restores signed-in identity, the ledger and an idempotent receipt into a new directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "chicken-egg-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const snapshot = join(root, "snapshot");
  const recovered = join(root, "recovered");
  const running = await app(source);
  let account;
  let draft;
  let confirmation;
  let receipt;
  try {
    assert.equal((await running.api("/v1/auth/register", testProfile)).status, 201);
    assert.equal((await running.api("/v1/households", { householdName: "恢复合成家庭" })).status, 201);
    account = (await running.api("/v1/accounts", { name: "日用账户", openingMinor: 420000, asOf: "2026-12-01" })).data;
    draft = (await running.api("/v1/drafts", { kind: "expense", accountId: account.id, amountMinor: 10000,
      date: "2026-12-01", description: "恢复合成支出", sourceKey: "restore-test-receipt" })).data;
    confirmation = { version: draft.version, confirmDigest: draft.confirmDigest };
    const result = await running.api(`/v1/drafts/${draft.id}/confirm`, confirmation, "restore-confirm-key");
    assert.equal(result.status, 200);
    receipt = result.data.receiptId;
  } finally { await running.close(); }

  await assert.rejects(createSnapshot(source, snapshot), /停止使用来源目录/);
  const locker = new DatabaseSync(join(source, "finance.sqlite"));
  try {
    locker.exec("BEGIN IMMEDIATE");
    await assert.rejects(createSnapshot(source, snapshot, { sourceStopped: true }), /locked/);
    assert.deepEqual(await readdir(root), ["source"]);
  } finally { locker.close(); }

  const saved = await createSnapshot(source, snapshot, { sourceStopped: true });
  assert.deepEqual(saved.files.map(({ name }) => name), ["product.sqlite", "finance.sqlite"]);
  assert.deepEqual((await readdir(snapshot)).sort(), ["finance.sqlite", "product.sqlite", "snapshot.json"]);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o700);
  assert.equal((await stat(join(snapshot, "product.sqlite"))).mode & 0o777, 0o600);
  await assert.rejects(createSnapshot(source, snapshot, { sourceStopped: true }), /目标已经存在/);
  const restored = await restoreSnapshot(snapshot, recovered);
  assert.deepEqual(restored.files, saved.files);
  await assert.rejects(restoreSnapshot(snapshot, recovered), /目标已经存在/);
  await assert.rejects(restoreSnapshot(snapshot, join(snapshot, "nested")), /互不包含/);

  const restarted = await app(recovered);
  try {
    assert.equal((await restarted.api("/v1/home")).status, 401);
    assert.equal((await restarted.api("/v1/auth/login", testProfile)).status, 200);
    const read = await restarted.api("/v1/home");
    assert.deepEqual(read.data.accounts.map(({ id }) => id), [account.id]);
    assert.equal(read.data.totalAvailableMinor, 410000);
    assert.equal((await restarted.api(`/v1/drafts/${draft.id}/confirm`, confirmation, "restore-confirm-key")).data.receiptId, receipt);
    assert.deepEqual((await restarted.api("/v1/transactions")).data.transactions.map(({ id }) => id), [receipt]);
  } finally { await restarted.close(); }

  await appendFile(join(snapshot, "finance.sqlite"), "corrupt snapshot bytes");
  await assert.rejects(restoreSnapshot(snapshot, join(root, "corrupt-result")), /字节数或 SHA-256/);
  assert.deepEqual((await readdir(root)).sort(), ["recovered", "snapshot", "source"]);
});
