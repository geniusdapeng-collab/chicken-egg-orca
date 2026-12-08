import assert from "node:assert/strict";
import { test } from "node:test";
import { check, ServiceError } from "../src/service/error.mjs";
import { registerGameRoutes, validateGameBridge } from "../src/service/game-routes.mjs";
import { Store } from "../src/service/store.mjs";

function setup(t) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const routes = [];
  let balance = 420000;
  let permitted = true;
  const finance = {
    getBalances(actor, { purpose, accountIds }) {
      assert.equal(purpose, "simulation");
      if (!permitted || actor !== "player-a" || !accountIds.every((accountId) => accountId === "cash-a")) {
        throw new ServiceError(404, "not_found", "不可见账户");
      }
      return { accounts: [{ id: "cash-a", kind: "cash", currency: "CNY", availableMinor: balance,
        name: "Private account name", source: "required view only" }], asOf: "2026-12-01T00:00:00.000Z" };
    },
  };
  registerGameRoutes({
    route: (method, path, run, options) => routes.push({ method, path: new RegExp(`^${path}$`), run, options }),
    resource: (name) => `(?<${name}>[a-zA-Z0-9-]+)`, store, check, finance,
    clock: () => new Date("2026-12-01T00:00:00.000Z"),
  });
  let keyCounter = 0;
  const api = async (method, path, body, actor = "player-a", suppliedKey) => {
    const url = new URL(path, "http://example.test");
    const route = routes.find((entry) => entry.method === method && entry.path.test(url.pathname));
    assert.ok(route, path);
    const params = route.path.exec(url.pathname).groups;
    const key = suppliedKey ?? ("test-key-" + ++keyCounter);
    return route.run({ actor, params, url, data: async () => body, key: () => key });
  };
  return { api, store, finance, setBalance: (next) => { balance = next; }, revoke: () => { permitted = false; } };
}

test("formal game API stores immutable snapshots and enforces request version under conflict", async (t) => {
  const { api, store, setBalance } = setup(t);
  const placement = await api("POST", "/v1/game/snapshots", { account_ids: ["cash-a"], allowed_fields: ["opening_balance_minor"] });
  assert.equal(placement.authorizedAsOf, undefined);
  const base = await api("POST", "/v1/game/runs", { script_id: "F01", snapshot_id: placement.id, allowed_fields: ["opening_balance_minor"] });
  assert.equal(base.run.openingMinor, 420000);
  assert.equal(base.authorizedAsOf, "2026-12-01T00:00:00.000Z");
  assert.equal(JSON.stringify(base).includes("Private account name"), false);
  assert.equal(JSON.stringify(base).includes("cash-a"), false);
  setBalance(222000);
  const route = "/v1/game/runs/" + base.id;
  const move = { expected_version: 1, node_id: "class", option_id: "pack" };
  const simultaneous = await Promise.allSettled([
    api("POST", route + "/choices", move, "player-a", "same-operation"),
    api("POST", route + "/choices", { ...move, option_id: "trial" }, "player-a", "another-operation"),
  ]);
  assert.equal(simultaneous.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(simultaneous[1].reason.status, 409);
  const settled = simultaneous[0].value;
  assert.equal(settled.run.balanceMinor, 44000);
  assert.equal(settled.run.shortfall.missingMinor, 16000);
  const reread = await api("POST", route + "/choices", move, "player-a", "same-operation");
  assert.equal(reread.version, 2);
  let version = settled.version;
  for (let count = 0; count < 10; count++) {
    const branch = await api("POST", route + "/branches", {
      expected_version: version, branch_id: settled.activeBranchId, mode: "from_choice", savepoint_id: "class",
    });
    assert.equal(branch.run.balanceMinor, 420000);
    const second = await api("POST", route + "/choices", { expected_version: branch.version, node_id: "class", option_id: "trial" });
    assert.equal(second.run.balanceMinor, 70000);
    version = second.version;
  }
  assert.equal(store.list("ledger", "player-a").length, 0);
  assert.equal((await api("GET", route + "?branch_id=" + settled.activeBranchId)).run.shortfall.dueMinor, 60000);
});

test("formal game API rechecks current scope before read, mutate, and idempotent replay", async (t) => {
  const { api, store, finance, revoke } = setup(t);
  const placement = await api("POST", "/v1/game/snapshots", { account_ids: ["cash-a"], allowed_fields: ["opening_balance_minor"] });
  const base = await api("POST", "/v1/game/runs", { script_id: "F01", snapshot_id: placement.id, allowed_fields: ["opening_balance_minor"] });
  const route = "/v1/game/runs/" + base.id;
  await assert.rejects(api("GET", route, null, "player-b"), { status: 404 });
  const move = { expected_version: 1, node_id: "class", option_id: "trial" };
  const finished = await api("POST", route + "/choices", move, "player-a", "stable-replay");
  const bridge = await api("POST", route + "/bridge-intents", { branch_id: finished.activeBranchId, event_id: "class" });
  assert.equal(bridge.amountMinor, 10000);
  assert.deepEqual(Object.keys(bridge), ["title", "amountMinor", "sourceKey"]);
  assert.equal(validateGameBridge({ store, finance, actor: "player-a", sourceKey: bridge.sourceKey }).title, "画画体验课");
  revoke();
  assert.throws(() => validateGameBridge({ store, finance, actor: "player-a", sourceKey: bridge.sourceKey }), { status: 403 });
  await assert.rejects(api("POST", route + "/bridge-intents", { branch_id: finished.activeBranchId, event_id: "class" }), { status: 403 });
  const stopped = await api("GET", route);
  assert.equal(stopped.status, "snapshot_revoked");
  assert.deepEqual(Object.keys(stopped), ["id", "world", "status", "message"]);
  await assert.rejects(api("POST", route + "/choices", move, "player-a", "stable-replay"), { status: 403 });
  const demonstration = await api("POST", "/v1/game/runs", { demo_id: "F01" });
  assert.equal(demonstration.run.balanceMinor, 420000);
});

test("game inputs distinguish private snapshot fields from zero, wrong choices and explicit local adoption", async (t) => {
  const { api } = setup(t);
  await assert.rejects(api("POST", "/v1/game/snapshots", { account_ids: ["cash-a"], allowed_fields: ["transactions"] }), { status: 422 });
  await assert.rejects(api("POST", "/v1/game/runs", { script_id: "F01", opening_balance_minor: -1 }), { status: 422 });
  const zero = await api("POST", "/v1/game/runs", { script_id: "F01", opening_balance_minor: 0 });
  assert.equal(zero.run.balanceMinor, 0);
  assert.equal(zero.run.nextChoice.id, "class");
  await assert.rejects(api("POST", "/v1/game/runs/" + zero.id + "/choices",
    { expected_version: 1, node_id: "unknown", option_id: "outer" }), { status: 422 });
  const inputs = { mode: "adopt_local", local_save_id: "local-4", script_id: "Y01", script_version: 1,
    starting_inputs: { wish: "去看海🐥" }, choices: [{ node_id: "meals", option_id: "six" }] };
  const remote = await api("POST", "/v1/game/runs", inputs);
  assert.equal(remote.run.nextChoice.id, "shopping");
  assert.equal((await api("POST", "/v1/game/runs", inputs)).id, remote.id);
  await assert.rejects(api("POST", "/v1/game/runs", { ...inputs, starting_inputs: { snapshotId: "forged-account" } }), { status: 422 });
});

test("product HTTP rejects a previously valid bridge once a real account grant is revoked", async (t) => {
  const { createProduct } = await import("../src/product-server.mjs");
  const app = createProduct({ allowRegistration: true });
  app.server.listen(0, "127.0.0.1");
  await new Promise((resolve) => app.server.once("listening", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const origin = "http://127.0.0.1:" + app.server.address().port;
  const make = async (path, { method = "GET", user, body } = {}) => {
    const response = await fetch(origin + path, { method, headers: {
      ...(user && { Cookie: user.cookie }), ...(body && { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }),
    }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0], body: await response.json() };
  };
  const register = async (id) => {
    const result = await make("/v1/auth/register", { method: "POST",
      body: { email: id + "@synthetic.example.test", name: id, password: "generated synthetic sample", adult: true } });
    assert.equal(result.status, 201);
    return { id: result.body.user.id, cookie: result.cookie };
  };
  const accountOwner = await register("owner");
  const sharee = await register("viewer");
  assert.equal((await make("/v1/households", { method: "POST", user: accountOwner, body: { householdName: "synthetic" } })).status, 201);
  const cash = await make("/v1/accounts", { method: "POST", user: accountOwner,
    body: { name: "synthetic balance", kind: "cash", openingMinor: 420000 } });
  assert.equal(cash.status, 201);
  const invitation = app.finance.createInvitation(accountOwner.id, { userId: sharee.id });
  app.finance.acceptInvitation(sharee.id, { token: invitation.token });
  const grant = app.finance.grantAccount(accountOwner.id, { accountId: cash.body.id, userId: sharee.id,
    permissions: ["view"], purposes: ["simulation"] });

  const create = (path, body) => make(path, { method: "POST", user: sharee, body });
  const allowed = ["opening_balance_minor"];
  const screenshot = await create("/v1/game/snapshots", { account_ids: [cash.body.id], allowed_fields: allowed });
  assert.equal(screenshot.status, 201, JSON.stringify(screenshot.body));
  const start = await create("/v1/game/runs", { script_id: "F01", snapshot_id: screenshot.body.id, allowed_fields: allowed });
  assert.equal(start.body.run.balanceMinor, 420000);
  const runPath = "/v1/game/runs/" + start.body.id;
  const ending = await create(runPath + "/choices", { expected_version: 1, node_id: "class", option_id: "trial" });
  assert.equal(ending.body.run.balanceMinor, 70000);
  const transfer = await create(runPath + "/bridge-intents", { branch_id: ending.body.activeBranchId, event_id: "class" });
  assert.equal(transfer.body.amountMinor, 10000);
  const preview = await create("/v1/bridge-previews", transfer.body);
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  app.finance.revokeAccount(accountOwner.id, { grantId: grant.id, version: grant.version });
  assert.equal((await make(runPath, { user: sharee })).body.status, "snapshot_revoked");
  assert.equal((await create("/v1/bridge-previews/" + preview.body.id + "/confirm", { expectedVersion: 1 })).status, 403);
  const own = await make("/v1/home", { user: accountOwner });
  assert.equal(own.body.balances.totalAvailableMinor, 420000);
  assert.equal(own.body.plans.length, 0);
});

test("confirmed group checkout review creates only a title-only plan through product HTTP", async (t) => {
  const { createProduct } = await import("../src/product-server.mjs");
  const app = createProduct({ allowRegistration: true });
  app.server.listen(0, "127.0.0.1");
  await new Promise((resolve) => app.server.once("listening", resolve));
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const origin = "http://127.0.0.1:" + app.server.address().port;
  let cookie;
  const send = async (path, body) => {
    const response = await fetch(origin + path, { method: body ? "POST" : "GET", headers: {
      ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }),
    }, ...(body && { body: JSON.stringify(body) }) });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return { status: response.status, body: await response.json() };
  };
  const register = await send("/v1/auth/register",
    { email: "group-checkout@synthetic.example.test", name: "synthetic", password: "generated synthetic sample", adult: true });
  assert.equal(register.status, 201);
  assert.equal((await send("/v1/households", { householdName: "synthetic group checkout" })).status, 201);
  assert.equal((await send("/v1/accounts", { name: "synthetic cash", kind: "cash", openingMinor: 420000 })).status, 201);

  const start = await send("/v1/game/runs", { demo_id: "F05" });
  assert.equal(start.status, 201);
  const path = "/v1/game/runs/" + start.body.id;
  const finish = await send(path + "/choices", { expected_version: 1, node_id: "group-order", option_id: "bundle" });
  assert.equal(finish.status, 200);
  assert.equal(finish.body.run.balanceMinor, 17100);
  const reviewRequest = { branch_id: finish.body.activeBranchId, event_id: "group-order" };
  const review = await send(path + "/bridge-intents", reviewRequest);
  assert.equal(review.status, 200);
  assert.equal(review.body.amountMinor, null);
  const preview = await send("/v1/bridge-previews", review.body);
  assert.equal(preview.status, 201);
  assert.equal(preview.body.planned, false);
  assert.equal(preview.body.plan.amountMinor, null);
  const homeBeforeConfirm = (await send("/v1/home")).body;
  assert.equal(homeBeforeConfirm.plans.length, 0);
  assert.equal(homeBeforeConfirm.balances.totalAvailableMinor, 420000);
  const confirm = await send("/v1/bridge-previews/" + preview.body.id + "/confirm", {
    version: preview.body.version, confirmDigest: preview.body.confirmDigest,
    realSnapshotVersion: preview.body.realSnapshotVersion,
  });
  assert.equal(confirm.status, 201);
  assert.equal(confirm.body.plan.amountMinor, null);
  const homeAfterConfirm = (await send("/v1/home")).body;
  assert.equal(homeAfterConfirm.plans.length, 1);
  assert.equal(homeAfterConfirm.balances.totalAvailableMinor, 420000);
});
