import assert from "node:assert/strict";
import { test } from "node:test";
import { choose, packRun, restoreRun, simulationBridge, startRun } from "../src/game.mjs";
import {
  addRun, allocateSimulation, allocationAvailable, branchRun, chooseInSave, mergeSaves,
  newSave, openEvidence, selectBranch, selectRun, selectedRun, setRoles, validateSave,
} from "../src/game-save.mjs";

const localReload = (value) => validateSave(JSON.parse(JSON.stringify(value)));

test("choosing to keep money for the wish feeds the simulated branch once", () => {
  let first = addRun(newSave(), "Y01", { wish: "和家人去看海", goalMinor: 120000 });
  first = chooseInSave(first, "meals", "six");
  first = chooseInSave(first, "shopping", "one");
  assert.deepEqual(first.allocations, []);
  const saved = localReload(chooseInSave(first, "coat", "reserve"));
  const { group, active, run } = selectedRun(saved);
  assert.equal(run.balanceMinor, 136000);
  assert.deepEqual(saved.allocations, [{ id: active.id, runId: group.id, branchId: active.id, minor: 120000 }]);
  assert.equal(allocationAvailable(saved), 16000);
  assert.throws(() => chooseInSave(saved, "coat", "reserve"), /只能改变当前/);
  const previous = localReload(chooseInSave(branchRun(saved, "coat"), "coat", "skip"));
  assert.deepEqual(previous.allocations, saved.allocations);
  assert.equal(allocationAvailable(previous), 136000);
  assert.equal(allocationAvailable(selectBranch(previous, active.id)), 16000);
});

test("a repeated reserve on two devices merges once and may not exceed remaining game money", () => {
  let first = addRun(newSave(), "Y01", { wish: "一顿团圆饭", goalMinor: 170000 });
  first = chooseInSave(first, "meals", "usual");
  first = chooseInSave(first, "shopping", "bundle");
  const onOneDevice = chooseInSave(first, "coat", "reserve");
  const onAnotherDevice = chooseInSave(localReload(first), "coat", "reserve");
  const merged = mergeSaves(onOneDevice, onAnotherDevice);
  assert.equal(merged.allocations.length, 1);
  assert.equal(merged.allocations[0].minor, 90000);
  assert.equal(allocationAvailable(merged), 0);
  assert.throws(() => allocateSimulation(merged, 1), RangeError);
});

test("different offline routes keep their own reserves when one route becomes a fork", () => {
  const first = addRun(newSave(), "Y01", { wish: "和家人去看海", goalMinor: 120000 });
  const play = (meal, shopping) => {
    let saved = chooseInSave(localReload(first), "meals", meal);
    saved = chooseInSave(saved, "shopping", shopping);
    return chooseInSave(saved, "coat", "reserve");
  };
  const merged = localReload(mergeSaves(play("usual", "bundle"), play("six", "one")));
  const { group } = selectedRun(merged);
  assert.equal(group.branches.length, 2);
  assert.deepEqual(merged.allocations, [
    { id: group.branches[0].id, runId: group.id, branchId: group.branches[0].id, minor: 90000 },
    { id: group.branches[1].id, runId: group.id, branchId: group.branches[1].id, minor: 120000 },
  ]);
  assert.equal(allocationAvailable(selectBranch(merged, group.branches[1].id)), 16000);
});

test("reload keeps stable event package and branches, with immutable choices before the fork", () => {
  let save = addRun(newSave(), "Y01", { incomeMinor: 600000, wish: "带🐥去看海" });
  for (const [event, option] of [["meals", "usual"], ["shopping", "bundle"], ["coat", "buy"]]) {
    save = chooseInSave(save, event, option);
  }
  const { group, active: original } = selectedRun(save);
  save = openEvidence(save, "replay");
  const first = branchRun(save, "coat");
  save = chooseInSave(localReload(first), "coat", "skip");
  assert.equal(selectedRun(save).run.balanceMinor, 90000);
  assert.deepEqual(save.stamps, ["one"]);
  save = openEvidence(save, "comparison", original.id);
  assert.deepEqual(save.stamps, ["one", "two"]);
  assert.equal(openEvidence(save, "comparison", original.id), save);
  save = selectBranch(localReload(save), original.id);
  assert.equal(selectedRun(save).run.balanceMinor, 0);
  assert.equal(selectedRun(save).run.input.wish, "带🐥去看海");
  assert.equal(selectedRun(save).group.id, group.id);
  const mismatched = structuredClone(save);
  mismatched.runs[0].branches[1].run.selections.meals = "six";
  assert.throws(() => validateSave(mismatched), /复活点之前/);
});

test("zero-finance player can get all four free story stamps and provenance stays simulated", () => {
  let save = addRun(newSave(), "F01", { openingMinor: 0 });
  save = chooseInSave(save, "class", "wait");
  const { active: original } = selectedRun(save);
  save = openEvidence(save, "replay");
  save = branchRun(save, "class");
  save = chooseInSave(save, "class", "later");
  save = openEvidence(save, "comparison", original.id);
  assert.deepEqual(save.stamps, ["family", "one", "two"]);
  assert.equal(allocationAvailable(save), 0);
  save = allocateSimulation(save, 6000, true);
  assert.equal(allocationAvailable(save, true), 0);
  assert.throws(() => allocateSimulation(save, 1, true), RangeError);
  assert.equal(selectedRun(save).run.balanceMinor, 0);
  save = openEvidence(save, "allocation");
  save = addRun(save, "L01");
  save = chooseInSave(save, "egg", "keep");
  const { active: preserved } = selectedRun(save);
  save = branchRun(save, "egg");
  save = chooseInSave(save, "egg", "hatch");
  save = openEvidence(save, "comparison", preserved.id);
  assert.deepEqual(localReload(save).stamps, ["family", "one", "two", "three", "four"]);
  assert.deepEqual(restoreRun(packRun(selectedRun(save).run)), selectedRun(save).run);
});

test("sync preserves the current remote choice and forks the device's conflicting choice", () => {
  const initial = addRun(newSave(), "F01");
  const a = chooseInSave(initial, "class", "trial");
  let b = chooseInSave(initial, "class", "wait");
  b = allocateSimulation(b, 6000);
  const result = mergeSaves(a, b);
  const { group, run } = selectedRun(result);
  assert.equal(run.selections.class, "trial");
  assert.equal(group.branches.length, 2);
  assert.equal(group.branches[1].startAt, "payday");
  const alternate = selectedRun(selectBranch(result, group.branches[1].id)).run;
  assert.equal(alternate.selections.class, "wait");
  assert.equal(restoreRun(group.branches[1].run).balanceMinor, 80000);
  assert.equal(result.allocations[0].branchId, group.branches[1].id);
  assert.deepEqual(localReload(result), result);
});

test("save validation only permits rehearsals; bridge serializes only a suggested title and amount", () => {
  let save = addRun(newSave(), "F01");
  save = setRoles(chooseInSave(save, "class", "trial"), false);
  assert.equal(localReload(save).preferences.roles, false);
  assert.equal(selectRun(save, save.activeId), save);
  const tampered = structuredClone(save);
  tampered.runs[0].branches[0].run.input.snapshotId = "private-real-reference";
  assert.throws(() => validateSave(tampered), /开局字段/);
  const other = structuredClone(save);
  other.runs[0].branches[0].run.selections.impossible = "option";
  assert.throws(() => validateSave(other), /事件顺序/);
  const { group, active, run } = selectedRun(save);
  const sourceKey = "game:" + group.id + ":" + active.id + ":class";
  assert.deepEqual(Object.keys(simulationBridge(run, "class", sourceKey)), ["title", "amountMinor", "sourceKey"]);
  assert.equal(simulationBridge(run, "class", sourceKey).amountMinor, 10000);
  assert.throws(() => simulationBridge(startRun("F01"), "class", "raw:value"), RangeError);
  assert.throws(() => simulationBridge(run, "class", "?embedded=value&private=yes"), RangeError);
  const real = { ...startRun("F01"), world: "real" };
  assert.throws(() => choose(real, "class", "trial"), RangeError);
});

test("entered course dates become distinct scenario, fee correction preserves one deduction", () => {
  const base = choose(startRun("F01"), "class", "trial");
  const custom = startRun("F01", { variant: "custom-attendance", lessonDays: [1, 7] });
  assert.deepEqual(custom.nextChoice.agenda.flatMap((lesson, index) => lesson.available ? [index + 1] : []), [1, 7]);
  assert.equal(choose(custom, "class", "trial").balanceMinor, base.balanceMinor);
  assert.throws(() => startRun("F01", { lessonDays: [13] }), /课程日期/);
  assert.throws(() => startRun("F01", { lessonDays: [1, 1] }), /课程日期/);
  const statement = choose(choose(startRun("L03"), "fees", "b"), "fee-review", "double");
  assert.equal(statement.nextChoice.id, "fee-corrected");
  assert.equal(choose(statement, "fee-corrected", "understand").timeline.every(({ deltaMinor }) => deltaMinor === 0), true);
});


test("打开复利支线后，仍可把愿望鸡舍的新增留存记到原演练分支", () => {
  let save = addRun(newSave(), "F01", { wish: "去旅行", goalMinor: 80000 });
  save = chooseInSave(save, "class", "trial");
  const { group, active } = selectedRun(save);
  save = allocateSimulation(save, 40000);
  save = addRun(save, "L01");
  assert.equal(allocationAvailable(save), 0);
  assert.equal(allocationAvailable(save, false, group.id), 30000);
  save = allocateSimulation(save, 30000, false, group.id);
  assert.equal(selectedRun(save).run.cardId, "L01");
  assert.equal(selectedRun(localReload(save), group.id).run.input.wish, "去旅行");
  assert.deepEqual(save.allocations.map(({ runId, branchId, minor }) => [runId, branchId, minor]),
    [[group.id, active.id, 40000], [group.id, active.id, 30000]]);
  assert.throws(() => allocateSimulation(save, 1, false, group.id), /可分配/);
  assert.throws(() => allocateSimulation(save, 1, false, "missing"), /可分配/);
});
