import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { createProduct } from "../src/product-server.mjs";
import { createShopMentor } from "../src/service/shop-mentor.mjs";
import { Store } from "../src/service/store.mjs";

const credential = "fixture-not-a-real-provider-key";
const route = "/v1/game/shop-mentor";
const providerReceipt = "0a91927a-bd7b-490d-9171-6a01cf879ebd";
const clock = () => new Date("2026-12-03T08:30:00.000Z");
const input = (extra = {}) => ({ cardId: "Y03", question: "cost", attemptId: randomUUID(), ...extra });
const usage = { prompt_tokens: 271, completion_tokens: 9, total_tokens: 280 };

function reply({ content = '{"focus":"single-use"}', ...overrides } = {}) {
  return Response.json({
    id: providerReceipt, model: "deepseek-flash", usage,
    choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], ...overrides,
  });
}

function setup(t, changes = {}) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const calls = [];
  const options = {
    store, apiKey: credential, limit: 2, clock,
    request: (...args) => { calls.push(args); return changes.respond?.() ?? reply(); },
    ...changes.options,
  };
  return { mentor: createShopMentor(options), store, calls, options };
}

test("the end-user choice selects grounded text and records actual provider facts without account input", async (t) => {
  const { mentor, store, calls, options } = setup(t);
  const first = input();
  const answer = await mentor.answer(first, true);
  assert.equal(answer.source, "deepseek");
  assert.equal(answer.focus, "single-use");
  assert.deepEqual(answer.lines.map(({ role }) => role), ["seller", "accountant"]);
  assert.match(answer.lines[1].text, /单次导出/u);
  assert.deepEqual(answer.receipt, {
    attemptId: first.attemptId, status: "complete", httpStatus: 200, providerReceipt, model: "deepseek-flash",
    usage: { input: 271, output: 9, total: 280, reasoning: 0 }, focus: "single-use", provider: "deepseek",
    at: clock().toISOString(),
  });
  assert.equal(calls.length, 1);
  const [[url, sent]] = calls;
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.equal(sent.redirect, "error");
  assert.equal(sent.headers.Authorization, "Bearer " + credential);
  const outbound = JSON.parse(sent.body);
  assert.deepEqual(outbound.thinking, { type: "disabled" });
  assert.deepEqual(outbound.response_format, { type: "json_object" });
  assert.equal(outbound.max_tokens, 64);
  assert.equal(outbound.tools, undefined);
  assert.doesNotMatch(sent.body, new RegExp([credential, first.attemptId, "账户"].join("|"), "u"));
  assert.doesNotMatch(JSON.stringify(store.list("shop-mentor", "localhost")), new RegExp(credential, "u"));
  assert.deepEqual(await createShopMentor(options).answer(first, true), answer);
  await assert.rejects(mentor.answer({ ...first, question: "next-step" }, true), { status: 409 });
  assert.equal(calls.length, 1);
});

test("non-local mode, invalid limits, free text, arrays of fields and injected IDs never reach the model", async (t) => {
  const { mentor, calls, options } = setup(t);
  assert.deepEqual(mentor.available(false), { enabled: false, reason: "local_only" });
  assert.equal((await mentor.answer(input(), false)).receipt.reason, "local_only");
  for (const limit of [undefined, 0, 13, 1.5]) {
    const disabled = createShopMentor({ ...options, limit });
    assert.deepEqual(disabled.available(true), { enabled: false, reason: "disabled" });
    assert.equal((await disabled.answer(input(), true)).source, "preset");
  }
  for (const patch of [{ cardId: "toString" }, { cardId: "Y01" }, { question: "constructor" }, { consent: true },
    { text: "我的真实余额信息" }, { attemptId: "chosen-by-untrusted-player" }]) {
    await assert.rejects(mentor.answer(input(patch), true), { status: 422 });
  }
  assert.equal(calls.length, 0);
});

test("only one outstanding call can spend the shared limit, with stable replay and a finite cap", async (t) => {
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  const { mentor, calls, options, store } = setup(t, { respond: () => waiting, options: { limit: 1 } });
  const first = input();
  const live = mentor.answer(first, true);
  assert.equal(calls.length, 1);
  assert.equal((await mentor.answer(first, true)).receipt.status, "pending");
  assert.equal((await mentor.answer(input(), true)).receipt.reason, "budget_exhausted");
  finish(reply());
  const answer = await live;
  assert.deepEqual(await mentor.answer(first, true), answer);
  assert.deepEqual(createShopMentor(options).available(true), { enabled: false, reason: "budget_exhausted" });
  assert.equal(store.get("shop-mentor", "localhost", "budget").used, 1);
  assert.equal(calls.length, 1);
});

test("invalid coaching and control output fall back without emitting untrusted provider text", async (t) => {
  const outcomes = [
    [() => reply({ content: '{"focus":"first-charge","focus":"single-use"}' }), "unsupported_focus"],
    [() => reply({ content: '{"focus":"free currency promo"}' }), "unsupported_focus"],
    [() => reply({ content: '{"focus":"single-use","text":"误导性金额9999"}' }), "unsupported_focus"],
    [() => reply({ model: "unconfigured-model" }), "model_mismatch"],
    [() => reply({ id: "unverified provider id" }), "missing_receipt"],
    [() => reply({ usage: { ...usage, completion_tokens_details: { reasoning_tokens: 2 } } }), "invalid_completion"],
    [() => reply({ choices: [{ finish_reason: "length" }] }), "invalid_completion"],
  ];
  let index = 0;
  const { mentor } = setup(t, { options: { limit: 9 }, respond: () => outcomes[index][0]() });
  for (const [, reason] of outcomes) {
    const answer = await mentor.answer(input(), true);
    assert.equal(answer.source, "preset");
    assert.equal(answer.focus, "first-charge");
    assert.equal(answer.receipt.status, "rejected");
    assert.equal(answer.receipt.reason, reason);
    assert.doesNotMatch(JSON.stringify(answer), /误导性金额|unconfigured-model|free currency/u);
    index++;
  }
});

test("unknown delivery or usage freezes the local budget and receipt replay cannot retry", async (t) => {
  const outcomes = [
    [() => { throw new Error("Sensitive upstream error fixture"); }, "transport_unconfirmed"],
    [() => new Response("Sensitive upstream response fixture", { status: 429 }), "upstream_http"],
    [() => new Response("Unreadable response", { status: 200 }), "response_unreadable"],
    [() => new Response(" ".repeat(17_000), { status: 200 }), "response_too_large"],
    [() => reply({ usage: null }), "missing_usage"],
    [() => reply({ usage: { prompt_tokens: 100, completion_tokens: 74, total_tokens: 174 } }), "usage_limit"],
  ];
  for (const [respond, reason] of outcomes) {
    const { mentor, calls, options, store } = setup(t, { respond });
    const first = input();
    const answer = await mentor.answer(first, true);
    assert.equal(answer.receipt.status, "needs_reconciliation");
    assert.equal(answer.receipt.reason, reason);
    assert.equal(answer.source, "preset");
    assert.deepEqual(await createShopMentor(options).answer(first, true), answer);
    assert.deepEqual(mentor.available(true), { enabled: false, reason: "budget_review_required" });
    assert.equal((await mentor.answer(input(), true)).receipt.reason, "budget_review_required");
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(store.list("shop-mentor", "localhost")), /Sensitive upstream/u);
  }
});

async function launch(t, options) {
  const { server } = createProduct(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return "http://127.0.0.1:" + server.address().port;
}

function send(origin, headers, body) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(origin + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...headers },
    }, async (response) => {
      try {
        const chunks = [];
        for await (const data of response) chunks.push(data);
        resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
      } catch (error) { reject(error); }
    });
    request.once("error", reject);
    request.end(body);
  });
}

test("product HTTP honors local gating, budget, request size and cross-origin protection", async (t) => {
  let calls = 0;
  const shopMentorConfig = { apiKey: credential, limit: 1, request: () => {
    calls++;
    return reply({ content: '{"focus":"quantity"}' });
  } };
  const local = await launch(t, { shopMentorConfig });
  assert.deepEqual(await (await fetch(local + route)).json(), { enabled: true });
  const body = JSON.stringify(input({ cardId: "F05", question: "next-step" }));
  assert.equal((await send(local, { origin: "http://another-site.example", "sec-fetch-site": "cross-site" }, body)).status, 403);
  const differentHost = await send(local, { host: "untrusted-other-site.example" }, body);
  assert.equal(differentHost.body.receipt.reason, "local_only");
  assert.equal((await send(local, {}, " ".repeat(514))).status, 413);
  assert.equal(calls, 0);
  const result = await send(local, { origin: local }, body);
  assert.equal(result.status, 200);
  assert.equal(result.body.source, "deepseek");
  assert.equal(result.body.focus, "quantity");
  assert.deepEqual(await (await fetch(local + route)).json(), { enabled: false, reason: "budget_exhausted" });

  const publicLike = await launch(t, { publicOrigin: "https://chicken.example", shopMentorConfig });
  assert.deepEqual(await (await fetch(publicLike + route)).json(), { enabled: false, reason: "disabled" });
  const preset = await send(publicLike, {}, body);
  assert.equal(preset.body.source, "preset");
  assert.equal(calls, 1);
});
