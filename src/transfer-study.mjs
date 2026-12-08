export const transferLessons = Object.freeze(["Y03", "Y04"]);
export const transferCaseIds = Object.freeze(["cloud-photos", "desk-lamp"]);
export const transferStorageKeys = Object.freeze({
  study: "chicken-egg:transfer:study:v1",
  practice: "chicken-egg:transfer:practice:v1",
});

const hour = 60 * 60 * 1000;
const outcomes = ["independent-correct", "independent-incorrect", "hinted-correct", "hinted-incorrect", "skipped"];
const windows = ["not-started", "waiting", "in-window", "completed", "expired", "excluded"];
const cohorts = ["baseline", "evidence"];
const record = (value) => !!value && Object.getPrototypeOf(value) === Object.prototype;
const timestamp = (value) => Number.isSafeInteger(value) && value >= 0;
const checksumId = (value) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

const caseMaterials = {
  "cloud-photos": {
    title: "云相册的 3 天体验",
    prompt: "妈妈想把周末的照片同步给家人。相册说今天免费，她想确认何时扣钱、扣多少、从哪里取消。",
    instruction: "在材料里点出扣款条款和取消路径，然后填首扣日期与金额。",
    sheets: [
      { name: "试用订单", lines: [
        { id: "intro", text: "试用期间，多设备可以查看高清照片。" },
        { id: "renewal", text: "试用共 3 天，若保持自动续费，第 4 日首次扣 ¥18。" },
      ] },
      { name: "会员设置", lines: [
        { id: "sharing", text: "相册 → 共享设置，可调整可见成员。" },
        { id: "cancel", text: "头像 → 会员管理 → 停止自动续费。" },
      ] },
    ],
    fields: [
      { id: "day", label: "第几日首次扣款", unit: "日", kind: "day", answer: 4 },
      { id: "amount", label: "首次扣款金额", unit: "元", kind: "amount", answer: 1800 },
    ],
    required: ["renewal", "cancel"],
    hint: "在试用订单看「试用结束后」，再到会员设置找能停止后续扣款的操作。",
    explanation: "没取消时，第 4 日首次扣 ¥18。取消入口在「头像 → 会员管理 → 停止自动续费」。",
  },
  "desk-lamp": {
    title: "台灯的两种付款方式",
    prompt: "家里的台灯坏了。结算页写「每期 ¥68」，爸爸想把新台灯的费用放进家庭日历。",
    instruction: "点出付款期数和服务费所在的两行，再算今天、之后和全部各付多少。",
    sheets: [
      { name: "结算订单", lines: [
        { id: "cash", text: "一次付清 ¥360，送货免费。" },
        { id: "schedule", text: "分 6 期，每期 ¥68，今天先付第 1 期。" },
      ] },
      { name: "分期费用", lines: [
        { id: "fee", text: "签约当天另收一次 ¥30 服务费，与首期一起扣。" },
        { id: "shipping", text: "周末也可安排送货，等待送达期间可查物流。" },
      ] },
    ],
    fields: [
      { id: "today", label: "今天付多少", unit: "元", kind: "amount", answer: 9800 },
      { id: "future", label: "之后合计付多少", unit: "元", kind: "amount", answer: 34000 },
      { id: "total", label: "全部一共付多少", unit: "元", kind: "amount", answer: 43800 },
    ],
    required: ["schedule", "fee"],
    hint: "把服务费放在第 1 期那一天，余下还有 5 期。总账只加一次服务费。",
    explanation: "今天是 ¥68 + ¥30 = ¥98。之后 5 期共 ¥340。全期合计 ¥438，比一次付清多 ¥78。",
  },
};

export const transferCases = Object.freeze(Object.fromEntries(Object.entries(caseMaterials).map(([id, item]) => [
  id, Object.freeze({ ...item, required: Object.freeze(item.required),
    fields: Object.freeze(item.fields.map(Object.freeze)),
    sheets: Object.freeze(item.sheets.map((sheet) => Object.freeze({ ...sheet, lines: Object.freeze(sheet.lines.map(Object.freeze)) }))),
  }),
])));

function parseField(kind, raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (kind === "day") return /^\d{1,3}$/.test(value) ? Number(value) : null;
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, cents = ""] = value.split(".");
  return Number(whole) * 100 + Number(cents.padEnd(2, "0"));
}

export function gradeTransfer(caseId, fields, selected) {
  if (!Object.hasOwn(transferCases, caseId)) throw new RangeError("未知换题材料");
  const item = transferCases[caseId];
  const values = item.fields.map((field) => parseField(field.kind, fields[field.id]));
  if (values.includes(null) || selected.length === 0) {
    return { complete: false, correct: false };
  }
  return { complete: true, correct: item.fields.every((field, index) => values[index] === field.answer) &&
    selected.length === item.required.length && item.required.every((id) => selected.includes(id)) };
}

export function newTransferStudy(id, cohort) {
  if (!checksumId(id) || !cohorts.includes(cohort)) throw new TypeError("无效的匿名编号或分组");
  return { version: 1, id, cohort, lessons: {}, quiz: {} };
}

function validQuiz(quiz) {
  return record(quiz) && Object.entries(quiz).every(([id, entry]) => transferCaseIds.includes(id) && record(entry) &&
    typeof entry.hint === "boolean" && typeof entry.revealed === "boolean" &&
    (entry.first === null || outcomes.includes(entry.first)) &&
    (entry.assisted === null || ["correct", "incorrect"].includes(entry.assisted)));
}

export function readTransferStudy(value) {
  if (!record(value) || value.version !== 1 || !checksumId(value.id) || !cohorts.includes(value.cohort) ||
      !record(value.lessons) || !validQuiz(value.quiz)) return null;
  for (const [id, entry] of Object.entries(value.lessons)) {
    if (!transferLessons.includes(id) || !record(entry) || !timestamp(entry.startedAt) ||
        (entry.completedAt !== null && (!timestamp(entry.completedAt) || entry.completedAt < entry.startedAt))) return null;
  }
  return value;
}

export function readImmediatePractice(value) {
  return record(value) && value.version === 1 && timestamp(value.openedAt) && validQuiz(value.quiz) ? value : null;
}

export function readoutWindow(study, practice, now) {
  if (!study) return { state: "not-started" };
  const completed = transferCaseIds.every((id) => study.quiz[id]?.first);
  if (practice && !completed) return { state: "excluded" };
  const lessonTimes = transferLessons.map((id) => study.lessons[id]?.completedAt);
  if (!lessonTimes.every(timestamp)) return { state: "not-started" };
  const readyAt = Math.max(...lessonTimes) + 24 * hour;
  const closesAt = readyAt + 48 * hour;
  const state = completed ? "completed" : now < readyAt ? "waiting" : now > closesAt ? "expired" : "in-window";
  return { state, readyAt, closesAt };
}

export function updateTransferLesson(study, cardId, now, operation) {
  if (!study || !transferLessons.includes(cardId) || !timestamp(now)) return study;
  const current = study.lessons[cardId];
  if (operation === "start" && !current) {
    return { ...study, lessons: { ...study.lessons, [cardId]: { startedAt: now, completedAt: null } } };
  }
  if (operation === "complete" && current?.completedAt === null && now >= current.startedAt) {
    return { ...study, lessons: { ...study.lessons, [cardId]: { ...current, completedAt: now } } };
  }
  return study;
}

export const emptyTransferAnswer = Object.freeze({ hint: false, first: null, assisted: null, revealed: false });

export function updateTransferAnswer(current = emptyTransferAnswer, action) {
  if (current.revealed) return current;
  if (action.type === "hint" && !current.hint) return { ...current, hint: true };
  if (action.type === "skip" && !current.first) return { ...current, first: "skipped", revealed: true };
  if (action.type === "submit" && !current.first) {
    const first = (current.hint ? "hinted-" : "independent-") + (action.correct ? "correct" : "incorrect");
    return { ...current, first, revealed: action.correct };
  }
  if (action.type === "submit" && current.hint && current.first.endsWith("-incorrect") && current.assisted === null) {
    return { ...current, assisted: action.correct ? "correct" : "incorrect", revealed: true };
  }
  if (action.type === "reveal" && current.first) return { ...current, revealed: true };
  return current;
}

export function transferReceipt(study, practice, now) {
  if (!study) return null;
  const { state } = readoutWindow(study, practice, now);
  return {
    version: 1, id: study.id, cohort: study.cohort, delayed: state,
    timingTrusted: false,
    lessons: Object.fromEntries(transferLessons.map((id) => [id, {
      started: !!study.lessons[id], completed: timestamp(study.lessons[id]?.completedAt),
    }])),
    transfer: Object.fromEntries(transferCaseIds.map((id) => [id, {
      first: study.quiz[id]?.first ?? null, assisted: study.quiz[id]?.assisted ?? null,
    }])),
  };
}

function validReceipt(receipt) {
  return record(receipt) && receipt.version === 1 && checksumId(receipt.id) && cohorts.includes(receipt.cohort) &&
    windows.includes(receipt.delayed) && receipt.timingTrusted === false &&
    record(receipt.lessons) && transferLessons.every((id) => {
      const result = receipt.lessons[id];
      return record(result) && typeof result.started === "boolean" && typeof result.completed === "boolean" &&
        (!result.completed || result.started);
    }) &&
    record(receipt.transfer) && transferCaseIds.every((id) => {
      const result = receipt.transfer[id];
      return record(result) && (result.first === null || outcomes.includes(result.first)) &&
        (result.assisted === null || (result.first?.endsWith("-incorrect") && ["correct", "incorrect"].includes(result.assisted)));
    });
}

export function summarizeTransferReceipts(receipts) {
  const byId = new Map();
  const statusOrder = ["not-started", "waiting", "in-window", "expired", "excluded", "completed"];
  const receiptProgress = (receipt) => {
    const lessons = Object.values(receipt.lessons).reduce((sum, item) => sum + Number(item.started) + Number(item.completed), 0);
    const answers = Object.values(receipt.transfer).reduce((sum, item) => sum + Number(!!item.first) + Number(!!item.assisted), 0);
    return lessons + answers + statusOrder.indexOf(receipt.delayed);
  };
  let duplicates = 0;
  let invalid = 0;
  for (const receipt of receipts) {
    if (!validReceipt(receipt)) { invalid++; continue; }
    const current = byId.get(receipt.id);
    if (current) {
      duplicates++;
      if (current.cohort !== receipt.cohort) { invalid++; continue; }
      if (receiptProgress(current) >= receiptProgress(receipt)) continue;
    }
    byId.set(receipt.id, receipt);
  }
  const group = (cohort) => {
    const people = [...byId.values()].filter((person) => person.cohort === cohort);
    const delayed = people.filter((person) => ["in-window", "completed", "expired"].includes(person.delayed));
    return {
      enrolled: people.length,
      lessons: Object.fromEntries(transferLessons.map((id) => [id, {
        started: people.filter((person) => person.lessons[id].started).length,
        completed: people.filter((person) => person.lessons[id].completed).length,
      }])),
      delayedEligible: delayed.length,
      immediateExclusions: people.filter((person) => person.delayed === "excluded").length,
      transfer: Object.fromEntries(transferCaseIds.map((id) => [id, {
        firstSubmitted: delayed.filter((person) => !!person.transfer[id].first && person.transfer[id].first !== "skipped").length,
        independentCorrect: delayed.filter((person) => person.transfer[id].first === "independent-correct").length,
        hintedCorrect: delayed.filter((person) => person.transfer[id].first === "hinted-correct" ||
          person.transfer[id].assisted === "correct").length,
        skipped: delayed.filter((person) => person.transfer[id].first === "skipped").length,
      }])),
    };
  };
  return { duplicates, invalid, timingTrusted: false, baseline: group("baseline"), evidence: group("evidence") };
}
