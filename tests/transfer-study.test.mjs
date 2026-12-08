import assert from "node:assert/strict";
import test from "node:test";
import { createTransferPractice } from "../src/demo/transfer-practice.mjs";
import {
  gradeTransfer, newTransferStudy, readoutWindow, readTransferStudy, summarizeTransferReceipts,
  transferReceipt, transferStorageKeys, updateTransferAnswer, updateTransferLesson,
} from "../src/transfer-study.mjs";

const hour = 60 * 60 * 1000;
const first = Date.UTC(2026, 11, 3);

function memory() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}

function lessons(study) {
  for (const [index, id] of ["Y03", "Y04"].entries()) {
    study = updateTransferLesson(study, id, first + index * hour, "start");
    study = updateTransferLesson(study, id, first + (index + 1) * hour, "complete");
  }
  return study;
}

test("没有同意就不记研究数据，随机分组跨重载稳定，退出清除记录", () => {
  const storage = memory();
  const config = { storage, clock: () => first, randomBytes: () => new Uint8Array(16).fill(1) };
  const pilot = createTransferPractice(config);
  assert.equal(pilot.recordStart("Y03"), false);
  assert.equal(pilot.recordCompletion("Y03"), false);
  assert.equal(storage.getItem(transferStorageKeys.study), null);
  assert.equal(pilot.consent(), "evidence");
  assert.equal(pilot.recordCompletion("Y03"), false);
  assert.equal(pilot.recordStart("Y03"), true);
  assert.equal(pilot.recordStart("Y03"), false);
  assert.equal(pilot.recordCompletion("Y03"), true);
  assert.equal(pilot.recordCompletion("Y03"), false);
  const reopened = createTransferPractice({ ...config, randomBytes: () => new Uint8Array(16) });
  assert.equal(reopened.consent(), "evidence");
  assert.deepEqual(reopened.exportReceipt().lessons.Y03, { started: true, completed: true });
  assert.equal(reopened.withdraw(), true);
  assert.equal(reopened.exportReceipt(), null);
  assert.equal(storage.getItem(transferStorageKeys.study), null);
});

test("禁用持久化无从加入试点或写研究记录", () => {
  const pilot = createTransferPractice({ storage: { getItem() { throw new Error("blocked"); } }, clock: () => first });
  assert.equal(pilot.consent(), null);
  assert.equal(pilot.cohort(), null);
  assert.equal(pilot.recordStart("Y03"), false);
});

test("第一关的开始和完成只计一次，前提是已开始并使用这两张卡", () => {
  const study = newTransferStudy("a".repeat(32), "baseline");
  assert.equal(updateTransferLesson(study, "F01", first, "start"), study);
  assert.equal(updateTransferLesson(study, "Y03", first, "complete"), study);
  const start = updateTransferLesson(study, "Y03", first, "start");
  assert.equal(updateTransferLesson(start, "Y03", first - 1, "complete"), start);
  const complete = updateTransferLesson(start, "Y03", first + hour, "complete");
  assert.equal(updateTransferLesson(complete, "Y03", first + 2 * hour, "complete"), complete);
  assert.equal(readTransferStudy(complete), complete);
  assert.equal(readTransferStudy({ ...complete, cohort: "self-selected" }), null);
});

test("两关后严格按当地钟的 24–72 小时开放，立即练习隔离", () => {
  const study = lessons(newTransferStudy("b".repeat(32), "evidence"));
  const early = first + 26 * hour;
  const late = first + 74 * hour;
  assert.equal(readoutWindow(study, null, early - 1).state, "waiting");
  assert.equal(readoutWindow(study, null, early).state, "in-window");
  assert.equal(readoutWindow(study, null, late).state, "in-window");
  assert.equal(readoutWindow(study, null, late + 1).state, "expired");
  assert.equal(readoutWindow(study, { openedAt: first }, early).state, "excluded");
  const finished = { ...study, quiz: {
    "cloud-photos": updateTransferAnswer(undefined, { type: "skip" }),
    "desk-lamp": updateTransferAnswer(undefined, { type: "submit", correct: true }),
  } };
  assert.deepEqual(readoutWindow(finished, { openedAt: late }, late + 1), { state: "completed", readyAt: early, closesAt: late });
});

test("换材料正确需要扣款金额、日期和原始依据，不靠猜哪种买法", () => {
  assert.deepEqual(gradeTransfer("cloud-photos", { day: "4", amount: "18.00" }, ["cancel", "renewal"]),
    { complete: true, correct: true });
  assert.deepEqual(gradeTransfer("cloud-photos", { day: "3", amount: "18.00" }, ["cancel", "renewal"]),
    { complete: true, correct: false });
  const lamp = { today: "98", future: "340", total: "438" };
  assert.deepEqual(gradeTransfer("desk-lamp", lamp, ["schedule", "fee"]), { complete: true, correct: true });
  assert.deepEqual(gradeTransfer("desk-lamp", lamp, ["cash", "fee"]), { complete: true, correct: false });
  assert.deepEqual(gradeTransfer("desk-lamp", lamp, ["fee", "schedule", "shipping"]), { complete: true, correct: false });
  assert.deepEqual(gradeTransfer("desk-lamp", { ...lamp, total: "4.3800" }, ["schedule", "fee"]), { complete: false, correct: false });
});

test("首次记录冻结，提示后的改正与跳过独立存储", () => {
  const missed = updateTransferAnswer(undefined, { type: "submit", correct: false });
  assert.equal(missed.first, "independent-incorrect");
  assert.equal(updateTransferAnswer(missed, { type: "submit", correct: true }), missed);
  const asked = updateTransferAnswer(missed, { type: "hint" });
  const retry = updateTransferAnswer(asked, { type: "submit", correct: true });
  assert.equal(retry.first, "independent-incorrect");
  assert.equal(retry.assisted, "correct");
  assert.equal(retry.revealed, true);
  const before = updateTransferAnswer(undefined, { type: "hint" });
  assert.equal(updateTransferAnswer(before, { type: "submit", correct: true }).first, "hinted-correct");
  const skip = updateTransferAnswer(undefined, { type: "skip" });
  assert.equal(updateTransferAnswer(skip, { type: "submit", correct: true }), skip);
});

test("两个受控合成分组各自出分母，去重且排除立即练习", () => {
  const before = transferReceipt(lessons(newTransferStudy("a".repeat(32), "baseline")), null, first + 3 * hour);
  const baseline = lessons(newTransferStudy("a".repeat(32), "baseline"));
  const evidence = lessons(newTransferStudy("e".repeat(32), "evidence"));
  const missed = updateTransferAnswer(undefined, { type: "submit", correct: false });
  const corrected = updateTransferAnswer(updateTransferAnswer(missed, { type: "hint" }), { type: "submit", correct: true });
  baseline.quiz["cloud-photos"] = corrected;
  evidence.quiz["cloud-photos"] = updateTransferAnswer(undefined, { type: "submit", correct: true });
  evidence.quiz["desk-lamp"] = updateTransferAnswer(undefined, { type: "skip" });
  const now = first + 30 * hour;
  const excluded = transferReceipt(lessons(newTransferStudy("f".repeat(32), "evidence")), { openedAt: first }, now);
  const report = summarizeTransferReceipts([before, transferReceipt(baseline, null, now), transferReceipt(evidence, null, now), excluded, { invalid: true }]);
  assert.equal(report.duplicates, 1);
  assert.equal(report.invalid, 1);
  assert.equal(report.timingTrusted, false);
  assert.equal(report.baseline.delayedEligible, 1);
  assert.equal(report.baseline.transfer["cloud-photos"].independentCorrect, 0);
  assert.equal(report.baseline.transfer["cloud-photos"].hintedCorrect, 1);
  assert.deepEqual(report.evidence.lessons.Y03, { started: 2, completed: 2 });
  assert.equal(report.evidence.delayedEligible, 1);
  assert.equal(report.evidence.immediateExclusions, 1);
  assert.equal(report.evidence.transfer["cloud-photos"].independentCorrect, 1);
  assert.equal(report.evidence.transfer["desk-lamp"].firstSubmitted, 0);
  assert.equal(report.evidence.transfer["desk-lamp"].skipped, 1);
  assert.doesNotMatch(JSON.stringify(transferReceipt(evidence, null, now)), /startedAt|completedAt|openedAt|fields|selected/);
});
