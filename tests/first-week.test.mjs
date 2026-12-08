import assert from "node:assert/strict";
import test from "node:test";
import { advanceFirstWeek, businessDay, createFirstWeek, firstWeekView, nextAffordable, restoreFirstWeek } from "../src/first-week.mjs";
import { chooseQuickMarket, startQuickMarket } from "../src/market-first.mjs";
const d1 = "2026-12-04";
const d2 = "2026-12-05";
const d3 = "2026-12-06";
const d7 = "2026-12-10";
const choose = (state, itemId, day = d1, action = "skip") => advanceFirstWeek(state, { type: "market-choice", itemId, action }, day);
const split = (state, ids, day = d1) => ids.reduce((current, id) => choose(current, id, day), state);
const place = (state, id, day = d1) => advanceFirstWeek(state, { type: "place-decoration", id }, day);

test("both buy and skip can start the first week and place a saved grass nest", () => {
  for (const action of ["buy", "skip"]) {
    const first = choose(createFirstWeek(), "plum-soda", d1, action);
    assert.equal(first.stamps, 1);
    assert.equal(firstWeekView(first, d1).decorations[0].ready, true);
    const placed = place(first, "grass-nest");
    assert.deepEqual(placed.decor, ["grass-nest"]);
    assert.equal(placed.stamps, 0);
    assert.equal(place(placed, "grass-nest"), placed);
    assert.deepEqual(restoreFirstWeek(JSON.parse(JSON.stringify(placed))), placed);
  }
});

test("first and third distinct stalls each earn a stamp within the day and wood sign spends two", () => {
  const first = choose(createFirstWeek(), "plum-soda");
  assert.equal(choose(first, "plum-soda"), first);
  let state = split(place(first, "grass-nest"), ["chick-stamp", "picnic-basket", "clay-pot", "paper-lantern"]);
  assert.equal(state.dailyEarned, 2);
  assert.equal(state.stamps, 1);
  assert.equal(place(state, "wood-sign"), state);
  state = choose(state, "plum-soda", d2);
  state = place(state, "wood-sign", d2);
  assert.deepEqual(state.decor, ["grass-nest", "wood-sign"]);
  assert.equal(state.stamps, 0);
  state = split(state, ["chick-stamp", "picnic-basket", "clay-pot"], d2);
  assert.equal(state.stamps, 0);
});

test("later orders are optional and can both be completed after skipping their opening days", () => {
  let state = choose(createFirstWeek(), "plum-soda");
  const breakfast = { type: "complete-visitor", id: "breakfast", optionId: "pair" };
  const purchase = { type: "complete-visitor", id: "group-buy", optionId: "single" };
  assert.equal(advanceFirstWeek(state, breakfast, d1), state);
  assert.equal(firstWeekView(state, d2).visitors[0].open, true);
  assert.equal(firstWeekView(state, d2).visitors[1].open, false);
  assert.equal(firstWeekView(state, d3).visitors[1].open, true);
  state = advanceFirstWeek(state, breakfast, d7);
  state = advanceFirstWeek(state, purchase, d7);
  assert.equal(advanceFirstWeek(state, breakfast, d7), state);
  const view = firstWeekView(state, d7);
  assert.equal(view.visitors[0].budget - view.visitors[0].selected.cost, 300);
  assert.equal(view.visitors[1].budget - view.visitors[1].selected.cost, 5300);
});

test("the atlas opens on day 7, retains categories across dates, and claims once", () => {
  const claim = { type: "claim-atlas" };
  let state = split(createFirstWeek(), ["plum-soda", "chick-stamp", "picnic-basket"]);
  assert.equal(advanceFirstWeek(state, claim, d1), state);
  assert.equal(firstWeekView(state, d7).atlas.count, 3);
  state = advanceFirstWeek(state, claim, d7);
  assert.equal(firstWeekView(state, d2).atlas.claimed, true);
  assert.equal(advanceFirstWeek(state, claim, d7), state);
  assert.deepEqual(restoreFirstWeek(JSON.parse(JSON.stringify(state))), state);
});

test("dates follow Shanghai midnight and rollback only uses the most recent known date", () => {
  assert.equal(businessDay(new Date("2026-12-03T15:59:59Z")), "2026-12-03");
  assert.equal(businessDay(new Date("2026-12-03T16:00:00Z")), "2026-12-04");
  const d1State = choose(createFirstWeek(), "plum-soda");
  const state = choose(d1State, "plum-soda", d3);
  assert.equal(choose(state, "plum-soda", d2), state);
  assert.equal(firstWeekView(state, d1).day, 3);
  assert.throws(() => restoreFirstWeek({ ...state, stamps: 50 }));
  assert.throws(() => businessDay("2026-02-31"));
});

test("the next affordable stall remains reachable after three purchases", () => {
  let round = startQuickMarket();
  for (let index = 0; index < 3; index++) round = chooseQuickMarket(round, round.nextItem.id, "buy");
  assert.equal(round.balanceMinor, 3100);
  assert.equal(round.nextItem.id, "clay-pot");
  assert.equal(nextAffordable(round).id, "paper-lantern");
});
