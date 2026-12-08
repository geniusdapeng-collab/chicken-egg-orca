import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createPublicProductEvidence } from "../src/service/public-product-evidence.mjs";

const products = [
  { id: "coffee-900", product: "合成咖啡机", model: "TEST-900", locales: ["zh-CN", "en-US"], topics: ["warranty", "maintenance"] },
  { id: "coffee-901", product: "合成咖啡机", model: "TEST-901", locales: ["zh-CN"], topics: ["warranty"] },
];
const sources = [
  { id: "manuals", publisher: "合成厂商", type: "manufacturer", origin: "https://manuals.example", pathPrefixes: ["/support/"] },
  { id: "authority", publisher: "合成公开机构", type: "regulator", origin: "https://authority.example", pathPrefixes: ["/public/"] },
  { id: "cases", publisher: "合成公共资料", type: "public-case", origin: "https://cases.example", pathPrefixes: ["/stories/"] },
];
const input = { productId: "coffee-900", topic: "warranty", locale: "zh-CN" };
const clock = () => new Date("2026-12-01T02:00:00Z");
const fact = (overrides = {}) => ({
  id: "record-one", ...input, sourceId: "manuals", title: "TEST-900 官方保修条款", url: "https://manuals.example/support/test-900",
  publishedOn: "2026-11-20", accessedAt: "2026-12-01T01:15:00Z", claim: "此地区保修期为一年。",
  conditions: "中国大陆普通零售版，按公开条款起算", comparison: { key: "warranty-duration", value: "一年" },
  ...overrides,
});
const make = (options = {}) => createPublicProductEvidence({ products, sources, clock, ...options });

test("closed selection never invokes public tooling for raw, private or unapproved inputs", async () => {
  let outbound = 0;
  const service = make({ provider: async () => { ++outbound; return []; }, verifyLink: async () => { throw Error("no verifier call expected"); } });
  const invalid = [
    { ...input, accountId: "private" }, { ...input, balanceMinor: 123 }, { ...input, actor: "family" },
    { ...input, description: "合成家庭说明" }, { ...input, attachmentUrl: "https://manuals.example/orders/a?token=b" },
    { ...input, model: "我的订单 2026-01" }, { ...input, topic: "查询我的家庭" }, { ...input, productId: "same family memo" },
  ];
  for (const fields of invalid) await assert.rejects(service.lookup(fields), { status: 422, code: "invalid_public_query" });
  for (const fields of [{ ...input, productId: "unapproved" }, { ...input, topic: "returns" }, { ...input, locale: "en-CA" }]) {
    assert.equal((await service.lookup(fields)).reason, "not-catalogued");
  }
  assert.equal(outbound, 0);
  assert.deepEqual(service.list()[0], { id: "coffee-900", product: "合成咖啡机", model: "TEST-900", locales: ["zh-CN", "en-US"],
    topics: [{ id: "warranty", label: "保修条款" }, { id: "maintenance", label: "清洁维护" }] });
});

test("defaults are empty and eligible evidence stays exact on model, region, topic and time", async () => {
  assert.deepEqual(createPublicProductEvidence().list(), []);
  assert.equal((await createPublicProductEvidence().lookup(input)).status, "unavailable");
  const service = make({ facts: [
    fact(),
    fact({ id: "other-model", productId: "coffee-901", url: "https://manuals.example/support/test-901" }),
    fact({ id: "other-region", locale: "en-US", url: "https://manuals.example/support/test-900-us" }),
    fact({ id: "other-topic", topic: "maintenance", url: "https://manuals.example/support/test-900-maintenance" }),
    fact({ id: "too-old", accessedAt: "2026-08-01T01:00:00Z", publishedOn: null, url: "https://manuals.example/support/old" }),
    fact({ id: "future", accessedAt: "2026-12-01T03:00:00Z", url: "https://manuals.example/support/future" }),
  ] });
  const result = await service.lookup(input);
  assert.equal(result.checkedAt, "2026-12-01T02:00:00.000Z");
  assert.equal(result.status, "ready");
  assert.deepEqual(result.evidence.map(({ id }) => id), ["record-one"]);
  const [card] = result.evidence;
  assert.equal(card.model, "TEST-900");
  assert.equal(card.grade, "manufacturer");
  assert.equal(card.publisher, "合成厂商");
  assert.equal(card.title, "TEST-900 官方保修条款");
  assert.equal(card.claim, "此地区保修期为一年。");
  assert.equal(card.accessedAt, "2026-12-01T01:15:00.000Z");
  assert.equal(card.publishedOn, "2026-11-20");
  assert.equal(card.use, "exact-model");
  assert.ok((await service.lookup({ ...input, productId: "coffee-901" })).evidence.every(({ model }) => model === "TEST-901"));
});

test("competing sources expose their actual conditions, deduplicate URLs and return at most two cards", async () => {
  const regulator = fact({ id: "other-source", sourceId: "authority", url: "https://authority.example/public/test-900",
    publishedOn: null, accessedAt: "2026-11-30T01:00:00Z", conditions: "中国大陆企业专供版", comparison: { key: "warranty-duration", value: "两年" } });
  const publicCase = fact({ id: "case-experience", sourceId: "cases", url: "https://cases.example/stories/test-900",
    accessedAt: "2026-12-01T01:50:00Z", comparison: { key: "warranty-duration", value: "三年" } });
  const duplicate = fact({ id: "duplicate", accessedAt: "2026-11-30T03:00:00Z" });
  const result = await make({ facts: [fact(), regulator, publicCase, duplicate] }).lookup(input);
  assert.deepEqual(result.evidence.map(({ id }) => id), ["record-one", "other-source"]);
  assert.equal(result.evidence[1].publishedOn, null);
  assert.equal(result.comparison.status, "different-conditions");
  const conflicting = await make({ facts: [fact(), { ...regulator, conditions: fact().conditions }] }).lookup(input);
  assert.equal(conflicting.comparison.status, "conflicting-sources");
  const question = await make({ facts: [fact(), publicCase] }).lookup(input);
  assert.equal(question.evidence[1].use, "question-only");
  assert.equal(question.comparison.status, "different-conditions");
});

test("rejects unapproved sources, hidden parts of URLs and normalized path traversal", async () => {
  for (const url of [
    "http://manuals.example/support/public",
    "https://manuals.example.evil/support/public",
    "https://other.example/support/public",
    "https://manuals.example@other.example/support/public",
    "https://manuals.example/support-else/public",
    "https://manuals.example/support/public?order=secret",
    "https://manuals.example/support/public#private",
    "https://manuals.example/support/../account",
    "https://manuals.example/support/%2E%2E/account",
    "https://manuals.example/support//public",
  ]) assert.throws(() => make({ facts: [fact({ url })] }), { code: "invalid_public_fact_scope" });
  assert.throws(() => make({ sources: [{ ...sources[0], origin: "https://192.168.0.1" }] }), { code: "invalid_public_source" });
  assert.throws(() => make({ sources: [{ ...sources[0], pathPrefixes: ["/"] }] }), { code: "invalid_public_source" });
  assert.throws(() => make({ facts: [fact({ accessedAt: "2026-02-30T18:00:00Z" })] }), { status: 422 });
  assert.throws(() => make({ facts: [fact({ publishedOn: "2026-12-02" })] }), { code: "invalid_public_fact_dates" });
});

test("optional provider only receives the registry projection, and its candidates need verified approved originals", async () => {
  const queries = [];
  const visits = [];
  const approved = fact({ id: "current", url: "https://manuals.example/support/current" });
  const redirected = fact({ id: "redirected", url: "https://manuals.example/support/redirected" });
  const broken = fact({ id: "broken", url: "https://manuals.example/support/broken" });
  const notRequested = fact({ id: "wrong-model", productId: "coffee-901", url: "https://manuals.example/support/wrong-model" });
  const ignored = fact({ id: "unsafe", url: "https://manuals.example/support/unsafe?private=order" });
  const service = make({
    provider: async (query, { signal }) => {
      queries.push(query);
      assert.ok(Object.isFrozen(query));
      assert.equal(signal.aborted, false);
      return [approved, redirected, broken, notRequested, ignored];
    },
    verifyLink: async (url) => {
      visits.push(url);
      if (url === redirected.url) return { url: "https://manuals.example/support/other", accessible: true };
      if (url === broken.url) return { url, accessible: false };
      return { url, accessible: true };
    },
  });
  const result = await service.lookup(input);
  assert.deepEqual(queries, [{ product: "合成咖啡机", model: "TEST-900", topic: "warranty", locale: "zh-CN" }]);
  assert.deepEqual(visits.sort(), [approved.url, broken.url, redirected.url].sort());
  assert.deepEqual(result.evidence.map(({ id }) => id), [approved.id]);
  const inaccessible = await make({
    provider: async () => [broken], verifyLink: async (url) => ({ url, accessible: false }),
  }).lookup(input);
  assert.equal(inaccessible.status, "unavailable");
});

test("a hanging or throwing provider degrades predictably and does not hide currently reviewed catalogue evidence", async () => {
  let observedAbort;
  const hang = (_query, { signal }) => {
    observedAbort = signal;
    return new Promise(() => {});
  };
  const verifyLink = () => { throw new Error("verification should not run"); };
  const empty = await make({ provider: hang, verifyLink, timeoutMs: 8 }).lookup(input);
  assert.ok(observedAbort.aborted);
  assert.equal(empty.reason, "source-unavailable");
  assert.match(empty.message, /现金试算/u);
  assert.deepEqual(empty.evidence, []);
  const withLocal = await make({ facts: [fact()], provider: () => { throw new Error("downstream offline"); }, verifyLink }).lookup(input);
  assert.equal(withLocal.status, "ready");
  assert.equal(withLocal.evidence[0].id, "record-one");
  assert.throws(() => make({ provider: hang }), { code: "invalid_public_evidence_config" });
});


test("a provider resolving after cancellation cannot start another public fetch", async () => {
  let verified = false;
  const service = make({
    provider: async () => { await wait(30); return [fact()]; },
    verifyLink: async (url) => { verified = true; return { url, accessible: true }; },
    timeoutMs: 2,
  });
  assert.equal((await service.lookup(input)).status, "unavailable");
  await wait(45);
  assert.equal(verified, false);
});
