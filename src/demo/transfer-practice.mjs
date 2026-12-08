import {
  emptyTransferAnswer, gradeTransfer, newTransferStudy, readImmediatePractice, readoutWindow, readTransferStudy,
  transferCaseIds, transferCases, transferLessons, transferReceipt, transferStorageKeys, updateTransferAnswer, updateTransferLesson,
} from "../transfer-study.mjs";

function browserStorage() {
  try { return globalThis.localStorage; }
  catch { return null; }
}

const dates = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
const resultDescriptions = {
  "independent-correct": "第一次独立答对",
  "independent-incorrect": "第一次还差一点",
  "hinted-correct": "看提示后答对",
  "hinted-incorrect": "看过提示，仍有一项待核对",
  skipped: "本题已跳过",
};

export function createTransferPractice({
  storage = browserStorage(), clock = Date.now,
  randomBytes = () => globalThis.crypto.getRandomValues(new Uint8Array(16)), document = globalThis.document,
} = {}) {
  let failed = !storage;
  const temporary = new Map();

  function read(key, validate) {
    let raw = temporary.get(key);
    try {
      if (!failed) raw = storage.getItem(key);
      return raw ? validate(JSON.parse(raw)) : null;
    } catch (error) {
      if (!(error instanceof SyntaxError)) failed = true;
      return null;
    }
  }

  function write(key, value) {
    const string = value === null ? null : JSON.stringify(value);
    temporary.set(key, string);
    if (failed) return false;
    try {
      if (string === null) storage.removeItem(key);
      else storage.setItem(key, string);
      return true;
    } catch {
      failed = true;
      return false;
    }
  }

  const getStudy = () => read(transferStorageKeys.study, readTransferStudy);
  const getPractice = () => read(transferStorageKeys.practice, readImmediatePractice);
  const status = () => readoutWindow(getStudy(), getPractice(), clock());

  function consent() {
    const existing = getStudy();
    if (existing) return existing.cohort;
    if (failed) return null;
    const bytes = randomBytes();
    const id = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    const cohort = bytes[0] % 2 === 0 ? "baseline" : "evidence";
    return write(transferStorageKeys.study, newTransferStudy(id, cohort)) ? cohort : null;
  }

  function withdraw() {
    return write(transferStorageKeys.study, null);
  }

  function recordLesson(cardId, operation) {
    const before = getStudy();
    const after = updateTransferLesson(before, cardId, clock(), operation);
    return before === after ? false : write(transferStorageKeys.study, after);
  }

  function openImmediate() {
    if (!getPractice()) write(transferStorageKeys.practice, { version: 1, openedAt: clock(), quiz: {} });
  }

  function saveAnswer(mode, caseId, action) {
    const current = mode === "delayed" ? getStudy() : getPractice();
    if (!current) return false;
    if (mode === "delayed") {
      const { state, closesAt } = status();
      if (state !== "in-window" && (state !== "completed" || clock() > closesAt)) return false;
    }
    const before = current.quiz[caseId];
    const after = updateTransferAnswer(before, action);
    if (before === after) return false;
    const key = mode === "delayed" ? transferStorageKeys.study : transferStorageKeys.practice;
    const stored = write(key, { ...current, quiz: { ...current.quiz, [caseId]: after } });
    return stored || mode === "immediate";
  }

  function exportReceipt() {
    return transferReceipt(getStudy(), getPractice(), clock());
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }

  function button(label, action, className) {
    const node = element("button", label, className);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }

  function downloadReceipt() {
    const receipt = exportReceipt();
    if (!receipt) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2) + "\n"], { type: "application/json" }));
    const download = element("a");
    download.href = url;
    download.download = "小鸡下蛋-匿名换题回执.json";
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function render({ onBack, onChange } = {}) {
    const panel = element("section", null, "panel transfer-panel");
    panel.setAttribute("aria-labelledby", "transfer-heading");
    let mode = null;
    let caseId = null;
    let notice = "";
    const drafts = new Map();

    function display(focus = false) {
      panel.replaceChildren();
      const heading = element("h1", caseId ? transferCases[caseId].title : "换个收银台，再试一次");
      heading.id = "transfer-heading";
      heading.tabIndex = -1;
      const header = element("header", null, "transfer-cover");
      header.append(heading);
      panel.append(header);
      if (notice) {
        const feedback = element("p", notice, "transfer-notice");
        feedback.setAttribute("role", "status");
        panel.append(feedback);
      }
      if (caseId) showCase();
      else if (mode) showCaseList();
      else showWelcome();
      if (focus) heading.focus();
    }

    function showWelcome() {
      const study = getStudy();
      const practice = getPractice();
      const window = status();
      panel.append(element("p", "换两份没见过的订单，自己找出费用。可以现在玩，也可以在完成两关的 24–72 小时后回来做一轮复测。"));
      const trial = element("section", null, "transfer-card");
      trial.append(element("h2", "参加延时复测"));
      if (!study) {
        trial.append(element("p", "同意后，本浏览器会随机分配一种商品关版本，并在本机保存随机编号、分组、两关是否完成和换题结果。回执由你主动下载，适合分享给试点负责人。"));
        const join = button("同意参加，开始两关", () => {
          const assigned = consent();
          notice = assigned ? "已加入。回商店完成试用和分期两关，即可开始计时。" : "本浏览器暂时无法保存试点记录。可以立即练习。";
          display(true);
          onChange?.();
        });
        join.disabled = !!practice || failed;
        if (practice) trial.append(element("p", "本浏览器已经打开过这些题目，仍可继续练习。延时试点只接收第一次看到材料的玩家。", "transfer-note"));
        if (failed) trial.append(element("p", "浏览器暂时无法保存延时记录。", "transfer-note"));
        trial.append(join);
      } else {
        const completed = transferLessons.filter((id) => study.lessons[id]?.completedAt !== null && study.lessons[id]?.completedAt !== undefined).length;
        const text = {
          "not-started": "已完成 " + completed + " / 2 关。两关都完成后开始计时。",
          waiting: "可在 " + (window.readyAt ? dates.format(window.readyAt) : "") + " 起回来做这两题。",
          "in-window": "复测已经开放，到 " + (window.closesAt ? dates.format(window.closesAt) : "") + " 截止。",
          completed: "两张复测材料已处理，可以回看结果。",
          excluded: "本浏览器已先打开练习材料，本次只计立即练习成绩。",
          expired: "已过本轮复测时间，你仍可以立即练习并查看解释。",
        }[window.state];
        trial.append(element("p", text, "transfer-status"));
        const actions = element("div", null, "transfer-actions");
        if (["in-window", "completed"].includes(window.state)) {
          actions.append(button(window.state === "completed" ? "回看延时复测" : "打开延时复测", () => {
            mode = "delayed"; notice = ""; display(true);
          }));
        }
        actions.append(button("下载匿名回执", downloadReceipt, "transfer-secondary"),
          button("退出并清除本机试点记录", () => {
            const removed = withdraw();
            notice = removed ? "本机试点记录已清除。" : "浏览器暂时无法清除试点记录，可以稍后重试。";
            display(true);
            onChange?.();
          }, "transfer-secondary"));
        trial.append(actions);
      }
      const practiceSection = element("section", null, "transfer-card");
      practiceSection.append(element("h2", "现在就练"),
        element("p", "立即练习可以看提示和解释。延时复测完成前打开这些题目，会退出本次延时统计。"),
        button(practice ? "继续立即练习" : "打开练习题", () => {
          openImmediate(); mode = "immediate"; notice = ""; display(true);
        }, "transfer-secondary"));
      panel.append(trial, practiceSection);
      if (onBack) panel.append(button("返回商店", onBack, "transfer-secondary"));
    }

    function showCaseList() {
      const current = mode === "delayed" ? getStudy() : getPractice();
      panel.append(element("p", mode === "delayed" ? "先按订单自己找一遍，答完再看解释。" : "现在练习的结果留在本浏览器。", "transfer-note"));
      const list = element("ul", null, "transfer-case-list");
      for (const id of transferCaseIds) {
        const item = element("li");
        item.append(button(transferCases[id].title, () => { caseId = id; notice = ""; display(true); }));
        if (current?.quiz[id]?.first) item.append(element("small", resultDescriptions[current.quiz[id].first]));
        list.append(item);
      }
      panel.append(list, button("返回换题入口", () => { mode = null; notice = ""; display(true); }, "transfer-secondary"));
    }

    function showCase() {
      const question = transferCases[caseId];
      const current = mode === "delayed" ? getStudy() : getPractice();
      const answer = current?.quiz[caseId] ?? emptyTransferAnswer;
      const { state, closesAt } = status();
      const expired = mode === "delayed" && state !== "in-window" && (state !== "completed" || clock() > closesAt);
      const key = mode + ":" + caseId;
      const draft = drafts.get(key) ?? { selected: [], fields: {}, sheetIndex: 0 };
      drafts.set(key, draft);
      const update = (action) => {
        notice = saveAnswer(mode, caseId, action) ? "" : "本次作答无法保存。已过窗口的题目可以在立即练习里继续。";
        display(true);
      };
      panel.append(element("p", question.prompt));
      if (!answer.revealed && !expired) panel.append(element("p", question.instruction, "transfer-note"));
      if (answer.first) {
        const feedback = element("p", resultDescriptions[answer.first] + (answer.assisted === "correct" ? "，看提示后已答对" : ""), "transfer-result");
        feedback.setAttribute("role", "status");
        panel.append(feedback);
      }
      if (answer.hint && !answer.revealed && !expired) panel.append(element("p", question.hint, "transfer-hint"));
      if (answer.revealed || expired) panel.append(element("p", question.explanation, "transfer-answer"));

      if (!answer.revealed && !expired) {
        const form = element("form", null, "transfer-question");
        const canEnter = !answer.first || (answer.hint && answer.assisted === null);
        const materials = element("div", null, "transfer-materials");
        materials.setAttribute("role", "group");
        materials.setAttribute("aria-label", "可查阅的原始材料");
        const sheets = [];
        const sheetControls = [];
        form.append(materials);
        function showSheet(index) {
          draft.sheetIndex = index;
          for (const [position, control] of sheetControls.entries()) {
            const selected = position === index;
            control.setAttribute("aria-pressed", String(selected));
            sheets[position].hidden = !selected;
          }
        }
        for (const [index, sheet] of question.sheets.entries()) {
          const group = element("fieldset", null, "transfer-sheet");
          group.id = "transfer-sheet-" + index;
          const switchSheet = button(sheet.name, () => showSheet(index), "transfer-secondary");
          switchSheet.setAttribute("aria-controls", group.id);
          materials.append(switchSheet);
          sheetControls.push(switchSheet);
          sheets.push(group);
          group.append(element("legend", sheet.name));
          for (const line of sheet.lines) {
            const label = element("label", null, "transfer-line");
            const checkbox = element("input");
            checkbox.type = "checkbox";
            checkbox.checked = draft.selected.includes(line.id);
            checkbox.disabled = !canEnter;
            checkbox.addEventListener("change", () => {
              draft.selected = checkbox.checked ? [...draft.selected, line.id] : draft.selected.filter((id) => id !== line.id);
            });
            label.append(checkbox, element("span", line.text));
            group.append(label);
          }
          form.append(group);
        }
        showSheet(draft.sheetIndex);
        const fields = element("div", null, "transfer-fields");
        for (const field of question.fields) {
          const label = element("label", field.label);
          const entry = element("input");
          entry.type = "text";
          entry.inputMode = field.kind === "day" ? "numeric" : "decimal";
          entry.maxLength = 9;
          entry.value = draft.fields[field.id] ?? "";
          entry.required = canEnter;
          entry.disabled = !canEnter;
          entry.addEventListener("input", () => { draft.fields[field.id] = entry.value; });
          label.append(entry, element("small", field.unit));
          fields.append(label);
        }
        form.append(fields);
        const actions = element("div", null, "transfer-actions");
        if (canEnter) {
          const commit = element("button", answer.first ? "提交提示后的判断" : "提交我的判断");
          commit.type = "submit";
          actions.append(commit);
        }
        if (!answer.hint) actions.append(button("给我一点提示", () => update({ type: "hint" }), "transfer-secondary"));
        if (answer.first) actions.append(button("看费用解释", () => update({ type: "reveal" }), "transfer-secondary"));
        else actions.append(button("先跳过这题", () => update({ type: "skip" }), "transfer-secondary"));
        const error = element("p", null, "transfer-validation");
        error.setAttribute("role", "alert");
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!canEnter) return;
          const result = gradeTransfer(caseId, draft.fields, draft.selected);
          if (!result.complete) {
            error.textContent = "选出至少一行依据，把日期和金额填写完整。金额可以写到小数点后两位。";
            return;
          }
          update({ type: "submit", correct: result.correct });
        });
        form.append(error, actions);
        panel.append(form);
      }
      panel.append(button("返回两张题卡", () => { caseId = null; notice = ""; display(true); }, "transfer-secondary"));
    }

    display();
    return panel;
  }

  return {
    consent, withdraw, status, render, exportReceipt,
    cohort: () => getStudy()?.cohort ?? null,
    recordStart: (cardId) => recordLesson(cardId, "start"),
    recordCompletion: (cardId) => recordLesson(cardId, "complete"),
  };
}
