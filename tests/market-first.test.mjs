import assert from "node:assert/strict";
import test from "node:test";
import {
  MARKET_FIRST_BUDGET_MINOR, MARKET_FIRST_ITEMS, chooseQuickMarket, finishQuickMarket,
  packQuickMarket, restoreQuickMarket, startQuickMarket,
} from "../src/market-first.mjs";

const pick = (run, action) => chooseQuickMarket(run, run.nextItem.id, action);

test("the first market card is immediately purchasable and every choice advances one item", () => {
  const start = startQuickMarket();
  assert.equal(start.position, 0);
  assert.equal(start.status, "shopping");
  assert.equal(start.openingMinor, 15000);
  assert.equal(start.nextItem.name, "青梅气泡饮");

  const first = pick(start, "buy");
  assert.equal(first.position, 1);
  assert.equal(first.balanceMinor, 13800);
  assert.equal(first.spentMinor, 1200);
  assert.equal(first.nextItem.name, "木刻小鸡印章");
  assert.equal(start.balanceMinor, 15000);

  const second = pick(first, "skip");
  assert.equal(second.position, 2);
  assert.equal(second.balanceMinor, 13800);
  assert.equal(second.nextItem.name, "田园野餐篮");
  assert.equal(second.boughtCount, 1);
  assert.deepEqual(second.decisions.map(({ item, action, amountMinor }) => [item.art, action, amountMinor]),
    [["drink", "buy", 1200], ["stamp", "skip", 0]]);
});

test("rapid same-item retries cannot apply to a later card", () => {
  const start = startQuickMarket();
  const item = start.nextItem.id;
  const first = chooseQuickMarket(start, item, "buy");
  assert.equal(chooseQuickMarket(first, item, "buy"), first);
  assert.equal(chooseQuickMarket(first, item, "skip"), first);
  assert.equal(chooseQuickMarket(first, "missing", "buy"), first);
  assert.throws(() => pick(first, "reserve"), TypeError);
});

test("insufficient balance blocks a purchase while skipping keeps the market playable", () => {
  let run = ["buy", "buy", "buy"].reduce(pick, startQuickMarket());
  assert.equal(run.balanceMinor, 3100);
  assert.equal(run.nextItem.name, "手工陶土花盆");
  assert.throws(() => pick(run, "buy"), RangeError);
  assert.equal(run.decisions.length, 3);

  run = pick(pick(pick(run, "skip"), "skip"), "buy");
  assert.equal(run.status, "finished");
  assert.equal(run.finishReason, "all-items");
  assert.equal(run.spentMinor, 14600);
  assert.equal(run.balanceMinor, 400);
  assert.equal(run.boughtCount, 4);
  assert.equal(run.nextItem, null);
});

test("an exact price match is payable and reaches zero balance without a negative entry", () => {
  const run = ["buy", "skip", "buy", "skip", "buy", "buy"].reduce(pick, startQuickMarket());
  assert.equal(run.balanceMinor, 0);
  assert.equal(run.spentMinor, 15000);
  assert.equal(run.position, 6);
  assert.equal(run.finishReason, "all-items");
});

test("leaving with nothing or skipping every item yields a zero-spend receipt", () => {
  const empty = finishQuickMarket(startQuickMarket());
  assert.equal(empty.spentMinor, 0);
  assert.equal(empty.balanceMinor, 15000);
  assert.equal(empty.finishReason, "early");
  assert.deepEqual(empty.decisions, []);
  assert.equal(finishQuickMarket(empty), empty);
  assert.equal(chooseQuickMarket(empty, MARKET_FIRST_ITEMS[0].id, "buy"), empty);

  const skipped = MARKET_FIRST_ITEMS.reduce((current) => pick(current, "skip"), startQuickMarket());
  assert.equal(skipped.spentMinor, 0);
  assert.equal(skipped.balanceMinor, 15000);
  assert.equal(skipped.finishReason, "all-items");
  assert.deepEqual(skipped.decisions.map(({ amountMinor }) => amountMinor), [0, 0, 0, 0, 0, 0]);
});

test("restoring a round replays only recognized choices against canonical prices", () => {
  const round = ["buy", "skip", "buy"].reduce(pick, startQuickMarket());
  assert.deepEqual(restoreQuickMarket(JSON.parse(JSON.stringify(packQuickMarket(round)))), round);
  assert.deepEqual(restoreQuickMarket(packQuickMarket(finishQuickMarket(round))), finishQuickMarket(round));
  assert.deepEqual(restoreQuickMarket(packQuickMarket(finishQuickMarket(startQuickMarket()))), finishQuickMarket(startQuickMarket()));

  const packed = packQuickMarket(round);
  assert.throws(() => restoreQuickMarket({ ...packed, version: 2 }), TypeError);
  assert.throws(() => restoreQuickMarket({ ...packed, balanceMinor: 999999 }), TypeError);
  assert.throws(() => restoreQuickMarket({ ...packed, decisions: [{ ...packed.decisions[0], amountMinor: 0 }] }), TypeError);
  assert.throws(() => restoreQuickMarket({ ...packed, decisions: [packed.decisions[1], ...packed.decisions] }), TypeError);
  assert.throws(() => restoreQuickMarket({ ...packed, decisions: [{ id: "plum-soda", action: "other" }] }), TypeError);
  assert.throws(() => restoreQuickMarket({ ...packed, decisions: MARKET_FIRST_ITEMS.map(({ id }) => ({ id, action: "buy" })) }), RangeError);
});

test("all reachable endings reconcile every receipt entry in cents", () => {
  let endings = 0;
  function verify(run) {
    const finished = finishQuickMarket(run);
    const spend = finished.decisions.reduce((total, { amountMinor }) => total + amountMinor, 0);
    assert.ok(finished.balanceMinor >= 0);
    assert.equal(finished.balanceMinor + spend, MARKET_FIRST_BUDGET_MINOR);
    assert.equal(finished.spentMinor, spend);
    assert.deepEqual(restoreQuickMarket(packQuickMarket(finished)), finished);
    endings++;
    if (run.status === "finished") return;
    verify(pick(run, "skip"));
    if (run.balanceMinor >= run.nextItem.priceMinor) verify(pick(run, "buy"));
  }
  verify(startQuickMarket());
  assert.ok(endings > 100);
});
