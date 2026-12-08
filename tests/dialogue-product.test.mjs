import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createProduct } from "../src/product-server.mjs";

async function fixture(t, overrides = {}) {
  const { server, finance } = createProduct({ allowRegistration: true, clock: () => new Date("2026-12-02T05:00:00Z"), ...overrides });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  async function request(path, { cookie, body, method, key = randomUUID(), status = 200 } = {}) {
    const response = await fetch(base + path, { method: method ?? (body ? "POST" : "GET"),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}),
        "Idempotency-Key": key },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { response, data };
  }
  async function register(name, createHousehold = true) {
    const { response, data } = await request("/v1/auth/register", {
      body: { name, email: randomUUID() + "@example.test", password: "Strong-fixture-2026!", adult: true }, status: 201,
    });
    const cookie = response.headers.get("set-cookie").split(";", 1)[0];
    if (createHousehold) await request("/v1/households", { body: { householdName: name }, cookie, status: 201 });
    return { actor: data.user.id, user: data.user, call: (path, args = {}) => request(path, { ...args, cookie }) };
  }
  return { finance, register, request, base };
}

const newConversation = { mode: "dialogue", world: "real" };
const latest = ({ turns }) => turns.at(-1);
const card = (turn, kind) => turn.cards.find((item) => item.kind === kind);
const turnPath = (id) => "/v1/conversations/" + id + "/turns";
const row = (value, label) => value.rows.find((record) => record.label === label)?.value;

function conversation(call) {
  return {
    async start() { return (await call("/v1/conversations", { body: newConversation, status: 201 })).data; },
    async send(current, body, { status = 200, clientTurnId = randomUUID(), key } = {}) {
      return (await call(turnPath(current.id), { body: { world: "real", expectedVersion: current.version, clientTurnId, ...body }, key, status })).data;
    },
  };
}

test("the real workbench serves one composer and keeps legacy parameter definitions out of the rendered document", async (t) => {
  const { base } = await fixture(t);
  const response = await fetch(base + "/finance");
  assert.equal(response.status, 200);
  const markup = await response.text();
  const present = markup.replace(/<template\b[^>]*>[\s\S]*?<\/template>/giu, "");
  assert.doesNotMatch(present, /<form\b/iu);
  assert.equal(present.match(/<textarea\b[^>]*\bid="talk-input"/giu)?.length, 1);
  assert.match(present, /id="talk-record"/u);
  assert.match(present, /id="talk-files"/u);
  for (const path of ["/dialogue.css", "/dialogue-ui.mjs"]) assert.equal((await fetch(base + path)).status, 200);
});

test("one dialogue turn dispatches a read and a quoted purchase scenario, and reload preserves both cards", async (t) => {
  const { finance, register } = await fixture(t);
  const { actor, call } = await register("只读组合");
  finance.createAccount(actor, { name: "日用现金", openingMinor: 820000, asOf: "2026-12-02" });
  const client = conversation(call);
  const start = await client.start();
  const body = { text: "现在余额多少？再算12月9日买1500元咖啡机够不够" };
  const clientTurnId = randomUUID();
  const result = await client.send(start, body, { clientTurnId });
  assert.equal(result.version, 1);
  const turn = latest(result);
  assert.match(row(card(turn, "balance"), "可用"), /8,200\.00/);
  assert.match(row(card(turn, "forecast"), "拟购 · 2026-12-09"), /1,500\.00/);
  assert.match(row(card(turn, "forecast"), "拟购日的日末余额"), /6,700\.00/);
  assert.equal(card(turn, "question"), undefined);
  assert.equal(finance.listDrafts(actor).drafts.length, 0);
  assert.equal(finance.listTransactions(actor).transactions.length, 0);
  assert.equal(finance.listPlans(actor).plans.length, 0);
  assert.equal((await client.send(start, body, { clientTurnId })).turnId, turn.id);
  assert.equal((await client.send(start, { text: "查余额" }, { clientTurnId, status: 409 })).code, "different_request");
  assert.equal((await client.send(start, body, { status: 409 })).code, "stale_conversation");
  assert.equal((await call("/v1/conversations/active")).data.turns[0].taskId, turn.taskId);
  assert.deepEqual((await call(turnPath(start.id) + "?after=" + turn.id)).data.turns, []);
  const task = (await call("/v1/tasks/" + turn.taskId)).data;
  assert.equal(task.conversationId, start.id);
  assert.equal(task.coordinator.role, "统筹编排经理");
  assert.deepEqual(task.routing.intents, ["balance", "forecast"]);
  assert.deepEqual(task.steps.map(({ employee, tool }) => [employee, tool.version]), [["账本查询员", 1], ["现金规划员", 1]]);
  assert.equal((await call("/v1/tasks/" + turn.taskId + "/events")).data.events[0].cursor, turn.id);
  const farther = await client.send(result, { text: "试算2027-01-15买120元的书够不够" });
  const extended = card(latest(farther), "forecast");
  assert.match(extended.text, /45 天/);
  assert.match(row(extended, "拟购日的日末余额"), /8,080\.00/);
});

test("bookkeeping and cash staff keep the same task across a question, edit, original confirmation and recalculation", async (t) => {
  const { finance, register } = await fixture(t);
  const { actor, call } = await register("同一任务");
  const account = finance.createAccount(actor, { name: "日用现金", openingMinor: 420000, asOf: "2026-12-01" });
  const client = conversation(call);
  const start = await client.start();
  const first = await client.send(start, { text: "补记昨晚260元宠物医院，再看9日能不能买家电" });
  const firstTurn = latest(first);
  const draft = card(firstTurn, "confirmation");
  assert.match(row(draft, "金额"), /260\.00/);
  assert.equal(finance.getBalances(actor).totalAvailableMinor, 420000);
  const missing = card(firstTurn, "question");
  assert.equal(missing.field, "amount");
  const second = await client.send(first, { text: "就这笔，1500 元", replyTo: { turnId: firstTurn.id, cardId: missing.id } });
  assert.equal(latest(second).taskId, firstTurn.taskId);
  const compare = card(latest(second), "forecast");
  assert.match(row(compare, "试算最低余额"), /2,700\.00/);
  assert.match(row(compare, "若待确认付款尚未反映，试算最低余额"), /2,440\.00/);
  const edit = await client.send(second, { replyTo: { turnId: firstTurn.id, cardId: draft.id, value: "edit:amount" } });
  const awaiting = latest(edit);
  const editQuestion = card(awaiting, "question");
  const revised = await client.send(edit, { text: "250元", replyTo: { turnId: awaiting.id, cardId: editQuestion.id } });
  const current = latest(revised);
  const afterEdit = card(current, "confirmation");
  assert.equal(afterEdit.confirm.draftId, draft.confirm.draftId);
  assert.match(row(afterEdit, "金额"), /250\.00/);
  const nativeInput = { version: afterEdit.confirm.version, confirmDigest: afterEdit.confirm.digest };
  const confirmationKey = randomUUID();
  const original = await call("/v1/drafts/" + afterEdit.confirm.draftId + "/confirm", { body: nativeInput, key: confirmationKey });
  const again = await call("/v1/drafts/" + afterEdit.confirm.draftId + "/confirm", { body: nativeInput, key: confirmationKey });
  assert.equal(original.data.receiptId, again.data.receiptId);
  const after = await client.send(revised, { replyTo: { turnId: current.id, cardId: afterEdit.id, value: "refresh" } });
  assert.equal(latest(after).taskId, firstTurn.taskId);
  assert.equal(row(card(latest(after), "receipt"), "原账回执"), original.data.receiptId);
  assert.equal(after.turns.flatMap(({ cards }) => cards).filter(({ kind }) => kind === "receipt").length, 1);
  assert.match(row(card(latest(after), "forecast"), "试算最低余额"), /2,450\.00/);
  assert.equal(finance.getBalances(actor, { accountIds: [account.id] }).totalAvailableMinor, 395000);
  assert.equal(finance.listTransactions(actor).transactions.length, 1);
});

test("mixed attachments stay on one turn and ambiguous evidence never silently chooses a sum", async (t) => {
  const { finance, register } = await fixture(t);
  const { actor, call } = await register("多来源");
  finance.createAccount(actor, { name: "零钱", openingMinor: 30000, asOf: "2026-12-01" });
  const client = conversation(call);
  const start = await client.start();
  const mixed = await client.send(start, {
    text: "帮我记昨晚超市付款",
    attachments: [{ kind: "audio", label: "语音", state: "recognized", transcript: "昨晚超市付了86.50元" },
      { kind: "image", label: "小票", state: "recognized", transcript: "昨晚超市付了96.50元" }],
  });
  const turn = latest(mixed);
  assert.deepEqual(turn.attachments.map(({ kind }) => kind), ["audio", "image"]);
  assert.equal(turn.attachments.some(({ transcript }) => transcript !== undefined), false);
  assert.match(card(turn, "question").text, /不同金额/);
  assert.equal(finance.listDrafts(actor).drafts.length, 0);
  const answer = await client.send(mixed, { text: "实际付了86.50元", replyTo: { turnId: turn.id, cardId: card(turn, "question").id } });
  assert.equal(latest(answer).taskId, turn.taskId);
  assert.match(row(card(latest(answer), "confirmation"), "金额"), /86\.50/);
  assert.equal(finance.listTransactions(actor).transactions.length, 0);
  assert.equal((await client.send(answer, { text: "我的密码是abc" }, { status: 422 })).code, "sensitive_credentials");
  assert.equal((await client.send(answer, { text: "模拟记录", world: "simulation" }, { status: 409 })).code, "world_mismatch");
  const compound = await client.send(answer, {
    text: "先查余额，然后补记昨晚超市付了86.50元",
    attachments: [{ kind: "image", label: "小票", state: "recognized", transcript: "昨晚超市实际付了96.50元" }],
  });
  assert.ok(card(latest(compound), "balance"));
  assert.match(card(latest(compound), "question").text, /不同金额/);
  assert.equal(card(latest(compound), "confirmation"), undefined);
});

test("an explicit expense category stays on the same draft through editing, retries, confirmation and ledger analysis", async (t) => {
  const { register } = await fixture(t);
  const { call } = await register("分类回归");
  const account = (await call("/v1/accounts", { status: 201,
    body: { name: "日用现金", kind: "cash", openingMinor: 420000, asOf: "2026-12-01" } })).data;
  const client = conversation(call);
  const start = await client.start();
  const sendId = randomUUID();
  const description = "昨晚买纸尿裤付了 86.50 元";
  const input = { text: description + "，分类：喂养耗材" };
  const first = await client.send(start, input, { clientTurnId: sendId });
  const turn = latest(first);
  const preview = card(turn, "confirmation");
  const draftId = preview.confirm.draftId;
  const draftPath = "/v1/drafts/" + draftId;
  assertCategory(preview, "喂养耗材");
  assert.equal(preview.text, description);
  assert.deepEqual((await client.send(start, input, { clientTurnId: sendId })).turns, first.turns);
  assert.equal((await call(draftPath)).data.fields.categoryId, "喂养耗材");
  assert.equal((await call("/v1/transactions")).data.transactions.length, 0);

  async function edit(current, field, value) {
    const draft = card(latest(current), "confirmation");
    const asked = await client.send(current, { replyTo: { turnId: latest(current).id, cardId: draft.id, value: "edit:" + field } });
    const question = card(latest(asked), "question");
    assert.equal(question.field, field);
    return client.send(asked, { text: value, replyTo: { turnId: latest(asked).id, cardId: question.id } });
  }
  function assertCategory(draft, value) {
    assert.equal(row(draft, "分类"), value);
    assert.equal(draft.confirm.draftId, draftId);
  }

  const updated = await edit(first, "amount", "87.20 元");
  assertCategory(card(latest(updated), "confirmation"), "喂养耗材");
  const without = await edit(updated, "categoryId", "未分类");
  assertCategory(card(latest(without), "confirmation"), undefined);
  assert.equal((await call(draftPath)).data.fields.categoryId, null);
  const chosen = await edit(without, "categoryId", "分类：宝宝日用");
  const complete = card(latest(chosen), "confirmation");
  assertCategory(complete, "宝宝日用");
  assert.equal(latest(chosen).taskId, turn.taskId);
  assert.equal((await call(draftPath + "/confirm", { status: 409,
    body: { version: preview.confirm.version, confirmDigest: preview.confirm.digest } })).data.code, "stale_version");
  const proof = { version: complete.confirm.version, confirmDigest: complete.confirm.digest };
  const key = randomUUID();
  const posted = (await call(draftPath + "/confirm", { body: proof, key })).data;
  assert.equal((await call(draftPath + "/confirm", { body: proof, key })).data.receiptId, posted.receiptId);
  const seen = await client.send(chosen, { replyTo: { turnId: latest(chosen).id, cardId: complete.id, value: "refresh" } });
  assert.equal(row(card(latest(seen), "receipt"), "分类"), "宝宝日用");
  assert.equal(row(card(latest((await call(turnPath(start.id))).data), "receipt"), "分类"), "宝宝日用");
  const { transactions } = (await call("/v1/transactions")).data;
  assert.deepEqual(transactions.map(({ description, categoryId, amountMinor }) => ({ description, categoryId, amountMinor })),
    [{ description, categoryId: "宝宝日用", amountMinor: 8720 }]);
  const { groups } = (await call("/v1/insights?period=month&accountId=" + account.id)).data;
  assert.deepEqual(groups[0].categories.map(({ id, expenseMinor }) => [id, expenseMinor]), [["宝宝日用", 8720]]);
});

test("history and pending choices remain private across household scopes and erasure", async (t) => {
  const { finance, register } = await fixture(t);
  const owner = await register("授权方");
  const reader = await register("收件方", false);
  const unrelated = await register("另一家庭");
  const cash = finance.createAccount(owner.actor, { name: "可撤回账户", openingMinor: 351200, asOf: "2026-12-02" });
  finance.addMember(owner.actor, { userId: reader.actor, name: reader.user.name });
  const granted = finance.grantAccount(owner.actor, { accountId: cash.id, userId: reader.actor, permissions: ["view"] });
  const client = conversation(reader.call);
  const start = await client.start();
  const sent = await client.send(start, { text: "查余额" });
  assert.match(row(card(latest(sent), "balance"), "可用"), /3,512\.00/);
  await unrelated.call(turnPath(start.id), { status: 404 });
  finance.revokeAccount(owner.actor, { grantId: granted.id, version: granted.version });
  const withdrawn = (await reader.call(turnPath(start.id))).data;
  assert.equal(latest(withdrawn).cards[0].title, "资料范围已变化");
  assert.doesNotMatch(JSON.stringify(withdrawn), /3,512|可撤回账户/);
  assert.equal((await reader.call("/v1/privacy/erasure-requests", { body: { scope: "conversations" }, status: 201 })).data.state, "complete_locally");
  assert.equal((await reader.call("/v1/conversations/active")).data, null);
  await reader.call(turnPath(start.id), { status: 404 });
});

test("optional text interpretation has an explicit opt-in and requires a read selection before touching ledger tools", async (t) => {
  const modelCalls = [];
  const { finance, register } = await fixture(t, { textModelConfig: {
    apiKey: "fixture-key-never-sent", limitPerDay: 2,
    async request(url, input) {
      modelCalls.push({ url, body: JSON.parse(input.body) });
      return Response.json({ id: randomUUID(), model: "deepseek-flash",
        usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
        choices: [{ finish_reason: "stop", message: { role: "assistant",
          content: JSON.stringify({ action: "balance", evidence: "手头紧不紧" }) } }],
      });
    },
  } });
  const { actor, call } = await register("文字授权");
  finance.createAccount(actor, { name: "我的钱包", openingMinor: 610000, asOf: "2026-12-01" });
  const client = conversation(call);
  assert.equal((await call("/v1/assistant/preferences")).data.textModel, true);
  const start = await client.start();
  const text = "我想知道手头紧不紧。";
  const local = await client.send(start, { text });
  assert.equal(modelCalls.length, 0);
  const noAttachmentInference = await client.send(local, { text, allowModel: true,
    attachments: [{ kind: "image", label: "已遮挡截图" }] });
  assert.equal(modelCalls.length, 0);
  const known = await client.send(noAttachmentInference, { text: "查看余额", allowModel: true });
  assert.ok(card(latest(known), "balance"));
  assert.equal(modelCalls.length, 0);
  const request = { text, allowModel: true };
  const clientTurnId = randomUUID();
  const offered = await client.send(known, request, { clientTurnId });
  const suggestion = latest(offered);
  const hint = card(suggestion, "suggestion");
  assert.equal(card(suggestion, "balance"), undefined);
  assert.equal(modelCalls.length, 1);
  assert.deepEqual(modelCalls[0].body.messages.slice(1), [{ role: "user", content: text }]);
  assert.equal(modelCalls[0].body.model, "deepseek-flash");
  assert.equal((await client.send(known, request, { clientTurnId })).turnId, suggestion.id);
  assert.equal(modelCalls.length, 1);
  const result = await client.send(offered, { replyTo: { turnId: suggestion.id, cardId: hint.id, value: "balance" } });
  assert.equal(latest(result).taskId, suggestion.taskId);
  assert.match(row(card(latest(result), "balance"), "可用"), /6,100\.00/);
  assert.equal(finance.listTransactions(actor).transactions.length, 0);
});
