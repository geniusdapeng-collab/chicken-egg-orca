import assert from "node:assert/strict";
import { test } from "node:test";
import { amount, choose, packRun, restoreRun, rewind, startRun } from "../src/game.mjs";
import { lessonFor, trapFor } from "../src/demo/trap-lessons.mjs";

function play(cardId, choices, input) {
  let run = startRun(cardId, input);
  for (const id of choices) run = choose(run, run.nextChoice.id, id);
  return run;
}

function message(run, id, ...expected) {
  const result = lessonFor(run, id);
  assert(result);
  for (const text of expected) assert(result.outcome.includes(text), result.outcome);
  return result;
}

function shown(run, event, ...amounts) {
  return message(run, event, ...amounts.map((value) => amount(value * 100)));
}

test("a practice cue is optional and a lesson waits for a real simulation choice", () => {
  const current = startRun("Y01");
  assert.equal(typeof trapFor("Y01", "meals"), "string");
  assert.equal(trapFor("fake", "meals"), null);
  assert.equal(trapFor("toString", "meals"), null);
  assert.equal(lessonFor(current), null);
  assert.equal(lessonFor(current, "meals"), null);
  const played = choose(current, "meals", "six");
  assert.equal(lessonFor(played), null);
  assert.equal(lessonFor(played, "shopping"), null);
  assert.equal(lessonFor({ ...played, world: "real" }, "meals"), null);
  shown(played, "meals", 120);
});

test("small charges, checkout baskets, and a countdown report only what the player really paid", () => {
  shown(play("Y01", ["usual"]), "meals", 300);
  assert.match(shown(play("Y01", ["lunch-100000000000001"]), "meals", 40).outcome, /到目前/);
  const basket = shown(play("Y01", ["six", "bundle"]), "shopping", 420, 280);
  const single = shown(play("Y01", ["six", "one"]), "shopping", 140);
  assert.notEqual(basket.outcome, single.outcome);
  shown(play("Y01", ["usual", "bundle", "buy"]), undefined, 900);
  const waiting = play("Y01", ["usual", "bundle", "cool"]);
  assert.match(message(waiting, "coat").outcome, /过一晚.*还没有付/);
  const tomorrow = choose(waiting, "coat-next-day", "skip");
  assert.equal(message(tomorrow).rewindId, "coat-next-day");
  assert.match(message(tomorrow).outcome, /没有为外套出钱/);
});

test("an expected payday never pays for a coffee machine before money arrives", () => {
  const now = play("Y02", ["buy-now"]);
  assert.match(shown(now, undefined, 1300).outcome, /没扣款/);
  assert.match(message(play("Y02", ["wait-pay"]), "machine").outcome, /目前还没/);
  const late = play("Y02", ["wait-pay", "buy"], { variant: "salary-late" });
  assert.match(shown(late, undefined, 1300).outcome, /没扣款/);
  assert.match(shown(play("Y02", ["wait-pay", "buy"]), undefined, 1500).outcome, /实际付了/);
});

test("prepaid lessons use available attendance and keep still-due bills apart from payments", () => {
  const pack = play("F01", ["pack"]);
  const result = shown(pack, undefined, 960, 120, 600, 160);
  assert.match(result.outcome, /能去的 8 节/);
  assert.match(result.outcome, /应付/);
  assert.match(result.habit, /有效期.*退款/);
  assert.match(shown(play("F01", ["pack"], { variant: "makeup-classes" }), undefined, 960, 80).outcome, /12 节/);
  const empty = play("F01", ["pack"], { lessonDays: [] });
  assert.match(message(empty).outcome, /还没排出能到场/);
  assert.match(shown(play("F01", ["trial"]), undefined, 100).outcome, /先试一节/);
  const partial = play("F01", ["wait"], { variant: "missing-rent" });
  assert.equal(lessonFor(partial), null);
  assert.match(message(partial, "class").outcome, /资料待补/);
});

test("the pickup scene recognizes time as well as money and considers the chosen route", () => {
  const far = play("F02", ["fri", "far", "far", "far"]);
  const near = play("F02", ["fri", "near", "near", "near"]);
  assert.match(shown(far, undefined, 50, 150).outcome, /180 分钟/);
  assert.match(shown(near, undefined, 80, 240).outcome, /20 分钟/);
  assert.equal(lessonFor(near).rewindId, "pickup-fri");
});

test("emergency care has no prompt, lesson or detour until reimbursement is resolved", () => {
  assert.equal(trapFor("F03", "care"), null);
  assert.equal(trapFor("F03", "reimbursement"), null);
  const initial = startRun("F03");
  const paid = choose(initial, "care", "paid");
  assert.equal(lessonFor(initial), null);
  assert.equal(lessonFor(paid, "care"), null);
  assert.equal(lessonFor(paid, "reimbursement"), null);
  assert.equal(lessonFor(choose(initial, "care", "later")), null);
  const pending = choose(paid, "reimbursement", "pending");
  assert.match(shown(pending, undefined, 260, 240).outcome, /还在等/);
  const received = choose(paid, "reimbursement", "received");
  assert.equal(shown(received, undefined, 120, 260, 140, 360).rewindId, "reimbursement");
  assert.equal(lessonFor(received, "care"), null);
});

test("stock options distinguish required replenishment, later inventory checks and actual bulk spend", () => {
  const one = play("F04", ["one", "skip"]);
  const three = play("F04", ["three", "skip"]);
  const checked = play("F04", ["check", "checked"]);
  assert.match(shown(one, undefined, 60).outcome, /12 片/);
  assert.match(shown(three, undefined, 84, 144).outcome, /60 片/);
  assert.match(shown(checked, undefined, 60).outcome, /核对库存的提醒/);
  assert.equal(lessonFor(checked).rewindId, "bulk");
});

test("returns, available funds and statement fees keep their meaning across positive and negative paths", () => {
  assert.match(shown(play("L01", ["hatch"]), undefined, 10.1, 1020.1).outcome, /增加/);
  const down = play("L01", ["hatch"], { variant: "market-down" });
  assert.match(shown(down, undefined, 10.1, 999.9).outcome, /减少/);
  const locked = play("L02", ["600", "buy", "unlock"]);
  assert.match(shown(locked, "ticket", 200).outcome, /没扣款/);
  assert.match(shown(locked, undefined, 200, 600).outcome, /没有新增收益/);
  assert.match(message(play("L03", ["same", "double", "understand"]), "fee-review").outcome, /没有重复扣款/);
  const missing = play("L03", ["same", "detail"], { variant: "missing-fees" });
  assert.match(message(missing).outcome, /仍待核对/);
  assert.doesNotMatch(message(missing).outcome, /35|25/);
});

test("free trial and installment lessons show actual simulated charges and the full price", () => {
  const offer = play("Y03", ["trial"]);
  assert.match(message(offer, "trial-offer").outcome, /没有扣款/);
  const renewal = play("Y03", ["trial", "keep"]);
  assert.match(shown(renewal, undefined, 39).outcome, /第 8 日/);
  assert.match(message(play("Y03", ["trial", "cancel"])).outcome, /没有新增支出/);
  shown(play("Y03", ["trial", "switch-once"]), undefined, 29);
  shown(play("Y03", ["buy-once"]), undefined, 29);
  const installments = play("Y04", ["installments"]);
  assert.match(shown(installments, undefined, 99, 1188, 1080, 108).outcome, /12 期/);
  assert.match(shown(play("Y04", ["cash"]), undefined, 1080).outcome, /一次付款/);
  shown(play("Y04", ["skip"]), undefined, 0);
});

test("completed lessons reload, can rewind to a real decision and never mutate the original route", () => {
  const all = [
    ["Y01", ["six", "bundle", "reserve"]], ["Y02", ["wait-pay", "buy"]], ["Y03", ["trial", "keep"]],
    ["Y04", ["installments"]], ["F01", ["pack"]], ["F02", ["fri", "far", "near", "near"]],
    ["F03", ["paid", "received"]], ["F04", ["three", "checked"]], ["L01", ["keep"]],
    ["L02", ["600", "buy", "unlock"]], ["L03", ["same", "detail"]],
  ];
  for (const [cardId, decisions] of all) {
    const original = play(cardId, decisions);
    const frozen = JSON.stringify(original);
    const result = lessonFor(original);
    assert(result && result.title && result.habit, cardId);
    assert.deepEqual(lessonFor(restoreRun(packRun(original))), result, cardId);
    const replay = rewind(original, result.rewindId);
    assert.equal(replay.nextChoice.id, result.rewindId, cardId);
    const alternative = replay.nextChoice.options.find(({ id }) => id !== original.selections[result.rewindId]);
    assert(alternative, cardId);
    choose(replay, result.rewindId, alternative.id);
    assert.equal(JSON.stringify(original), frozen, cardId);
  }
});
