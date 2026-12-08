import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createArtifacts } from "../src/service/artifacts.mjs";
import { statementByteLimit } from "../src/service/intake.mjs";
import { Store } from "../src/service/store.mjs";

const payloadNamespace = "private-artifact-payloads";
const start = Date.parse("2026-12-01T13:00:00.000Z");
const key = Buffer.alloc(32, 124);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/1l90ToAAAAASUVORK5CYII=", "base64");
const sample = Buffer.from("date,amount,kind,description,source_id\n2026-12-01,100,expense,用户专用合成账单,source-one\n");
const statement = (overrides = {}) => ({
  kind: "statement", mime: "text/csv", consent: true, retentionDays: 1, content: sample.toString("base64"), ...overrides,
});
const screenshot = (overrides = {}) => ({ kind: "image", mime: "image/png", consent: true, content: png.toString("base64"), ...overrides });

function code(expected, status) {
  return (error) => error.code === expected && error.status === status;
}

function fixture(t, options = {}) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let instant = start;
  const service = createArtifacts({ store, encryptionKey: key, clock: () => new Date(instant), ...options });
  return { store, service, advance: (ms) => { instant += ms; } };
}

function wavData(samples) {
  const result = Buffer.alloc(44 + 2 * samples);
  result.write("RIFF", 0, "ascii");
  result.writeUInt32LE(result.length - 8, 4);
  result.write("WAVEfmt ", 8, "ascii");
  result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20);
  result.writeUInt16LE(1, 22);
  result.writeUInt32LE(8000, 24);
  result.writeUInt32LE(16000, 28);
  result.writeUInt16LE(2, 32);
  result.writeUInt16LE(16, 34);
  result.write("data", 36, "ascii");
  result.writeUInt32LE(result.length - 44, 40);
  return result;
}

test("keeps encrypted originals private across a store restart and returns attachment metadata only", (t) => {
  const root = mkdtempSync(join(tmpdir(), "chicken-artifacts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "workspace");
  mkdirSync(directory, { mode: 0o700 });
  const file = join(directory, "product.sqlite");
  const clock = () => new Date(start);
  let store = new Store(file);
  let svc = createArtifacts({ store, encryptionKey: key, clock });
  const artifact = svc.create("owner", statement(), "statement-request");
  const ticket = svc.issueDownload("owner", artifact.id);
  assert.equal(artifact.state, "available");
  assert.equal(artifact.expiresAt, "2026-12-02T13:00:00.000Z");
  assert.deepEqual(Object.keys(artifact).sort(), ["accountId", "byteLength", "createdAt", "expiresAt", "formatVersion", "id", "kind", "mime", "state"]);
  const encrypted = store.get(payloadNamespace, "owner", artifact.id);
  assert.deepEqual(Object.keys(encrypted).sort(), ["ciphertext", "nonce", "tag"]);
  assert.notEqual(encrypted.ciphertext, sample.toString("base64"));
  store.close();

  const bytesOnDisk = readFileSync(file);
  assert.equal(bytesOnDisk.includes(sample), false);
  assert.equal(bytesOnDisk.includes(Buffer.from(sample.toString("base64"))), false);
  store = new Store(file);
  try {
    svc = createArtifacts({ store, encryptionKey: key, clock });
    const raw = svc.download("owner", artifact.id, ticket.token);
    assert.deepEqual(raw.bytes, sample);
    assert.equal(raw.filename, "receipt.csv");
    assert.deepEqual(svc.list("owner"), [artifact]);
    assert.deepEqual(svc.list("stranger"), []);
    assert.throws(() => svc.download("stranger", artifact.id, ticket.token), code("artifact_not_found", 404));
    assert.throws(() => svc.metadata("stranger", artifact.id), code("artifact_not_found", 404));
    assert.throws(() => svc.erase("stranger", artifact.id), code("artifact_not_found", 404));
  } finally {
    store.close();
  }
});

test("requires consent, distinguishes purposes, and rechecks current account authority", (t) => {
  const allowed = new Set();
  const { service } = fixture(t, { authorize: (actor, { accountId, purpose }) => allowed.has([actor, accountId, purpose].join(":")) });
  const bound = statement({ accountId: "account1" });
  assert.throws(() => service.create("owner", { ...bound, consent: false }, "denied-storage"), code("artifact_consent_required", 403));
  assert.throws(() => service.create("owner", bound, "not-granted"), code("artifact_not_found", 404));
  allowed.add("owner:account1:intake");
  const row = service.create("owner", bound, "allowed-intake");
  assert.deepEqual(service.readForIntake("owner", row.id).bytes, sample);
  assert.throws(() => service.issueDownload("owner", row.id), code("artifact_not_found", 404));
  assert.deepEqual(service.list("owner"), []);
  allowed.add("owner:account1:download");
  allowed.add("owner:account1:metadata");
  const ticket = service.issueDownload("owner", row.id);
  assert.equal(service.list("owner")[0].id, row.id);
  assert.deepEqual(service.download("owner", row.id, ticket.token).bytes, sample);
  allowed.clear();
  assert.throws(() => service.download("owner", row.id, ticket.token), code("artifact_not_found", 404));
  assert.throws(() => service.readForIntake("owner", row.id), code("artifact_not_found", 404));
  assert.throws(() => service.metadata("owner", row.id), code("artifact_not_found", 404));
  assert.deepEqual(service.list("owner"), []);
  assert.equal(service.erase("owner", row.id).state, "erased");
});

test("deduplicates exact originals and keeps old request IDs from recreating erased bytes", (t) => {
  const { service, store } = fixture(t, { maxOwnerItems: 2, maxOwnerBytes: 16_000_000, authorize: () => true });
  const first = service.create("owner", statement({ formatVersion: "csv-v1" }), "first-upload");
  assert.equal(service.create("owner", statement({ formatVersion: "csv-v1" }), "first-upload").id, first.id);
  assert.equal(service.create("owner", statement({ formatVersion: "csv-v1" }), "second-upload").id, first.id);
  assert.throws(() => service.create("owner", statement({ formatVersion: "csv-v1", retentionDays: 7 }), "first-upload"),
    code("different_request", 409));
  assert.throws(() => service.create("owner", statement({ formatVersion: "csv-v1", retentionDays: 7 }), "new-retention"),
    code("artifact_retention_conflict", 409));
  assert.throws(() => service.create("owner", statement({ formatVersion: "csv-v1", accountId: "another" }), "new-account"),
    code("artifact_scope_conflict", 409));
  const changedVersion = service.create("owner", statement({ formatVersion: "csv-v2" }), "new-version");
  assert.notEqual(changedVersion.id, first.id);
  const differentOwner = service.create("other", statement({ formatVersion: "csv-v1" }), "first-upload");
  assert.notEqual(differentOwner.id, first.id);
  assert.throws(() => service.create("owner", screenshot(), "third-upload"), code("artifact_quota", 429));
  assert.equal(service.erase("owner", first.id).state, "erased");
  assert.equal(service.erase("owner", first.id).state, "erased");
  assert.equal(store.get(payloadNamespace, "owner", first.id), undefined);
  assert.equal(service.create("owner", statement({ formatVersion: "csv-v1" }), "first-upload").state, "erased");
  assert.equal(store.get(payloadNamespace, "owner", first.id), undefined);
  const replacement = service.create("owner", statement({ formatVersion: "csv-v1" }), "fresh-after-erasure");
  assert.notEqual(replacement.id, first.id);
  assert.equal(service.eraseAll("owner", "statement").length, 2);
  assert.equal(service.eraseAll("owner", "statement").length, 0);
  assert.equal(service.list("other").length, 1);
  assert.throws(() => service.create("owner", screenshot()), code("invalid_idempotency_key", 422));
});

test("uses short-lived actor-bound download tokens and purges original bytes at expiry", (t) => {
  const { service, store, advance } = fixture(t);
  const artifact = service.create("owner", statement(), "scope-statement");
  const localImage = service.create("owner", screenshot(), "scope-screenshot");
  assert.equal(localImage.expiresAt, "2026-12-08T13:00:00.000Z");
  const token = service.issueDownload("owner", artifact.id).token;
  assert.throws(() => service.download("owner", localImage.id, token), code("artifact_download_token", 403));
  const forged = token.replace(/\.[^.]+$/, (signature) => "." + (signature[1] === "a" ? "b" : "a") + signature.slice(2));
  assert.throws(() => service.download("owner", artifact.id, forged), code("artifact_download_token", 403));
  advance(5 * 60_000);
  assert.throws(() => service.download("owner", artifact.id, token), code("artifact_download_token", 403));
  advance(86_400_000 - 5 * 60_000 - 1);
  assert.equal(service.issueDownload("owner", artifact.id).expiresAt, artifact.expiresAt);
  advance(1);
  assert.equal(service.metadata("owner", artifact.id).state, "expired");
  assert.throws(() => service.readForIntake("owner", artifact.id), code("artifact_gone", 410));
  assert.throws(() => service.issueDownload("owner", artifact.id), code("artifact_gone", 410));
  assert.deepEqual(service.sweepExpired({ limit: 1 }), { expired: 1 });
  assert.equal(store.get(payloadNamespace, "owner", artifact.id), undefined);
  assert.equal(service.metadata("owner", artifact.id).state, "expired");
  assert.equal(service.metadata("owner", localImage.id).state, "available");
  assert.deepEqual(service.sweepExpired({ limit: 1 }), { expired: 0 });
});

test("rejects corrupt types and over-limit media while accepting exact documented boundaries", (t) => {
  const { service } = fixture(t);
  const audio = (samples) => ({ kind: "audio", mime: "audio/wav", consent: true, content: wavData(samples).toString("base64") });
  assert.throws(() => createArtifacts({ store: {}, encryptionKey: Buffer.alloc(31) }), /32/);
  assert.throws(() => service.create("owner", statement({ retentionDays: undefined }), "no-retention"), code("artifact_retention", 422));
  assert.throws(() => service.create("owner", screenshot({ retentionDays: 8 }), "long-retention"), code("artifact_retention", 422));
  assert.throws(() => service.create("owner", screenshot({ mime: "image/svg+xml" }), "svg-evidence"), code("artifact_image", 422));
  assert.throws(() => service.create("owner", screenshot({ content: "////" }), "invalid-image"), code("artifact_image", 422));
  assert.throws(() => service.create("owner", statement({ content: Buffer.from([255]).toString("base64") }), "bad-statement"), code("artifact_encoding", 422));
  assert.equal(service.create("owner", audio(20 * 8_000), "exact-audio").byteLength, 44 + 2 * 20 * 8_000);
  assert.throws(() => service.create("owner", audio(20 * 8_000 + 1), "over-audio"), code("artifact_audio", 422));
  const exactImage = Buffer.alloc(10_000_000);
  png.copy(exactImage);
  assert.equal(service.create("owner", screenshot({ content: exactImage.toString("base64") }), "exact-image").byteLength, exactImage.length);
  assert.throws(() => service.create("owner", screenshot({ content: Buffer.concat([exactImage, Buffer.alloc(1)]).toString("base64") }),
    "over-image"), code("artifact_too_large", 413));
  const exactStatement = Buffer.alloc(statementByteLimit, 65);
  sample.copy(exactStatement);
  assert.equal(service.create("owner", statement({ content: exactStatement.toString("base64") }), "exact-statement").byteLength, statementByteLimit);
  assert.throws(() => service.create("owner", statement({ content: Buffer.concat([exactStatement, Buffer.alloc(1)]).toString("base64") }),
    "over-statement"), code("artifact_too_large", 413));
});

test("refuses payload substitution and rolls back a failed metadata write with its encrypted object", (t) => {
  const { store, service } = fixture(t);
  const first = service.create("owner", screenshot(), "first-ciphertext");
  const second = service.create("owner", screenshot({ formatVersion: "new-version" }), "second-ciphertext");
  store.put(payloadNamespace, "owner", second.id, store.get(payloadNamespace, "owner", first.id));
  assert.throws(() => service.readForIntake("owner", second.id), code("artifact_unavailable", 503));
  assert.deepEqual(service.readForIntake("owner", first.id).bytes, png);
  const proxy = new Proxy(store, {
    get(source, prop) {
      if (prop === "put") return (ns, owner, id, value) => {
        if (ns === "private-artifact-metadata") throw new Error("synthetic metadata write interruption");
        return source.put(ns, owner, id, value);
      };
      const member = source[prop];
      return typeof member === "function" ? member.bind(source) : member;
    },
  });
  const failing = createArtifacts({ store: proxy, encryptionKey: key, clock: () => new Date(start) });
  assert.throws(() => failing.create("waiting-user", statement(), "retryable-upload"), /synthetic metadata write interruption/);
  assert.deepEqual(store.list(payloadNamespace, "waiting-user"), []);
  assert.deepEqual(store.list("requests", "waiting-user"), []);
  assert.equal(service.create("waiting-user", statement(), "retryable-upload").state, "available");
});
