import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as game from "../src/game.mjs";
import { createProduct } from "../src/product-server.mjs";

const require = createRequire(import.meta.url);
const root = new URL("../miniprogram/", import.meta.url);
const file = (name) => readFile(new URL(name, root), "utf8");
const requestContract = require("../miniprogram/lib/api.js");
const demos = require("../miniprogram/lib/demos.js");

test("微信开发配置没有项目凭据，开发回环与发布来源隔离，全部页面有真实处理函数", async () => {
  const app = JSON.parse(await file("app.json"));
  const config = JSON.parse(await file("project.config.json"));
  assert.equal(Object.prototype.hasOwnProperty.call(config, "appid"), false);
  assert.equal(config.setting.urlCheck, true);
  assert.equal(requestContract.platformOrigin(false), "http://127.0.0.1:4280");
  assert.equal(requestContract.platformOrigin(true), "");
  assert.equal(app.pages.length, 6);
  for (const page of app.pages) {
    const template = await file(page + ".wxml");
    const logic = await file(page + ".js");
    const events = [...template.matchAll(/\bbind(?:tap|submit|change)="(\w+)"/g)].map((match) => match[1]);
    assert.ok(events.length, page);
    for (const handler of new Set(events)) assert.match(logic, new RegExp(`\\b${handler}\\s*\\(`));
    JSON.parse(await file(page + ".json"));
    assert.doesNotMatch(template, /wx:if="\{\{false\}\}"|待实现/);
  }
  assert.deepEqual((await readdir(fileURLToPath(new URL("pages/", root)))).sort(),
    ["drill", "finance", "game", "home", "intake", "login"]);
});

test("请求持有当前产品会话，无持久化且不访问其它域", async () => {
  const sent = [];
  const token = "a".repeat(43);
  const fake = {
    request(options) {
      sent.push(options);
      options.success(options.url.endsWith("login") ?
        { statusCode: 200, header: { "Set-Cookie": "tracking=dummy, chicken_egg_orca_session=" + token + "; HttpOnly" }, data: { user: { id: "alice" } } } :
        { statusCode: 200, data: { records: [] } });
    },
    setStorageSync() { throw new Error("credentials may not be persisted"); },
  };
  const api = requestContract.createApi(fake, "http://127.0.0.1:4280");
  await assert.rejects(api.get("https://other.example/v1/home"), /无法使用/);
  assert.deepEqual(await api.login({ email: "alice@example.invalid", password: "test-password-only" }, false), { id: "alice" });
  await api.get("/v1/home");
  assert.equal(sent.at(-1).header.Cookie, "chicken_egg_orca_session=" + token);
  assert.equal(sent.at(-1).header.Referer, undefined);
  await api.logout();
  await api.get("/v1/home");
  assert.equal(sent.at(-1).header.Cookie, undefined);
  await assert.rejects(requestContract.createApi(fake, "").get("/v1/home"), /尚未设置/);
});

test("不登录的两条小程序演示与独立游戏规则逐分一致", () => {
  const step = (id, options) => options.reduce((run, option) => game.choose(run, run.nextChoice.id, option), game.startRun(id));
  const Y = [["usual", "bundle", "buy"], ["usual", "bundle", "skip"], ["six", "one", "skip"]];
  const F = [["pack"], ["trial"], ["wait"]];
  for (const [id, cases] of Object.entries({ Y01: Y, F01: F })) {
    assert.deepEqual(cases.map((choices) => step(id, choices).balanceMinor),
      demos[id].outcomes.map((item) => item.amountMinor));
  }
});

test("真实回环服务供小程序登录、读账、日历、提醒、两世界只读预览；登出后凭证不可查", async (t) => {
  const { server, worker } = createProduct({ allowRegistration: true, clock: () => new Date("2026-12-01T04:30:00Z") });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const nativeLike = {
    request(options) {
      // The decision logic runs against the real HTTP service. This fixture supplies transport, not rendering.
      fetch(options.url, { method: options.method, headers: options.header,
        body: options.data ? JSON.stringify(options.data) : undefined }).then(async (response) => {
        options.success({ statusCode: response.status,
          cookies: response.headers.getSetCookie(), header: Object.fromEntries(response.headers),
          data: await response.json() });
      }).catch(options.fail);
    },
  };
  const api = requestContract.createApi(nativeLike, "http://127.0.0.1:" + server.address().port);
  await assert.rejects(api.get("/v1/home"), (error) => error.status === 401);
  await api.login({ name: "小苗", email: "sprout@example.invalid", password: "a-test-password-only", adult: true }, true);
  const initial = await api.get("/v1/home");
  assert.equal(initial.needsHousehold, true);
  await api.post("/v1/households", { householdName: "小苗的账本" });
  const account = await api.post("/v1/accounts", { name: "日常", openingMinor: 420000, asOf: "2026-12-01", kind: "cash" }, api.newKey());
  const draft = await api.post("/v1/drafts", {
    description: "测试小票", amountMinor: 10000, kind: "expense", date: "2026-12-01", accountId: account.id,
    sourceKey: "fixture-source-receipt-482",
  }, api.newKey());
  const receipt = await api.post("/v1/drafts/" + draft.id + "/confirm", {
    version: draft.version, confirmDigest: draft.confirmDigest,
  }, api.newKey());
  const transactions = await api.get("/v1/transactions");
  assert.equal(transactions.transactions.length, 1);
  assert.equal((await api.get("/v1/transactions/" + transactions.transactions[0].id)).description, "测试小票");
  assert.ok(receipt);
  const timeline = await api.post("/v1/scenarios", { days: 14 });
  assert.equal(timeline.baseline.days.length, 14);
  await api.post("/v1/plans", { accountId: account.id, description: "今天的房租", amountMinor: 10000,
    date: "2026-12-01", kind: "expense", mandatory: true }, api.newKey());
  await api.post("/v1/mandates", { accountIds: [account.id], purposes: ["due"],
    expiresOn: "2026-12-02", schedule: "09:00" }, api.newKey());
  assert.deepEqual(worker.tick(), { emitted: 1, failures: [] });
  const [notice] = (await api.get("/v1/inbox")).items;
  assert.ok(notice.id.includes(":"));
  const originalPage = globalThis.Page;
  const originalApp = globalThis.getApp;
  let detailPage;
  globalThis.Page = (definition) => { detailPage = definition; };
  globalThis.getApp = () => ({ api });
  try {
    require("../miniprogram/pages/drill/index.js");
    const page = () => ({ ...detailPage, data: { ...detailPage.data }, setData(data) { Object.assign(this.data, data); } });
    const detail = page();
    detail.onLoad({ type: "notice", id: encodeURIComponent(notice.id) });
    await detail.onShow();
    assert.equal(detail.data.headline, notice.label);
    assert.ok(detail.data.rows.some(({ value }) => value === notice.id));
    const invalid = page();
    invalid.onLoad({ type: "notice", id: "../draft" });
    invalid.onShow();
    assert.match(invalid.data.error, /来源编号无效/);
  } finally {
    if (originalPage === undefined) delete globalThis.Page;
    else globalThis.Page = originalPage;
    if (originalApp === undefined) delete globalThis.getApp;
    else globalThis.getApp = originalApp;
  }
  const before = await api.get("/v1/home");
  const gameRun = await api.post("/v1/game/runs", { demo_id: "F01" }, api.newKey());
  const complete = await api.post("/v1/game/runs/" + gameRun.id + "/choices", {
    expected_version: gameRun.version, branch_id: gameRun.activeBranchId, node_id: gameRun.run.nextChoice.id, option_id: "trial",
  }, api.newKey());
  const action = complete.run.actions[0];
  assert.ok(action?.eventId);
  const proposed = await api.post("/v1/game/runs/" + complete.id + "/bridge-intents",
    { branch_id: complete.activeBranchId, event_id: action.eventId });
  const preview = await api.post("/v1/bridge-previews", proposed, api.newKey());
  assert.ok(preview.id && preview.plan);
  assert.equal((await api.get("/v1/home")).plans.length, before.plans.length);
  assert.equal((await api.get("/v1/home")).totalAvailableMinor, before.totalAvailableMinor);
  await api.logout();
  await assert.rejects(api.get("/v1/transactions/" + transactions.transactions[0].id), (error) => error.status === 401);
});
