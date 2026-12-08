import assert from "node:assert/strict";
import { test } from "node:test";
import { amount, choose, compareRuns, rewind, startRun } from "../src/game.mjs";
import { storyMotion, storyStop } from "../src/demo/visuals.mjs";

function defaultY01() {
  let run = startRun("Y01");
  run = choose(run, "meals", "usual");
  run = choose(run, "shopping", "bundle");
  return choose(run, "coat", "buy");
}

test("Y01 首局 0、只改外套 900、改三项 1,360，演出不变", () => {
  const original = defaultY01();
  const coatOnly = choose(rewind(original, "coat"), "coat", "skip");
  let threeChoices = choose(rewind(original, "meals"), "meals", "six");
  threeChoices = choose(threeChoices, "shopping", "one");
  threeChoices = choose(threeChoices, "coat", "skip");

  assert.deepEqual([original.balanceMinor, coatOnly.balanceMinor, threeChoices.balanceMinor], [0, 90000, 136000]);
  assert.deepEqual(compareRuns(original, coatOnly).changes.map(({ id, differenceMinor }) => [id, differenceMinor]), [["coat", 90000]]);
  assert.deepEqual(compareRuns(original, threeChoices).changes.map(({ differenceMinor }) => differenceMinor), [18000, 28000, 90000]);
  for (const run of [original, coatOnly, threeChoices]) {
    assert.deepEqual(run.timeline.map(({ id }) => id), original.timeline.map(({ id }) => id));
    assert.equal(run.timeline.find(({ id }) => id === "concert").deltaMinor, -48000);
    assert.equal(run.world, "simulation");
  }
  assert.equal(original.selections.coat, "buy");
});

test("F01 整包遇到 160 元缺口且没有扣未付义务，另两路为 700 与 800", () => {
  const start = startRun("F01");
  const pack = choose(start, "class", "pack");
  const trial = choose(rewind(pack, "class"), "class", "trial");
  const wait = choose(rewind(pack, "class"), "class", "wait");
  assert.equal(start.balanceMinor, 420000);
  assert.deepEqual(pack.shortfall, { eventId: "essentials", day: "周六", dueMinor: 60000, missingMinor: 16000 });
  assert.deepEqual(pack.timeline.map(({ balanceMinor }) => balanceMinor), [324000, 44000, 44000]);
  assert.equal(pack.timeline.at(-1).deltaMinor, 0);
  assert.deepEqual([pack.status, trial.status, wait.status], ["shortfall", "settled", "settled"]);
  assert.deepEqual([trial.balanceMinor, wait.balanceMinor], [70000, 80000]);
  assert.equal(compareRuns(pack, trial).differenceMinor, 26000);
});

test("十次重生可复算，快照和各轮选择不互写", () => {
  const original = defaultY01();
  const saved = JSON.stringify(original);
  for (let count = 0; count < 10; count += 1) {
    const branch = rewind(original, "coat");
    assert.equal(branch.balanceMinor, 90000);
    assert.equal(choose(branch, "coat", "skip").balanceMinor, 90000);
    assert.equal(JSON.stringify(original), saved);
  }
  assert.throws(() => { original.timeline[0].balanceMinor = 1; }, TypeError);
  assert.throws(() => { original.selections.coat = "skip"; }, TypeError);
  assert.equal(startRun("F01").balanceMinor, 420000);
});

test("非法卡片、越时选择、未知选项与未到达节点明确拒绝", () => {
  assert.throws(() => startRun("toString"), RangeError);
  const run = startRun("Y01");
  assert.throws(() => choose(run, "coat", "skip"), /只能改变当前/);
  assert.throws(() => choose(run, "meals", "quiet"), /不属于当前事件/);
  assert.throws(() => rewind(run, "coat"), /还没有走到/);
  assert.throws(() => compareRuns(run, defaultY01()), /已结算路线/);
  assert.throws(() => amount(0.1), RangeError);
});

test("阶段与时点：咖啡机不扣缺口、工资晚到、照护报销、支出与时间各算各的", () => {
  const now = choose(startRun("Y02"), "machine", "buy-now");
  const waiting = choose(startRun("Y02"), "machine", "wait-pay");
  const salaryLate = choose(startRun("Y02", { variant: "salary-late" }), "machine", "wait-pay");
  assert.equal(now.timeline.find(({ id }) => id === "machine").optionalShortfallMinor, 130000);
  assert.equal(now.balanceMinor, 620000);
  const paid = choose(waiting, "machine-after-pay", "buy");
  const notPaid = choose(salaryLate, "machine-after-pay", "buy");
  assert.equal(paid.balanceMinor, 470000);
  assert.equal(notPaid.timeline.find(({ id }) => id === "machine-after-pay").optionalShortfallMinor, 130000);
  assert.equal(notPaid.balanceMinor, 620000);
  assert.equal(compareRuns(paid, notPaid).sameConditions, false);

  const care = (pickup) => {
    let run = choose(startRun("F02"), "dinner", "fri");
    for (const [index, day] of ["tue", "wed", "fri"].entries()) run = choose(run, "pickup-" + day, pickup[index]);
    return run;
  };
  const far = care(["far", "far", "far"]);
  const near = care(["near", "near", "near"]);
  const mixed = care(["far", "far", "near"]);
  assert.deepEqual([far.metrics.spentMinor, near.metrics.spentMinor, mixed.metrics.spentMinor], [15000, 24000, 18000]);
  assert.deepEqual([far.metrics.minutes, near.metrics.minutes, mixed.metrics.minutes], [180, 60, 140]);
  const emergency = choose(startRun("F03"), "care", "paid");
  assert.equal(emergency.balanceMinor, 24000);
  const reimbursed = choose(emergency, "reimbursement", "received");
  assert.equal(reimbursed.balanceMinor, 36000);
  assert.equal(reimbursed.metrics.spentMinor - reimbursed.metrics.reimbursedMinor, 14000);
  assert.deepEqual(reimbursed.actions, []);
});

test("库存、流动性与练习复利均保持整数分与模拟边界", async () => {
  const { simulationBridge } = await import("../src/game.mjs");
  const stock = (option) => choose(choose(startRun("F04"), "bulk", option), "stock-check", "skip");
  assert.equal(stock("one").metrics.stock, 12);
  assert.equal(stock("three").metrics.stock, 60);
  assert.equal(stock("three").metrics.spentMinor - stock("one").metrics.spentMinor, 8400);
  const market = (variant, option) => choose(startRun("L01", variant ? { variant } : {}), "egg", option);
  assert.deepEqual(["keep", "hatch"].map((option) => market(null, option).balanceMinor), [102000, 102010]);
  assert.deepEqual(["keep", "hatch"].map((option) => market("market-down", option).balanceMinor), [100000, 99990]);

  const liquid = (locked) => choose(choose(startRun("L02"), "liquidity", locked), "ticket", "buy");
  const noTicket = liquid("600");
  const ticket = liquid("400");
  assert.deepEqual([noTicket.metrics.ticketMissingMinor, ticket.metrics.ticketMissingMinor], [20000, 0]);
  assert.deepEqual([noTicket.balanceMinor, ticket.balanceMinor], [40000, 0]);
  assert.deepEqual([choose(noTicket, "maturity", "unlock").balanceMinor, choose(ticket, "maturity", "unlock").balanceMinor], [100000, 40000]);
  const fees = choose(choose(startRun("L03"), "fees", "a"), "fee-review", "understand");
  assert.equal(fees.status, "settled");
  assert.deepEqual(simulationBridge(fees, "fee-review", "game/lesson/a"), {
    title: "核对已持有账户的费用", amountMinor: null, sourceKey: "game/lesson/a",
  });
});

test("开局支持 0、未知和愿望文本，必付或可选缺口分别处理", async () => {
  const { parseAmount } = await import("../src/game.mjs");
  const source = startRun("F01", { openingMinor: 0, wish: "带🐥去看海<script>" });
  assert.equal(source.input.wish, "带🐥去看海<script>");
  const unpaid = choose(source, "class", "wait");
  assert.equal(unpaid.status, "shortfall");
  assert.equal(unpaid.balanceMinor, 0);
  assert.equal(unpaid.shortfall.dueMinor, 280000);
  const missing = choose(startRun("F01", { variant: "missing-rent" }), "class", "pack");
  assert.equal(missing.status, "incomplete");
  assert.equal(missing.shortfall, null);
  assert.equal(missing.balanceMinor, 324000);
  const unavailableSalary = startRun("Y01", { incomeMinor: null });
  assert.equal(unavailableSalary.status, "incomplete");
  assert.equal(parseAmount("86.50"), 8650);
  assert.equal(parseAmount(" 0.01 "), 1);
  assert.throws(() => parseAmount("-1"), RangeError);
  assert.throws(() => parseAmount("1.001"), RangeError);
  assert.throws(() => startRun("Y01", { payday: 32 }), RangeError);
  assert.throws(() => startRun("F01", { connectedAccount: "external" }), TypeError);
  const cold = choose(rewind(defaultY01(), "coat"), "coat", "cool");
  assert.equal(cold.nextChoice.day, "第 31 日");
  assert.equal(choose(cold, "coat-next-day", "skip").balanceMinor, 90000);
});

test("工资和必扣同日的两个明确假设分开演练", () => {
  const credited = startRun("Y01", { payday: 5, sameDayOrder: "credit-first" });
  const pending = startRun("Y01", { payday: 5, sameDayOrder: "debit-first" });
  assert.equal(credited.status, "playing");
  assert.equal(credited.balanceMinor, 360000);
  assert.equal(credited.timeline[0].id, "payday");
  assert.equal(pending.status, "shortfall");
  assert.equal(pending.shortfall.eventId, "rent");
  assert.equal(pending.shortfall.missingMinor, 240000);
  assert.equal(pending.balanceMinor, 0);
});

test("当前内容更新后可读回锁定的旧卡包", async () => {
  const { packRun, restoreRun } = await import("../src/game.mjs");
  const advance = (run) => choose(choose(run, "meals", "usual"), "shopping", "bundle");
  const old = advance(startRun("Y01", {}, 1));
  const latest = advance(startRun("Y01"));
  assert.equal(old.packVersion, 1);
  assert.equal(old.nextChoice.help, undefined);
  assert.equal(latest.packVersion, 3);
  assert.match(latest.nextChoice.help, /打开日历/);
  assert.deepEqual(restoreRun(packRun(old)), old);
  assert.equal(choose(old, "coat", "skip").balanceMinor, 90000);
  assert.throws(() => startRun("Y01", {}, 4), RangeError);
});


test("地图读到必付来源，重生回原节点，收蛋与孵化分开，急需照护始终静止", () => {
  const starting = startRun("Y01");
  assert.deepEqual(starting.timeline.filter(({ required }) => required).map(({ id, deltaMinor }) => [id, deltaMinor]), [["rent", -240000]]);
  assert.equal(storyStop(starting), "bills");
  assert.equal(storyMotion(null, starting).effect, "travel");
  const settled = defaultY01();
  const buying = rewind(settled, "coat");
  assert.deepEqual(storyMotion(settled, buying, true), { from: "end", stop: "choice", effect: "rewind" });
  assert.deepEqual(storyMotion(buying, settled), { from: "choice", stop: "end", effect: "settle" });
  const lesson = startRun("L01");
  assert.equal(storyMotion(null, lesson).effect, "egg");
  assert.equal(storyMotion(lesson, choose(lesson, "egg", "keep")).effect, "egg");
  assert.equal(storyMotion(lesson, choose(lesson, "egg", "hatch")).effect, "hatch");
  const care = startRun("F03");
  assert.equal(storyMotion(null, care).effect, undefined);
  assert.equal(storyMotion(care, choose(care, "care", "paid")).effect, undefined);
});


test("新版午餐日历逐日演练，保存和重生保持原版与原条件", async () => {
  const { packRun, restoreRun } = await import("../src/game.mjs");
  const original = startRun("Y01");
  const choice = "lunch-101111110000001";
  const scheduled = choose(original, "meals", choice);
  assert.equal(scheduled.nextChoice.id, "shopping");
  assert.deepEqual(scheduled.timeline.filter(({ id }) => id.startsWith("lunch-")).map(({ day, deltaMinor }) =>
    [day, deltaMinor]), [7, 9, 10, 11, 12, 13, 14, 21].map((day) => [`第 ${day} 日`, -2000]));
  const close = (run) => choose(choose(run, "shopping", "one"), "coat", "skip");
  const tracked = close(scheduled);
  assert.equal(tracked.balanceMinor, 132000);
  assert.deepEqual(restoreRun(packRun(tracked)), tracked);
  const edited = close(choose(rewind(tracked, "meals"), "meals", "lunch-101111110000000"));
  assert.equal(compareRuns(tracked, edited).sameConditions, true);
  assert.equal(compareRuns(tracked, edited).differenceMinor, 2000);
  assert.equal(tracked.selections.meals, choice);
  assert.throws(() => choose(startRun("Y01", {}, 2), "meals", choice), /不属于/);
  assert.throws(() => choose(original, "meals", "lunch-101"), /不属于/);
});
