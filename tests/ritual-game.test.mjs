import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { applyRitual, newRitual, modelContext, total, visibleCount } from "../src/ritual-game.mjs";
import { ritualCatalog } from "../src/ritual-catalog.mjs";
import { createRitualModel } from "../src/service/ritual-model.mjs";
import { createProduct } from "../src/product-server.mjs";
import { Store } from "../src/service/store.mjs";

const at = Date.parse("2026-12-06T09:30:00+08:00");
function act(game, text, id = game.proposals?.id, when = at) {
  applyRitual(game, text, id, when);
  for (const row of game.dialogue.filter((item) => item.role !== "玩家")) {
    assert.ok(visibleCount(row.text + row.question + row.options.join("")) <= 120);
    assert.equal([...row.question.matchAll(/？/gu)].length <= 1, true);
    assert.ok([2, 3].includes(row.options.length));
  }
  return game;
}

function start(amount) {
  const g = newRitual(randomUUID());
  act(g, "不想聊了");
  act(g, "确认按未想清楚继续");
  if (amount) act(g, "我想从 " + amount + " 开始");
  act(g, g.proposals.confirm);
  act(g, "去集市");
  return g;
}
function depth(g, scene, text) {
  if (scene) act(g, "看看" + scene);
  act(g, "看看原商品");
  const first = g.dialogue.at(-1);
  assert.equal(g.phase, "depth");
  act(g, text);
  if (g.phase === "intentConfirm") act(g, "对，是这个意思");
  assert.ok(first.question.length);
}
function confirm(g, command) {
  act(g, command);
  assert.equal(g.phase, "decisionConfirm");
  act(g, g.proposals.confirm);
}
async function product(t, options) {
  const app = createProduct(options);
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  return "http://127.0.0.1:" + app.server.address().port;
}
function client(base) {
  let cookies = new Map();
  return async (path, data, method = data === undefined ? "GET" : "POST", extras = {}) => {
    const res = await fetch(base + path, { method, headers: {
      ...(data === undefined ? {} : { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }),
      Cookie: [...cookies.values()].join("; "), ...extras,
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    for (const item of res.headers.getSetCookie()) {
      const piece = item.split(";")[0];
      cookies.set(piece.split("=")[0], piece);
    }
    return { status: res.status, body: await res.json() };
  };
}
const get = "/v1/game/ritual";
const messages = get + "/messages";
const envelope = (game, text, extra = {}) => ({ runId: game.id, version: game.revision, messageId: randomUUID(), text,
  proposalId: game.proposals?.id ?? null, ...extra });

test("ritual gate requires an answer, reflection and an independent grant confirmation; stale and qualified offers cannot issue", () => {
  const g = newRitual(randomUUID());
  act(g, "确认领取 15万");
  assert.equal(g.phase, "arrivalConfirm");
  act(g, "我想改说法");
  assert.equal(g.phase, "arrival");
  act(g, "先留空");
  assert.equal(g.intro.summary, "未想清楚");
  act(g, "确认按未想清楚继续");
  act(g, "我想从 -4000 开始");
  assert.equal(g.proposals.minor, 15_000_000);
  const obsolete = g.proposals.id;
  act(g, "我想从 12万 开始");
  assert.equal(g.proposals.minor, 12_000_000);
  act(g, "确认领取 ¥150,000", obsolete);
  assert.equal(g.wallet, null);
  act(g, "确认领取 120000 但是不要发");
  assert.equal(g.wallet, null);
  act(g, "确认领取 12万");
  assert.equal(g.phase, "declaration");
  assert.deepEqual(g.wallet, { daily: 6_000_000, wish: 3_600_000, joy: 2_400_000 });
  assert.equal(g.receipts.length, 1);
  assert.match(g.dialogue.at(-1).text, /节俭地花.*选择权/u);
});

test("grant and purchase proposals expire without writes and get a new ID", () => {
  const g = newRitual(randomUUID());
  act(g, "我想要一种感受");
  act(g, "对，是这个意思");
  const original = g.proposals.id;
  act(g, g.proposals.confirm, original, at + 600_001);
  assert.notEqual(g.proposals.id, original);
  assert.equal(g.wallet, null);
  act(g, g.proposals.confirm, undefined, at + 600_002);
  assert.equal(g.receipts.length, 1);
  act(g, "去集市");
  depth(g, null, "跳过这句");
  act(g, "买原商品");
  const old = g.proposals.id;
  act(g, "确认选 ¥4,800", old, at + 600_001);
  assert.notEqual(g.proposals.id, old);
  assert.equal(g.receipts.length, 1);
});

test("paid choices across scenes preserve three balances, reserved goals and a single full-price travel charge", () => {
  const g = start();
  depth(g, null, "我只想今晚被照顾一下");
  confirm(g, "买原商品");
  assert.deepEqual(g.wallet, { daily: 7_500_000, wish: 4_500_000, joy: 2_520_000 });
  assert.equal(g.receipts[0].funds.after.joy, 3_000_000);
  act(g, "先跳过");
  depth(g, "亲子成长中心年包", "跳过这句");
  confirm(g, "买原商品");
  assert.equal(total(g.wallet), 10_920_000);
  act(g, "先跳过");
  depth(g, "三洲慢旅行套餐", "跳过这句");
  act(g, "买原商品");
  assert.equal(g.phase, "decision");
  assert.match(g.dialogue.at(-1).text, /33,800/u);
  act(g, "看看三个钱袋");
  confirm(g, "从快乐转节俭 25200");
  act(g, "看看三个钱袋");
  confirm(g, "从愿望转节俭 33800");
  confirm(g, "买原商品");
  assert.deepEqual(g.wallet, { daily: 0, wish: 1_120_000, joy: 0 });
  assert.deepEqual(g.receipts.map((r) => r.kind), ["grant", "buy", "buy", "transfer", "transfer", "buy"]);
});

test("zero cost, declining and a conditional delay produce real decision receipts without debiting", () => {
  const g = start("¥100");
  depth(g, null, "跳过这句");
  assert.equal(g.intent.desire, "unknown");
  confirm(g, "先不买");
  assert.equal(g.receipts.at(-1).kind, "decline");
  act(g, "先跳过");
  depth(g, "主厨双人晚餐", "跳过这句");
  confirm(g, "等到家人都能空出周末");
  assert.equal(g.decisions.at(-1).reviewCondition, "家人都能空出周末");
  act(g, "先跳过");
  depth(g, "主厨双人晚餐", "跳过这句");
  confirm(g, "选零元替代");
  assert.equal(g.receipts.at(-1).kind, "alternative");
  assert.equal(total(g.wallet), 10_000);
});

test("vision returns to its original shop and preserves an edited scene, a seven-day plan and consented memory", () => {
  const g = start();
  depth(g, "精品私教与训练会籍", "我希望每周有时间规律动一动");
  assert.equal(g.phase, "visionInvite");
  const id = g.active.instanceId;
  act(g, "去生活预演所");
  act(g, "每周规律动一动");
  act(g, "午饭以后走十分钟");
  act(g, "下雨时在家走五分钟");
  act(g, "开始预演");
  act(g, "夜晚要陪孩子");
  act(g, "保存七天卡");
  act(g, "同意以后提");
  assert.equal(g.active.instanceId, id);
  assert.equal(g.profile.length, 1);
  assert.equal(g.plans.at(-1).plan.budgetMinor, 0);
  assert.match(g.plans.at(-1).plan.scenes[2], /孩子/u);
  assert.equal(g.receipts.length, 1);
  confirm(g, "先试单次体验");
  assert.equal(g.wallet.daily, 7_460_100);
  act(g, "先跳过");
  act(g, "看看精品私教与训练会籍");
  assert.match(g.dialogue.at(-1).text, /你上次提到/u);
  act(g, "停用愿望引用");
  act(g, "看看精品私教与训练会籍");
  assert.doesNotMatch(g.dialogue.at(-1).text, /你上次提到/u);
});

test("a designated wish cannot silently be used as the unassigned amount", () => {
  const g = start();
  depth(g, "精品私教与训练会籍", "每周规律动一动");
  act(g, "这次先不聊");
  confirm(g, "从节俭袋留 6000 到愿望账户");
  assert.deepEqual(g.wallet, { daily: 6_900_000, wish: 5_100_000, joy: 3_000_000 });
  assert.equal(g.wishes[0].minor, 600_000);
  act(g, "看看三个钱袋");
  act(g, "从愿望转节俭 51000");
  assert.equal(g.phase, "budget");
  assert.equal(g.wallet.wish, 5_100_000);
  confirm(g, "从愿望转节俭 6000 " + g.wishes[0].name);
  assert.equal(g.wishes[0].minor, 0);
  assert.equal(total(g.wallet), 15_000_000);
});

test("all fourteen scenario cards pose two individual questions and retain low and no-cost comparisons", () => {
  assert.equal(ritualCatalog.length, 14);
  for (const card of ritualCatalog) {
    assert.ok(card.surface.endsWith("？") && card.deep.endsWith("？"));
    assert.ok(card.alternative.minor < card.minor && card.free);
    assert.ok(["daily", "joy"].includes(card.source));
  }
});

test("HTTP idempotency, same-origin, invalid message bounds, refreshed state, isolation and deletion", async (t) => {
  const base = await product(t);
  const request = client(base);
  const other = client(base);
  const empty = await fetch(base + get);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { game: null, catalog: [], modelAvailable: false });
  assert.equal(empty.headers.get("set-cookie"), null);
  assert.equal((await request(get, {}, "POST", { Origin: "https://example.test" })).status, 403);
  assert.equal((await request(get, {}, "POST", { "Idempotency-Key": "invalid-key" })).status, 422);
  assert.equal((await request(get)).body.game, null);
  const initialKey = randomUUID();
  const startRequest = () => fetch(base + get, { method: "POST", headers: { "Idempotency-Key": initialKey } });
  const [firstStart, retryStart] = await Promise.all([startRequest(), startRequest()]);
  assert.equal(firstStart.status, 200);
  assert.equal(retryStart.status, 200);
  assert.equal(firstStart.headers.get("set-cookie"), retryStart.headers.get("set-cookie"));
  const body = await firstStart.json();
  let g = body.game;
  assert.equal((await retryStart.json()).game.id, g.id);
  assert.equal(g.wallet, null);
  assert.deepEqual(g.receipts, []);
  assert.equal((await request(get, {}, "POST", { "Idempotency-Key": initialKey })).body.game.id, g.id);
  assert.equal(body.catalog.length, 14);
  assert.equal((await other(messages, envelope(g, "销毁 A"))).status, 401);
  const chosenCookie = await fetch(base + get, { method: "POST", headers: {
    Cookie: "chicken_egg_orca_ritual=" + "a".repeat(64), "Idempotency-Key": randomUUID(),
  } });
  assert.match(chosenCookie.headers.get("set-cookie"), /chicken_egg_orca_ritual=(?!a{64})[a-f0-9]{64}/u);
  const foreign = await other(get, {});
  assert.notEqual(foreign.body.game.id, g.id);
  assert.equal((await other(messages, envelope(g, "碰别人的局"))).status, 409);
  assert.equal((await request(messages, envelope(g, "跨站"), "POST", { Origin: "https://example.test" })).status, 403);
  assert.equal((await request(messages, envelope(g, "😀".repeat(501)))).status, 422);
  g = (await request(messages, envelope(g, "我想看场风景😀"))).body.game;
  g = (await request(messages, envelope(g, "对，是这个意思"))).body.game;
  const payload = envelope(g, g.proposals.confirm);
  const [a, b] = await Promise.all([request(messages, payload), request(messages, payload)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.turnReceipt, b.body.turnReceipt);
  assert.equal((await request(messages, { ...payload, text: "换个金额" })).status, 409);
  assert.equal((await request(messages, envelope(g, "去集市"))).status, 409);
  const state = (await request(get)).body.game;
  assert.equal(state.receipts.length, 1);
  const cleared = (await request(get + "/history", undefined, "DELETE", { "X-Ritual-Run": g.id })).body.game;
  assert.equal(cleared.dialogue.length, 0);
  assert.equal(total(cleared.wallet), 15_000_000);
  assert.equal(cleared.receipts.length, 1);
  assert.equal((await request(get)).body.game.id, g.id);
});

test("an authenticated product user cannot move actual balances through the ritual routes", async (t) => {
  const base = await product(t, { allowRegistration: true });
  const request = client(base);
  assert.equal((await request("/v1/auth/register", { name: "合成用户", email: "ritual@example.test", password: "secure demo password", adult: true })).status, 201);
  assert.equal((await request("/v1/households", { householdName: "合成家庭" })).status, 201);
  assert.equal((await request("/v1/accounts", { name: "现实钱包", openingMinor: 42_000, asOf: "2026-12-01" })).status, 201);
  assert.equal((await request(get)).body.game, null);
  let g = (await request(get, {})).body.game;
  for (const msg of ["不想聊了", "确认按未想清楚继续", "确认领取 ¥150,000", "去集市", "看看原商品", "跳过这句", "买原商品", "确认选 ¥4,800"]) {
    const result = await request(messages, envelope(g, msg));
    assert.equal(result.status, 200, msg);
    g = result.body.game;
  }
  assert.equal(g.wallet.joy, 2_520_000);
  assert.equal((await request("/v1/balances")).body.totalAvailableMinor, 42_000);
  assert.equal((await request("/v1/transactions")).body.transactions.length, 0);
  const exportTask = (await request("/v1/exports", { include: ["personal"] })).body;
  const exported = (await request(exportTask.downloadUrl)).body;
  assert.equal(exported.personal.ritualGame.id, g.id);
  assert.equal((await request("/v1/privacy/erasure-requests", { scope: "conversations" })).status, 201);
  const after = (await request(get)).body.game;
  assert.equal(after.dialogue.length, 0);
  assert.equal(after.wallet.joy, 2_520_000);
});

test("model scope is bounded, records provider usage and freezes unknown outcomes without retry", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let calls = 0;
  const model = createRitualModel({ store, apiKey: "unit-test-placeholder", maxAttempts: 3, request: async (_url, opts) => {
    calls++;
    const body = JSON.parse(opts.body);
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.thinking.type, "disabled");
    if (calls === 2) return new Response("", { status: 503 });
    return new Response(JSON.stringify({ id: randomUUID(), model: "deepseek-flash",
      usage: { prompt_tokens: 250, completion_tokens: 26, total_tokens: 276 },
      choices: [{ finish_reason: "stop", message: { content: '{"summary":"想和宝宝专心相处","desire":"long","tags":["关系需求"]}' } }],
    }));
  } });
  const g = newRitual(randomUUID());
  const semantic = modelContext(g, "我想每周陪宝宝玩一会儿");
  assert.equal((await model.interpret("owner", "1", semantic)).status, "accepted");
  assert.equal((await model.interpret("owner", "1", semantic)).receipt.usage.total, 276);
  assert.equal((await model.interpret("owner", "2", semantic)).status, "unconfirmed");
  assert.equal((await model.interpret("owner", "3", semantic)).status, "blocked");
  assert.equal(calls, 2);
});
