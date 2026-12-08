import assert from "node:assert/strict";
import test from "node:test";
import { createWeekStudy, STUDY_KEY } from "../src/first-week-study.mjs";

function fixture() {
  const map = new Map();
  const storage = { getItem: (key) => map.get(key), setItem: (key, raw) => map.set(key, raw), removeItem: (key) => map.delete(key) };
  let counter = 0;
  let time = 20;
  let date = new Date("2026-12-04T10:00:00+08:00");
  const study = createWeekStudy({ storage, id: () => "sample-" + ++counter, clock: () => date, timer: () => time });
  return { study, map, clock: (next) => { date = new Date(next); }, elapsed: (next) => { time = next; } };
}

test("records only consented, enumerated study events and withdrawal erases them", () => {
  const { study, map, elapsed } = fixture();
  assert.equal(study.record("opened", { fresh: true, day: 1 }), false);
  assert.equal(map.size, 0);
  assert.equal(study.enable(), true);
  elapsed(70);
  assert.equal(study.record("opened", { fresh: true, day: 1 }, { once: true }), true);
  assert.equal(study.record("opened", { fresh: true, day: 1 }, { once: true }), false);
  assert.equal(study.read().events[0].elapsedMs, 50);
  assert.throws(() => study.record("choice", { slot: 2, action: "buy", email: "private@example.test" }));
  assert.throws(() => study.record("growth", { part: "real payout" }));
  assert.equal(study.revoke(), true);
  assert.equal(map.has(STUDY_KEY), false);
});

test("commercial concept is tracked only as same-day hypothetical consented choice", () => {
  const { study, clock } = fixture();
  study.enable();
  assert.equal(study.answered(), false);
  study.record("ad_option_shown");
  study.record("ad_option_selected", { answer: "decline" });
  assert.equal(study.answered(), true);
  clock("2026-12-05T10:00:00+08:00");
  assert.equal(study.answered(), false);
});
