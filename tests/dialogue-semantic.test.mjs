import assert from "node:assert/strict";
import test from "node:test";
import { Store } from "../src/service/store.mjs";
import { createSemanticIntent } from "../src/service/dialogue-semantic.mjs";

const clock = () => new Date("2026-12-01T16:20:00.000Z");
const key = "local-fixture-key-never-persist";
const actor = "member-a";
const householdId = "household-1";
const userText = "我想知道手头还能动用多少。";
const usage = { prompt_tokens: 123, completion_tokens: 12, total_tokens: 135 };
const providerReceipt = "0f2c95a4-ab39-45e8-bbd0-a767958ab447";
const allowed = { action: "balance", evidence: "手头还能动用多少" };
const baseInput = { householdId, text: userText, attemptId: "turn-attempt-0001", consent: true };
const providerEnvelope = (candidate = allowed, overrides = {}) => ({
  id: providerReceipt, object: "chat.completion", model: "deepseek-flash", usage,
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(candidate) } }], ...overrides,
});
const sendJSON = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function setup(t, options = {}) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    return options.reply ? options.reply() : sendJSON(providerEnvelope());
  };
  const config = { store, apiKey: key, limitPerDay: 3, clock, request, ...options.config };
  const service = createSemanticIntent(config);
  return { store, service, calls, config };
}

test("disabled or missing current-turn consent, typed scope, or credential checks cannot reach the provider", async (t) => {
  const { store, service, calls, config } = setup(t, { config: { limitPerDay: undefined } });
  assert.equal(service.enabled, false);
  assert.equal((await service.candidate(actor, baseInput)).reason, "disabled");
  const enabled = createSemanticIntent({ ...config, limitPerDay: 3 });
  for (const [input, reason] of [
    [{ consent: false }, "consent_required"], [{ consent: "true" }, "consent_required"],
    [{ source: "attachment-transcript" }, "unsupported_source"], [{ attachments: [] }, "unsupported_source"],
    [{ history: ["旧账本"] }, "unsupported_source"], [{ text: "我有验证码 123456，可以帮我归类吗？" }, "sensitive_input"],
    [{ text: "问".repeat(2001) }, "invalid_input"],
  ].map(([patch, reason], index) => [{ ...baseInput, attemptId: "local-check-00" + index, ...patch }, reason])) {
    const result = await enabled.candidate(actor, input);
    assert.equal(result.state, "blocked");
    assert.equal(result.reason, reason);
    assert.equal(store.get("ai-text-attempts", actor, result.receiptId).quota, "unused");
  }
  assert.equal((await enabled.candidate(actor, { ...baseInput, attemptId: "short" })).reason, "invalid_attempt");
  assert.equal(calls.length, 0);
  assert.equal(store.get("ai-text-limits", householdId, "2026-12-02"), undefined);
  assert.doesNotMatch(JSON.stringify(store.list("ai-text-attempts", actor)), /123456|旧账本|local-fixture-key/u);
});

test("only the current text is sent under JSON mode and success replays from a secret-free receipt without another request", async (t) => {
  const { store, calls, service, config } = setup(t);
  const result = await service.candidate(actor, baseInput);
  assert.deepEqual(result.candidate, allowed);
  assert.equal(result.state, "complete");
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, "Bearer " + key);
  const outbound = JSON.parse(init.body);
  assert.equal(outbound.model, "deepseek-flash");
  assert.deepEqual(outbound.thinking, { type: "disabled" });
  assert.deepEqual(outbound.response_format, { type: "json_object" });
  assert.equal(outbound.stream, false);
  assert.equal(outbound.tools, undefined);
  assert.equal(outbound.messages.length, 2);
  assert.match(outbound.messages[0].content, /JSON/u);
  assert.deepEqual(outbound.messages[1], { role: "user", content: userText });
  const receipt = store.get("ai-text-attempts", actor, result.receiptId);
  assert.deepEqual(receipt.usage, { input: 123, output: 12, total: 135, reasoning: 0 });
  assert.equal(receipt.quota, "settled");
  assert.equal(receipt.providerReceipt, providerReceipt);
  assert.equal(receipt.modelKey, "text.primary");
  assert.equal(receipt.maxTokens, outbound.max_tokens);
  assert.equal(receipt.day, "2026-12-02");
  const serialized = JSON.stringify(receipt);
  for (const secret of [actor, householdId, key, baseInput.attemptId, userText, allowed.evidence]) assert.ok(!serialized.includes(secret), secret);
  const restarted = createSemanticIntent(config);
  assert.deepEqual(await restarted.candidate(actor, baseInput), result);
  assert.equal((await restarted.candidate(actor, { ...baseInput, text: "这是另一条请求。" })).reason, "different_attempt");
  assert.equal((await restarted.candidate(actor, { ...baseInput, householdId: "another-household" })).reason, "different_attempt");
  assert.equal((await restarted.candidate(actor, { ...baseInput, consent: false })).candidate, undefined);
  assert.equal(calls.length, 1);
});

test("concurrent members share an atomic household/day limit and duplicate attempts keep the original reservation", async (t) => {
  let finish;
  const unreleased = new Promise((resolve) => { finish = resolve; });
  const { store, calls, service } = setup(t, { config: { limitPerDay: 1 }, reply: () => unreleased });
  const original = service.candidate(actor, baseInput);
  const duplicate = await service.candidate(actor, baseInput);
  const secondMember = await service.candidate("member-b", { ...baseInput, attemptId: "turn-attempt-0002" });
  assert.equal(duplicate.state, "pending");
  assert.equal(secondMember.reason, "daily_limit");
  assert.equal(calls.length, 1);
  assert.equal(store.get("ai-text-limits", householdId, "2026-12-02").count, 1);
  finish(sendJSON(providerEnvelope()));
  assert.equal((await original).receiptId, duplicate.receiptId);
  assert.equal((await service.candidate(actor, baseInput)).state, "complete");
  assert.equal(store.get("ai-text-attempts", "member-b", duplicate.receiptId), undefined);
});

test("invalid schema and ungrounded evidence fail closed despite complete billable usage", async (t) => {
  const fixtures = [
    { text: userText, candidate: { action: "draft", evidence: allowed.evidence } },
    { text: userText, candidate: { ...allowed, accountId: "another-account" } },
    { text: userText, candidate: { ...allowed, evidence: "手头还能用多少" } },
    { text: "我想查那笔86元。", candidate: { action: "transactions", evidence: "86元" } },
    { text: "我的零钱在支付宝。", candidate: { action: "balance", evidence: "支付宝" } },
    { text: "想了解时间。", candidate: { action: "forecast", evidence: "" } },
    { text: userText, content: '{"action":"draft","action":"balance","evidence":"手头还能动用多少"}' },
    { text: userText, content: "   " },
    { text: userText, content: "```json\n{}\n```" },
  ];
  let index = 0;
  const { store, service } = setup(t, { config: { limitPerDay: 20 }, reply: () => {
    const { content, candidate } = fixtures[index];
    const body = providerEnvelope(candidate);
    if (content != null) body.choices[0].message.content = content;
    return sendJSON(body);
  } });
  for (const { text } of fixtures) {
    const result = await service.candidate(actor, { ...baseInput, attemptId: "fixture-invalid-" + index, text });
    assert.equal(result.state, "rejected");
    assert.equal(result.reason, "invalid_candidate");
    assert.equal(result.candidate, undefined);
    const receipt = store.get("ai-text-attempts", actor, result.receiptId);
    assert.equal(receipt.quota, "settled");
    assert.equal(receipt.usage.total, 135);
    index += 1;
  }
});

test("different model, truncation, thinking or provider tools cannot yield a candidate", async (t) => {
  const fixtures = [
    [providerEnvelope(allowed, { model: "unexpected-alias" }), "model_mismatch"],
    [providerEnvelope(allowed, { choices: [{ finish_reason: "length" }] }), "incomplete_response"],
    [providerEnvelope(allowed, { usage: { ...usage, completion_tokens_details: { reasoning_tokens: 3 } } }), "unexpected_thinking"],
    [providerEnvelope(allowed, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(allowed), tool_calls: [{ id: "unexpected-tool" }] } }] }), "unexpected_message"],
  ];
  let index = 0;
  const { service } = setup(t, { config: { limitPerDay: 10 }, reply: () => sendJSON(fixtures[index][0]) });
  for (const [, reason] of fixtures) {
    const result = await service.candidate(actor, { ...baseInput, attemptId: "provider-reject-" + index });
    assert.equal(result.state, "rejected");
    assert.equal(result.reason, reason);
    assert.equal(result.candidate, undefined);
    index += 1;
  }
});

test("unknown provider delivery or usage keeps its hold and replay never tries another network request", async (t) => {
  const fixtures = [
    [() => { throw new Error("fixture transport secret"); }, "transport_unconfirmed"],
    [() => new Response("external raw message", { status: 503 }), "upstream_http"],
    [() => new Response("not JSON", { status: 200 }), "response_unreadable"],
    [() => sendJSON(providerEnvelope(allowed, { id: "not-a-receipt-private-message", usage: null })), "missing_usage"],
    [() => sendJSON(providerEnvelope(allowed, { usage: { ...usage, total_tokens: 2 } })), "missing_usage"],
  ];
  let index = 0;
  const { calls, config, service, store } = setup(t, { config: { limitPerDay: fixtures.length }, reply: () => fixtures[index][0]() });
  for (const [, reason] of fixtures) {
    const input = { ...baseInput, attemptId: "provider-unknown-" + index };
    const result = await service.candidate(actor, input);
    assert.equal(result.state, "needs_reconciliation");
    assert.equal(result.reason, reason);
    assert.equal(result.candidate, undefined);
    const receipt = store.get("ai-text-attempts", actor, result.receiptId);
    assert.equal(receipt.quota, "reserved");
    assert.doesNotMatch(JSON.stringify(receipt), /fixture transport secret|external raw message|not-a-receipt-private-message/u);
    assert.deepEqual(await createSemanticIntent(config).candidate(actor, input), result);
    index += 1;
  }
  assert.equal(calls.length, fixtures.length);
  assert.equal((await service.candidate("second-member", baseInput)).reason, "daily_limit");
});

test("the provider may return clarification while supplying no financial numbers or personal evidence", async (t) => {
  const { service } = setup(t, { reply: () => sendJSON(providerEnvelope({ action: "clarify", evidence: "" })) });
  const result = await service.candidate(actor, baseInput);
  assert.deepEqual(result.candidate, { action: "clarify", evidence: "" });
});
