const panels = {
  home: "家庭管家", intake: "记账和查账", ledger: "已核实的流水", insights: "账单分析", calendar: "现金日历", returns: "投资收益",
  plans: "现实待办", bridge: "带回演练决定", care: "照护优先", goals: "愿望鸡舍",
  reports: "提醒和报告", settings: "共享和设置", membership: "会员与生活指南",
};
const images = new Set(["image/png", "image/jpeg", "image/webp"]);
const dateTypes = new Set(["date", "time", "number", "email", "url", "datetime-local"]);
const localFiles = /\.(csv|tsv|json)$/iu;
const mediaNames = { image: "图片", audio: "录音", statement: "账单" };
const guestOperations = new Set(["login", "register"]);
const operationResults = {
  statement: "statement-results", "public-lookup": "public-proof-result", semester: "semester-result",
  "investment-return": "investment-output", "portfolio-performance": "portfolio-output", report: "report-result",
};
const secretText = /(?:密码|验证码|API\s*(?:key|密钥)|密钥)\s*[:：=]|(?:我的密码是|密码为|验证码是)|\bsk-[a-z0-9_-]{8,}|\bbearer\s+\S/iu;
const money = (minor) => new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" }).format(minor / 100);
const createId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
  byte.toString(16).padStart(2, "0")).join("");

function node(tag, value = "", className = "") {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function button(label, action, { primary = false, disabled = false } = {}) {
  const element = node("button", label);
  element.type = "button";
  element.disabled = disabled;
  if (primary) element.dataset.primary = "1";
  element.addEventListener("click", action);
  return element;
}

function link(label, href) {
  const element = node("a", label, "dialogue-link");
  element.href = href;
  return element;
}

function safeHref(href) {
  if (typeof href !== "string" || !href.startsWith("/") && !href.startsWith("#")) return null;
  const destination = new URL(href, location.href);
  return destination.origin === location.origin ? destination.pathname + destination.search + destination.hash : null;
}

function rows(items) {
  const list = node("dl", "", "dialogue-confirmation");
  for (const { label, value } of items) {
    list.append(node("dt", String(label ?? "")), node("dd", String(value ?? "待补")));
  }
  return list;
}

function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("无法读取这份附件。请重新选择，或手动补文字。"));
    reader.onabort = () => reject(new Error("已取消读取附件。"));
    reader.readAsDataURL(file);
  });
}

function pcmRecording(audio) {
  const seconds = Math.min(audio.duration, 20);
  const outputRate = 16_000;
  const length = Math.floor(seconds * outputRate);
  if (!length) throw new Error("这段录音是空的。再录一次，或选一份 WAV。");
  const output = new ArrayBuffer(44 + length * 2);
  const data = new DataView(output);
  const ascii = (offset, text) => [...text].forEach((char, index) => data.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, "RIFF");
  data.setUint32(4, 36 + length * 2, true);
  ascii(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, outputRate, true);
  data.setUint32(28, outputRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  ascii(36, "data");
  data.setUint32(40, length * 2, true);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  for (let index = 0; index < length; index++) {
    const from = Math.floor(index * audio.sampleRate / outputRate);
    const to = Math.min(audio.length, Math.max(from + 1, Math.floor((index + 1) * audio.sampleRate / outputRate)));
    let value = 0;
    for (const channel of channels) {
      for (let sample = from; sample < to; sample++) value += channel[sample];
    }
    value /= channels.length * (to - from);
    data.setInt16(44 + index * 2, Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767)), true);
  }
  return new File([output], "本次录音.wav", { type: "audio/wav" });
}

function kindOf(file) {
  if (images.has(file.type)) return "image";
  if (/^(?:audio\/(?:x-)?wav|audio\/wave)$/u.test(file.type) || /\.wav$/iu.test(file.name)) return "audio";
  return localFiles.test(file.name) ? "statement" : null;
}

function fileLimit(kind) {
  if (kind === "statement") return 25_000_000;
  return kind === "image" ? 10_000_000 : 4_000_000;
}

function turnPayload(attachment) {
  const result = { kind: attachment.kind, label: mediaNames[attachment.kind] };
  if (attachment.transcript) result.transcript = attachment.transcript;
  if (attachment.receiptId) result.receiptId = attachment.receiptId;
  result.state = attachment.state ?? (attachment.kind === "statement" ? "attached" : "unavailable");
  return result;
}

function normalizedOperationFields(fields) {
  if (Array.isArray(fields)) return Object.fromEntries(fields.map(({ name, value }) => [name, value]));
  return fields && typeof fields === "object" ? fields : {};
}

export function startDialogue(bridge) {
  const get = (name) => document.getElementById("talk-" + name);
  const ui = Object.fromEntries(["room", "help", "navigation", "start", "log", "scroll", "subject", "prompt", "input", "secret", "field",
    "files", "attach", "record", "send", "attachments", "status", "signout", "care", "model", "model-permission"].map((name) => [name, get(name)]));
  let state = {};
  let identity = null;
  let epoch = 0;
  let session = null;
  let loadingSession = null;
  let currentPanel = panelFromHash();
  let preference;
  let artifactEnabled = false;
  let operation = null;
  let selectedField = null;
  let review = null;
  let queuedGuestText = "";
  let queuedMessage = null;
  let busy = false;
  let recording = null;
  let attachments = [];
  let showHelp = false;
  let pendingReply = null;
  const confirmed = new Set();
  const localMessages = [];

  function panelFromHash() {
    const name = location.hash.slice(1);
    return Object.hasOwn(panels, name) ? name : "home";
  }

  function status(message = "", error = false) {
    ui.status.textContent = message;
    ui.status.classList.toggle("problem", error);
  }

  function bottom() {
    requestAnimationFrame(() => {
      const current = !ui.prompt.hidden ? ui.prompt : ui.log.lastElementChild ?? ui.start.lastElementChild;
      if (!current) return;
      if (getComputedStyle(ui.scroll).overflowY === "visible") {
        current.scrollIntoView({ block: "nearest" });
        return;
      }
      const edge = current.getBoundingClientRect().bottom;
      const viewport = ui.scroll.getBoundingClientRect();
      if (edge > viewport.bottom || edge < viewport.top) ui.scroll.scrollTop += edge - viewport.bottom + 12;
    });
  }

  function actionBox(parent, controls) {
    if (!controls.length) return;
    const group = node("div", "", "dialogue-actions");
    group.append(...controls);
    parent.append(group);
  }

  function bubble(speaker, message = "") {
    const container = node("div", "", "dialogue-turn");
    container.dataset.speaker = speaker;
    container.append(node("span", speaker === "user" ? "你" : "家庭管家", "dialogue-speaker"));
    if (message) container.append(node("p", message));
    return container;
  }

  function localMessage(message) {
    if (!message) return;
    const box = bubble("assistant", message);
    localMessages.push({ after: session?.turns?.at(-1)?.id ?? null, box });
    ui.log.append(box);
    bottom();
  }

  function changePanel(name, { focus = false, resultId = "" } = {}) {
    if (!Object.hasOwn(panels, name)) return;
    if (name !== currentPanel && location.hash !== "#" + name) history.pushState(null, "", "#" + name);
    currentPanel = name;
    showHelp = false;
    renderStart();
    void renderSubject(resultId);
    ui.scroll.scrollTop = 0;
    if (getComputedStyle(ui.scroll).overflowY === "visible") window.scrollTo(0, 0);
    if (focus) ui.input.focus({ preventScroll: true });
  }

  function namedOperation(id, label, fields = {}, after = null) {
    return button(label, () => beginOperation(id, fields, after));
  }

  function suggested(label, placeholder) {
    return button(label, () => {
      if (!ui.input.value) ui.input.value = placeholder;
      ui.input.focus({ preventScroll: true });
      ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
      updateControls();
    });
  }

  function renderStart() {
    const { user, dashboard, offline } = state;
    ui.signout.hidden = !user;
    ui.room.textContent = offline ? "连接暂未恢复" : user ? dashboard?.household?.name || "真实账务与待办" : "告诉我你想办什么";
    ui.help.setAttribute("aria-expanded", String(showHelp));
    for (const item of ui.navigation.querySelectorAll("a")) {
      if (item.hash === "#" + currentPanel) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    if (session?.turns?.length && currentPanel === "home" && !showHelp && !operation) {
      ui.start.replaceChildren();
      return;
    }
    const box = bubble("assistant");
    const home = currentPanel === "home";
    const current = state.bridge;
    let intro;
    let controls = [];
    if (currentPanel === "care") {
      intro = "如需照护，可以先去处理。方便时回来告诉我实付多少、是否收到报销。";
      if (user && dashboard && !dashboard.needsHousehold) controls.push(suggested("补记实付或报销", "我想补记"));
      controls.push(link("回到原来的演练", "/"));
    } else if (currentPanel === "bridge") {
      intro = current?.title ? "从演练带回「" + current.title + "」。目前只是一条预览。" : "从演练结算页带回一项决定，就会在这里继续。";
      if (current?.title) {
        const details = [
          ...(Number.isSafeInteger(current.amountMinor) ? [{ label: "演练预计", value: money(current.amountMinor) }] : []),
          ...(current.dueDate ? [{ label: "预计日期", value: current.dueDate }] : []),
        ];
        if (details.length) box.append(rows(details));
        if (user && dashboard && !dashboard.needsHousehold) controls.push(namedOperation("bridge-form", "核对这个演练决定"));
      }
      controls.push(link("回到演练", "/"));
    } else if (!home) {
      if (!user) intro = "登录后可查看你有权访问的" + panels[currentPanel] + "。";
      else if (dashboard?.needsHousehold) intro = "先建立账本或接受家庭邀请，再查看" + panels[currentPanel] + "。";
    } else if (!user) {
      intro = "你好。可以告诉我想记哪笔账、下次什么时候要付款。涉及你家的账本时，我会请你先登录。";
    } else if (dashboard?.needsHousehold) {
      intro = "你已进入个人空间。先建立一个自己的账本，或用家人的邀请加入。";
    } else {
      intro = "今天想办什么？可以直接说一句，也可以发截图、录音或账单。";
      controls.push(suggested("记一笔", "昨晚"), suggested("查现在能用多少", "现在还有多少钱？"),
        button("看看现实待办", () => changePanel("plans")));
      if (Array.isArray(dashboard?.accounts) && !dashboard.accounts.length) {
        controls.push(namedOperation("start-account", "设置第一笔可用余额"));
      }
    }
    if (intro) box.insertBefore(node("p", intro), box.children[1] ?? null);
    if (!user && currentPanel !== "care") {
      controls.push(namedOperation("login", "登录", {}, resumeGuest), namedOperation("register", "建立个人空间", {}, resumeGuest));
    } else if (user && dashboard?.needsHousehold) {
      controls.push(namedOperation("household", "建立我的账本", {}, resumeGuest), namedOperation("accept", "接受家庭邀请", {}, resumeGuest));
    }
    actionBox(box, controls);
    ui.start.replaceChildren(...(intro || controls.length ? [box] : []));
    if (showHelp) {
      const help = bubble("assistant", "可以直接告诉我想记哪笔、要试算什么，也可以添加账单、图片或录音。");
      actionBox(help, [suggested("试算一笔开销", "试算周五花 300 元"), suggested("查可用余额", "现在还有多少钱？")]);
      ui.start.append(help);
    }
  }

  let subjectVersion = 0;
  async function renderSubject(resultId = "") {
    const revision = ++subjectVersion;
    ui.subject.replaceChildren();
    const { user, dashboard, offline } = state;
    const panel = currentPanel;
    const show = user && dashboard && !dashboard.needsHousehold && (panel !== "home" || showHelp);
    ui.subject.hidden = !show;
    if (!show) { bridge.clearView?.(); return; }
    if (offline) {
      bridge.clearView?.();
      ui.subject.append(node("p", "连接恢复后可重新查询此处的最新账务。"));
      return;
    }
    const host = node("div", "", "dialogue-subject-results");
    ui.subject.append(host);
    try {
      await bridge.view(panel, host);
      if (revision !== subjectVersion) return;
      const listed = bridge.list?.(panel) ?? [];
      const tools = listed.filter(({ id }) => !["conversation", "media"].includes(id));
      if (tools.length) {
        const operations = node("details", "", "dialogue-topic-actions");
        operations.append(node("summary", "在这里办一件事"));
        actionBox(operations, tools.map(({ id, title }) => namedOperation(id, title)));
        host.append(operations);
      }
      if (resultId) {
        const target = host.querySelector("#" + resultId);
        for (let details = target?.closest("details"); details && host.contains(details);
          details = details.parentElement?.closest("details")) details.open = true;
        if (target?.childNodes.length) requestAnimationFrame(() => {
          const offset = target.getBoundingClientRect().top - ui.scroll.getBoundingClientRect().top;
          if (target.isConnected) ui.scroll.scrollTop += offset - 12;
        });
      }
    } catch (error) {
      if (revision !== subjectVersion) return;
      host.replaceChildren(node("p", error.message || "暂时无法加载。", "problem"),
        button("重新加载", () => void renderSubject()));
    }
  }

  function renderMessages({ scroll = true } = {}) {
    ui.log.replaceChildren();
    pendingReply = null;
    const turns = state.offline ? [] : session?.turns ?? [];
    const localOnly = (id) => {
      for (const item of localMessages) if (item.after === id) ui.log.append(item.box);
    };
    if (!state.offline) localOnly(null);
    const recentDraftCards = new Map();
    for (const turn of turns) {
      for (const card of turn.cards ?? []) {
        if (card.confirm?.draftId) recentDraftCards.set(card.confirm.draftId, card.id);
      }
    }
    for (const [index, turn] of turns.entries()) {
      const latest = index === turns.length - 1;
      if (turn.userText || turn.attachments?.length) {
        const message = bubble("user", turn.userText);
        for (const item of turn.attachments ?? []) {
          const preview = node("div", "", "dialogue-sent-file");
          preview.append(node("strong", item.label || mediaNames[item.kind] || "附件"));
          if (item.transcript) preview.append(node("p", item.transcript));
          message.append(preview);
        }
        ui.log.append(message);
      }
      for (const card of turn.cards ?? []) {
        const canConfirm = Boolean(card.confirm && recentDraftCards.get(card.confirm.draftId) === card.id);
        ui.log.append(renderCard(turn, card, latest, canConfirm));
      }
      localOnly(turn.id);
    }
    renderStart();
    updateControls();
    if (scroll) bottom();
  }

  function reply(turn, card, value, text) {
    return sendMessage({ ...(text ? { text } : {}), replyTo: { turnId: turn.id, cardId: card.id, value } });
  }

  function renderCard(turn, card, latest, canConfirm) {
    const box = bubble("assistant");
    box.dataset.cardKind = card.kind || "information";
    if (card.title) box.append(node("h2", card.title));
    if (card.text) box.append(node("p", card.text));
    if (card.rows?.length) box.append(rows(card.rows));
    const provenance = [
      ...(card.employee ? [{ label: "处理岗位", value: card.employee.name ?? card.employee }] : []),
      ...(card.tool?.name ? [{ label: "工具", value: card.tool.name + (card.tool.version ? " · " + card.tool.version : "") }] : []),
      ...(turn.taskId ? [{ label: "原任务", value: turn.taskId }] : []),
    ];
    if (provenance.length) {
      const details = node("details");
      details.append(node("summary", "来源与任务"), rows(provenance));
      box.append(details);
    }
    const actions = [];
    if (card.link && safeHref(card.link.href)) actions.push(link(card.link.label || "查看详情", safeHref(card.link.href)));
    const activeQuestion = card.kind === "question" && latest;
    if (activeQuestion && (!card.options?.length || card.field)) pendingReply = { turn, card };
    if (activeQuestion || canConfirm || (latest && ["receipt", "suggestion"].includes(card.kind))) {
      for (const option of card.options ?? []) {
        actions.push(button(option.label, () => void runBusy(() => reply(turn, card, option.value))));
      }
    }
    if (activeQuestion) {
      actions.push(button("先结束这件事", () => void runBusy(() => reply(turn, card, undefined, "取消这件事"))));
    }
    if (card.operation?.id && latest) {
      actions.push(namedOperation(card.operation.id, card.operation.label || "继续核对", normalizedOperationFields(card.operation.fields)));
    }
    if (canConfirm) {
      const id = card.confirm.draftId;
      const done = confirmed.has(id);
      actions.push(button(done ? "读回确认结果" : "确认这笔记录", () =>
        void runBusy(() => confirmDraft(turn, card)), { primary: true }));
    }
    actionBox(box, actions);
    return box;
  }

  async function confirmDraft(turn, card) {
    const { draftId, version, digest, confirmDigest } = card.confirm;
    if (!confirmed.has(draftId)) {
      const confirmation = await bridge.api("/v1/drafts/" + encodeURIComponent(draftId) + "/confirm", {
        method: "POST", body: { version, confirmDigest: digest ?? confirmDigest }, key: "talk-confirm:" + draftId + ":" + version,
      });
      confirmed.add(draftId);
      const result = confirmation?.task?.state ?? confirmation?.state ?? confirmation?.status;
      const task = confirmation?.task?.id ?? (confirmation?.type === "accounting_confirmation" ? confirmation.id : null);
      if (["queued", "posting", "reconciling", "accepted", "pending"].includes(result)) {
        localMessage("确认已受理，账务仍在核对。" + (task ? "任务号 " + task : ""));
      }
    }
    await reply(turn, card, "refresh");
  }

  async function obtainSession({ fresh = false } = {}) {
    if (session && !fresh) return session;
    if (loadingSession) return loadingSession;
    const expectedEpoch = epoch;
    const request = (async () => {
      const active = await bridge.api("/v1/conversations/active");
      let next = active?.conversation ?? active;
      if (next?.id && !Array.isArray(next.turns)) {
        next = await bridge.api("/v1/conversations/" + encodeURIComponent(next.id) + "/turns");
      }
      if (expectedEpoch !== epoch) return null;
      session = next?.id ? next : null;
      return session;
    })();
    loadingSession = request;
    try { return await request; }
    finally { if (loadingSession === request) loadingSession = null; }
  }

  async function sendMessage(fields) {
    const request = JSON.stringify(fields);
    if (!queuedMessage || queuedMessage.request !== request) queuedMessage = { request, id: createId() };
    const pending = queuedMessage;
    const requestedEpoch = epoch;
    let active = await obtainSession();
    if (requestedEpoch !== epoch) return;
    if (!active) {
      active = await bridge.api("/v1/conversations", {
        method: "POST", body: { mode: "dialogue", world: "real" }, key: "talk-session:" + pending.id,
      });
      if (requestedEpoch !== epoch) return;
      session = active;
    }
    const path = "/v1/conversations/" + encodeURIComponent(active.id) + "/turns";
    const submit = (expectedVersion) => bridge.api(path, {
      method: "POST", key: "talk-turn:" + pending.id,
      body: { ...fields, world: "real", expectedVersion, clientTurnId: pending.id },
    });
    let response;
    try {
      response = await submit(active.version);
    } catch (error) {
      // A stale composer must not apply its answer or approval to a newer question.
      if (error.status !== 409 || !["stale_conversation", "conversation_stale", "stale_version"].includes(error.code)) throw error;
      const latest = await bridge.api(path);
      if (requestedEpoch !== epoch) return;
      session = latest;
      renderMessages();
      throw new Error("这段对话在另一处更新了。请核对最新一轮，原文字仍在输入框。");
    }
    if (requestedEpoch !== epoch) return;
    session = response;
    queuedMessage = null;
    renderMessages();
  }

  async function runBusy(callback) {
    if (busy) return;
    busy = true;
    updateControls();
    try {
      status("正在处理…");
      await callback();
      if (ui.status.textContent === "正在处理…") status();
    } catch (error) {
      status(error.message || "暂时无法处理。刚才的文字和附件还在这里。", true);
    } finally {
      busy = false;
      updateControls();
    }
  }

  function valuePresent(value) {
    return value !== undefined && value !== null && value !== "" && (!Array.isArray(value) || value.length > 0);
  }

  function beginOperation(id, supplied = {}, after = null) {
    if (busy) return;
    let spec;
    const values = normalizedOperationFields(supplied);
    try { spec = readOperationSpec(id, values); }
    catch (error) { status(error.message || "这项操作暂时无法打开。", true); return; }
    if (!spec?.fields) {
      status("这项操作暂时无法打开。", true);
      return;
    }
    clearOperation();
    operation = { id, spec, values: { ...values }, initial: { ...values }, index: 0, after, requestId: createId() };
    skipKnownFields();
    presentOperation();
  }

  function clearOperation() {
    if (operation) {
      for (const field of operation.spec.fields) {
        if (field.type === "password") delete operation.values[field.name];
      }
    }
    operation = null;
    selectedField = null;
    ui.secret.value = "";
  }

  function skipKnownFields() {
    while (operation?.spec.fields[operation.index] &&
      Object.hasOwn(operation.values, operation.spec.fields[operation.index].name)) operation.index++;
  }

  function readOperationSpec(id, values) {
    const spec = bridge.describe(id, values);
    if (!spec?.fields) return spec;
    const fields = id === "statement" && values.retain === "" ?
      spec.fields.filter(({ name }) => name !== "retentionDays") : spec.fields;
    return { ...spec, fields: [...fields.filter(({ type }) => type !== "password"),
      ...fields.filter(({ type }) => type === "password")] };
  }

  function saveField(value) {
    const field = selectedField;
    operation.values[field.name] = value;
    ui.secret.value = "";
    if (field.type === "password") {
      void runBusy(commitOperation);
      return;
    }
    try {
      operation.spec = readOperationSpec(operation.id, operation.values) ?? operation.spec;
    } catch (error) {
      delete operation.values[field.name];
      status(error.message || "这项资料暂时无法处理。", true);
      return;
    }
    operation.index = 0;
    skipKnownFields();
    presentOperation();
  }

  function fieldValue() {
    if (!selectedField || !operation) return;
    const field = selectedField;
    if (field.type === "password") {
      if (!ui.secret.value) { status("请先输入" + field.label + "。", true); return; }
      if (field.minLength && ui.secret.value.length < field.minLength) {
        status("至少输入 " + field.minLength + " 个字符。", true);
        return;
      }
      saveField(ui.secret.value);
      return;
    }
    const control = ui.field.querySelector("input, select, textarea");
    if (!control) return;
    if (!control.reportValidity()) return;
    const value = control.type === "file" ? control.files[0] : control.multiple ?
      [...control.selectedOptions].map((option) => option.value) : control.value;
    if (field.required && !valuePresent(value)) {
      status("请先填写" + field.label + "。", true);
      return;
    }
    saveField(value ?? "");
  }

  function makeField(field) {
    let control;
    if (["select", "multiple", "multiselect", "select-multiple"].includes(field.type) || field.options?.length) {
      control = node("select");
      control.multiple = ["select-multiple", "multiselect", "multiple"].includes(field.type) || field.multiple === true;
      if (!control.multiple) control.append(new Option("请选择", ""));
      for (const item of field.options ?? []) {
        if (!item.value) continue;
        const option = new Option(item.label, item.value);
        option.selected = Array.isArray(field.value) ? field.value.includes(item.value) : String(field.value ?? "") === item.value;
        control.add(option);
      }
    } else {
      control = node(field.type === "textarea" ? "textarea" : "input");
      if (field.type !== "textarea") control.type = dateTypes.has(field.type) || field.type === "file" ? field.type : "text";
      if (field.placeholder) control.placeholder = field.placeholder;
      if (field.type !== "file") control.value = field.value ?? "";
      else control.accept = field.accept ?? ".csv,.tsv,.json";
      if (field.type === "email") control.autocomplete = guestOperations.has(operation.id) ?
        (operation.id === "login" ? "username" : "email") : "off";
      if (field.type === "number") control.inputMode = "decimal";
    }
    control.required = Boolean(field.required);
    for (const attribute of ["min", "max", "step", "minLength", "maxLength", "pattern"]) {
      if (valuePresent(field[attribute])) control.setAttribute(attribute.toLowerCase(), field[attribute]);
    }
    control.id = "talk-operation-value";
    control.disabled = busy;
    control.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && (field.type !== "textarea" || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        fieldValue();
      }
    });
    return control;
  }

  function presentOperation() {
    const current = operation;
    selectedField = current?.spec.fields[current.index] ?? null;
    ui.prompt.hidden = !current && !review;
    ui.field.hidden = true;
    ui.field.replaceChildren();
    ui.secret.hidden = true;
    ui.secret.disabled = true;
    ui.prompt.replaceChildren();
    updateControls();
    if (!current) return;
    const field = selectedField;
    const box = bubble("assistant", field ? "请" + (field.options?.length || field.type === "checkbox" ? "选择" : "填写") + "「" + field.label + "」。" :
      guestOperations.has(current.id) ? "信息已齐。确认后只会交给身份验证。" : "确认你要办这一项，再提交。");
    box.prepend(node("h2", current.spec.title, "dialogue-operation-title"));
    const controls = [];
    if (!field) {
      const summary = current.spec.fields.filter(({ type, name }) => type !== "password" && !guestOperations.has(current.id) &&
        valuePresent(current.values[name])).map((row) => ({
        label: row.label,
        value: current.values[row.name] instanceof File ? current.values[row.name].name :
          (row.options ?? []).filter(({ value }) => [].concat(current.values[row.name]).includes(value)).map(({ label }) => label).join("、") ||
            (row.type === "checkbox" ? "已选择" : [].concat(current.values[row.name]).join("、")),
      }));
      if (summary.length) box.append(rows(summary));
      controls.push(button(guestOperations.has(current.id) ? current.spec.title : "确认提交", () =>
        void runBusy(commitOperation), { primary: true }));
      if (current.spec.fields.length && !guestOperations.has(current.id)) controls.push(button("重新核对", () => {
        current.index = 0;
        current.values = { ...current.initial };
        current.requestId = createId();
        skipKnownFields();
        presentOperation();
      }));
    } else if (field.type === "checkbox") {
      controls.push(button("是", () => saveField("on"), { primary: Boolean(field.value) }));
      if (!field.required) controls.push(button("否", () => saveField("")));
    } else if (field.type === "password") {
      ui.secret.hidden = false;
      ui.secret.disabled = false;
      ui.secret.autocomplete = current.id === "login" ? "current-password" : current.id === "register" ? "new-password" : "off";
      ui.secret.maxLength = field.maxLength > 0 ? field.maxLength : 1024;
      ui.secret.setAttribute("aria-label", field.label);
      ui.secret.focus({ preventScroll: true });
    } else {
      const label = node("label", field.label);
      label.htmlFor = "talk-operation-value";
      const control = makeField(field);
      ui.field.append(label, control);
      ui.field.hidden = false;
      control.focus({ preventScroll: true });
      if (!field.required) controls.push(button("先跳过", () => saveField("")));
    }
    controls.push(button("取消", () => { clearOperation(); presentOperation(); status(); }));
    actionBox(box, controls);
    ui.prompt.append(box);
    updateControls();
    bottom();
  }

  async function commitOperation() {
    const current = operation;
    if (!current) return;
    let response;
    try { response = await bridge.operate(current.id, current.values, current.requestId); }
    catch (error) {
      const passwordIndex = current.spec.fields.findIndex(({ type }) => type === "password");
      if (passwordIndex >= 0) {
        delete current.values[current.spec.fields[passwordIndex].name];
        current.index = passwordIndex;
        current.requestId = createId();
        presentOperation();
      }
      throw error;
    }
    if (operation === current) {
      clearOperation();
      presentOperation();
    }
    if (response?.message) localMessage(response.message);
    if (response?.panel && Object.hasOwn(panels, response.panel)) {
      changePanel(response.panel, { resultId: operationResults[current.id] });
    } else if (!guestOperations.has(current.id) && currentPanel !== "home") {
      void renderSubject(operationResults[current.id]);
    }
    await current.after?.(response);
  }

  async function resumeGuest() {
    if (queuedGuestText) {
      ui.input.value = queuedGuestText;
      queuedGuestText = "";
    }
    if (!ui.input.hidden) ui.input.focus({ preventScroll: true });
  }

  function canUseModel() {
    return Boolean(preference?.textModel && state.user && state.dashboard && !state.dashboard.needsHousehold &&
      !state.offline && !operation && !review && !pendingReply && !attachments.length);
  }

  function updateControls() {
    const field = selectedField;
    const formMode = Boolean(operation);
    ui.input.hidden = formMode;
    ui.input.disabled = formMode || busy;
    ui.attachments.hidden = !attachments.length || formMode;
    ui.attach.hidden = formMode || Boolean(review);
    ui.record.hidden = formMode || Boolean(review);
    ui.attach.disabled = busy;
    ui.record.disabled = busy;
    ui.send.hidden = formMode && (!field || field.type === "checkbox");
    ui.send.disabled = busy || Boolean(recording) || (!formMode && !review && !ui.input.value.trim() && !attachments.length);
    ui.send.textContent = review ? "采用这段文字" : field?.type === "password" ? operation.spec.title :
      formMode ? "继续" : pendingReply ? "回复" : "发送";
    ui.input.placeholder = review ? "核对或补入这份材料上的文字…" : pendingReply ? "回复这一问…" : "说一句你想办的事…";
    if (field?.type === "password") ui.secret.disabled = busy;
    const fieldControl = ui.field.querySelector("input,select,textarea");
    if (fieldControl) fieldControl.disabled = busy;
    ui.send.setAttribute("aria-busy", String(busy));
    const modelAvailable = canUseModel();
    ui["model-permission"].hidden = !modelAvailable;
    ui.model.disabled = busy || !modelAvailable;
    if (!modelAvailable) ui.model.checked = false;
  }

  function addFiles(input) {
    const notices = [];
    for (const file of input) {
      const kind = kindOf(file);
      if (!kind) { notices.push("只支持图片、PCM WAV 或账单。"); continue; }
      if (file.size === 0 || file.size > fileLimit(kind)) { notices.push("有一份附件为空或超过大小限制。"); continue; }
      if (attachments.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)) continue;
      if (attachments.length >= 3) { notices.push("一条消息最多带 3 份附件。"); break; }
      attachments.push({ id: createId(), kind, file, url: kind === "statement" ? null : URL.createObjectURL(file), open: false });
    }
    if (notices.length) status([...new Set(notices)].join(" "), true);
    renderAttachments();
  }

  function releaseAttachment(item) {
    if (item.url) URL.revokeObjectURL(item.url);
  }

  function removeFile(item) {
    releaseAttachment(item);
    attachments = attachments.filter(({ id }) => id !== item.id);
    if (review?.item === item) finishReview(false);
    renderAttachments();
  }

  async function enableMedia() {
    const enabled = await bridge.api("/v1/assistant/preferences", {
      method: "PUT", body: { mediaConsent: true }, key: "talk-consent:" + createId(),
    });
    preference = { ...preference, ...enabled };
    renderAttachments();
  }

  async function retainAttachment(item) {
    if (!state.user || !artifactEnabled) return;
    const authEpoch = epoch;
    const content = await base64(item.file);
    if (authEpoch !== epoch || !attachments.includes(item)) return;
    const result = await bridge.api("/v1/artifacts", {
      method: "POST", key: "talk-artifact:" + item.id,
      body: { kind: item.kind, mime: item.kind === "audio" ? "audio/wav" : item.file.type, content, consent: true, retentionDays: 7 },
    });
    if (authEpoch !== epoch || !attachments.includes(item)) return;
    if (result.state !== "available") throw new Error("原件本次未留存，请检查私有原件或重新选择。");
    item.artifactId = result.id;
    item.open = true;
    renderAttachments();
    status("已在本人空间留存这份原件 7 天。");
  }

  async function recognize(item) {
    if (!state.user || !preference?.media || !preference.mediaConsent) return;
    const authEpoch = epoch;
    const original = item.artifactId ? { artifactId: item.artifactId } :
      { kind: item.kind, mime: item.kind === "audio" ? "audio/wav" : item.file.type, content: await base64(item.file) };
    if (authEpoch !== epoch || !attachments.includes(item)) return;
    const result = await bridge.api("/v1/intakes/media", {
      method: "POST", key: "talk-media:" + item.id, body: { ...original, shareWithProvider: true },
    });
    if (authEpoch !== epoch || !attachments.includes(item)) return;
    item.receiptId = result.id;
    item.proposed = (result.text ?? "").slice(0, 2000);
    item.open = true;
    renderAttachments();
    if (item.proposed) status("识别完成，请核对文字再采用。");
    else status("识别回执已保存。你可以在这里补入文字。");
  }

  function editTranscript(item) {
    review = { item, initial: ui.input.value };
    ui.input.value = item.transcript || item.proposed || "";
    ui.prompt.hidden = false;
    const box = bubble("assistant", "核对这份" + mediaNames[item.kind] + "的文字。" + (item.proposed ? "可以改正金额、日期或删掉无关信息。" : ""));
    actionBox(box, [button("取消", () => finishReview(false))]);
    ui.prompt.replaceChildren(box);
    updateControls();
    ui.input.focus({ preventScroll: true });
    bottom();
  }

  function finishReview(save) {
    if (!review) return;
    const { item, initial } = review;
    if (save) {
      item.transcript = ui.input.value.trim();
      item.state = item.transcript && item.receiptId ? "recognized" : item.transcript ? "attached" : "unavailable";
    }
    ui.input.value = initial;
    review = null;
    presentOperation();
    renderAttachments();
    if (save) status("已采用这份附件的文字。");
  }

  function renderAttachments() {
    ui.attachments.replaceChildren();
    ui.attachments.hidden = !attachments.length || Boolean(operation);
    for (const item of attachments) {
      const preview = node("details", "", "dialogue-file");
      preview.open = item.open;
      preview.addEventListener("toggle", () => { item.open = preview.open; });
      const summary = node("summary", item.file.name);
      summary.setAttribute("aria-label", "预览" + mediaNames[item.kind] + " " + item.file.name);
      preview.append(summary);
      const content = node("div", "", "dialogue-file-content");
      const actions = [];
      if (item.kind === "statement") {
        content.append(node("p", "由本人选择账户后预览账单；确认前只是一份材料。"));
        actions.push(button("预览账单行", () => beginOperation("statement", { file: item.file }, () => removeFile(item)),
          { disabled: !state.user }));
      } else {
        const media = node(item.kind === "image" ? "img" : "audio");
        media.src = item.url;
        if (item.kind === "image") media.alt = "所选图片的本机预览";
        else { media.controls = true; media.preload = "metadata"; }
        content.append(media);
        if (item.transcript) content.append(node("p", item.transcript, "dialogue-transcript"));
        if (item.proposed && !item.transcript) content.append(node("p", item.proposed, "dialogue-transcript"));
        if (preference?.media && state.user && !item.receiptId) {
          content.append(node("p", "原件只在你同意后发送给 DeepSeek 识别。请先查看并遮挡无关信息。"));
          if (preference.mediaConsent) actions.push(button("同意识别这一份", () => void runBusy(() => recognize(item))));
          else actions.push(button("允许逐份授权识别", () => void runBusy(enableMedia)));
        } else if (!item.transcript && !item.proposed) {
          content.append(node("p", "可在此补入这份材料的文字。原件目前只在本机预览。"));
        }
        if (artifactEnabled && state.user) {
          if (item.artifactId) {
            content.append(node("p", "这份原件已在本人空间另留 7 天。"));
            actions.push(button("管理私有原件", () => changePanel("settings")));
          } else actions.push(button("在本人空间另留原件 7 天", () => void runBusy(() => retainAttachment(item))));
        }
        if (item.proposed && !item.transcript) actions.push(button("采用识别文字", () => {
          item.transcript = item.proposed;
          item.state = "recognized";
          renderAttachments();
        }));
        actions.push(button(item.transcript || item.proposed ? "修改附件文字" : "补入附件文字", () => editTranscript(item)));
      }
      actionBox(content, actions);
      preview.append(content);
      const slot = node("div", "", "dialogue-fileslot");
      const remove = button("移除", () => removeFile(item));
      remove.className = "dialogue-file-remove";
      remove.setAttribute("aria-label", "移除" + mediaNames[item.kind] + " " + item.file.name);
      slot.append(preview, remove);
      ui.attachments.append(slot);
    }
    updateControls();
  }

  async function toggleRecording() {
    if (recording) {
      if (recording.recorder?.state === "recording") recording.recorder.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
      status("此浏览器暂时不能在页面内录音。可以添加 PCM WAV，或直接输入文字。", true);
      return;
    }
    const capture = { epoch, parts: [], recorder: null, stream: null };
    recording = capture;
    updateControls();
    ui.record.disabled = true;
    status("等待麦克风授权…");
    try {
      capture.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recording !== capture || epoch !== capture.epoch) {
        capture.stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const recorder = new MediaRecorder(capture.stream);
      capture.recorder = recorder;
      recorder.addEventListener("dataavailable", ({ data }) => { if (data.size) capture.parts.push(data); });
      recorder.addEventListener("error", () => {
        closeCapture(capture);
        status("录音中断。可以重试，或添加 PCM WAV。", true);
      }, { once: true });
      recorder.addEventListener("stop", async () => {
        closeCapture(capture);
        if (capture.epoch !== epoch || capture.discard) return;
        let audio;
        try {
          audio = new AudioContext();
          const blob = new Blob(capture.parts, { type: recorder.mimeType });
          const decoded = await audio.decodeAudioData(await blob.arrayBuffer());
          if (capture.epoch !== epoch || capture.discard) return;
          addFiles([pcmRecording(decoded)]);
          status("录音已在本机预览，可试听后选择如何处理。");
        } catch {
          status("无法读取这段录音。请重录、上传 PCM WAV 或直接输入文字。", true);
        } finally {
          if (audio) await audio.close().catch(() => {});
        }
      }, { once: true });
      recorder.start();
      capture.timer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 20_000);
      ui.record.textContent = "结束录音";
      ui.record.setAttribute("aria-label", "结束录音");
      ui.record.disabled = false;
      status("正在录音，最多 20 秒。");
    } catch {
      closeCapture(capture);
      status("现在无法使用麦克风。请允许麦克风，或添加 PCM WAV / 输入文字。", true);
    }
  }

  function closeCapture(capture) {
    clearTimeout(capture.timer);
    capture.stream?.getTracks().forEach((track) => track.stop());
    if (recording !== capture) return;
    recording = null;
    ui.record.textContent = "录语音";
    ui.record.setAttribute("aria-label", "录一段语音");
    updateControls();
  }

  function submitInput() {
    if (busy || recording) return;
    if (operation) { fieldValue(); return; }
    if (review) { finishReview(true); return; }
    const text = ui.input.value.trim();
    if (!text && !attachments.length) return;
    if (state.offline) {
      status("连接暂未恢复，文字和附件暂留在这一页。", true);
      return;
    }
    if (!state.user || state.dashboard?.needsHousehold) {
      if (!state.user && /^(登录|登入|注册|建立个人空间)$/u.test(text)) {
        ui.input.value = "";
        beginOperation(/登录|登入/u.test(text) ? "login" : "register", {}, resumeGuest);
      } else {
        queuedGuestText = text;
        const authNeeded = state.user ? "建立账本或接受邀请后，可以继续这件事。" : "请先登录或建立个人空间。刚才的文字暂留在这一页。";
        status(authNeeded, true);
        renderStart();
        ui.scroll.scrollTop = 0;
      }
      return;
    }
    const statement = attachments.find(({ kind }) => kind === "statement");
    const files = attachments.filter(({ kind }) => kind !== "statement");
    if (secretText.test(text) || files.some(({ transcript }) => transcript && secretText.test(transcript))) {
      status("安全凭据请在专用提示里输入。请先移除消息或附件文字中的凭据。", true);
      return;
    }
    if (statement && !text && !files.length) {
      beginOperation("statement", { file: statement.file }, () => removeFile(statement));
      return;
    }
    if (statement) {
      status("账单需要选定账户后单独预览。可先预览账单行，或移除账单后发这条消息。", true);
      return;
    }
    const fields = { ...(text ? { text } : {}), ...(files.length ? { attachments: files.map(turnPayload) } : {}),
      ...(text && canUseModel() && ui.model.checked ? { allowModel: true } : {}) };
    if (pendingReply && text) {
      fields.replyTo = { turnId: pendingReply.turn.id, cardId: pendingReply.card.id };
    }
    const requestedEpoch = epoch;
    void runBusy(async () => {
      await sendMessage(fields);
      if (requestedEpoch !== epoch) return;
      ui.input.value = "";
      ui.model.checked = false;
      for (const item of files) removeFile(item);
    });
  }

  async function synchronize() {
    const next = bridge.state() ?? {};
    const actor = next.user?.id ?? null;
    const changedIdentity = actor !== identity;
    const workspaceReady = Boolean(next.dashboard && !next.dashboard.needsHousehold);
    const workspaceOpened = workspaceReady && (!state.dashboard || state.dashboard.needsHousehold);
    if (changedIdentity) {
      const guestFiles = identity === null && actor !== null;
      ++epoch;
      identity = actor;
      session = null;
      loadingSession = null;
      preference = undefined;
      artifactEnabled = false;
      confirmed.clear();
      pendingReply = null;
      localMessages.length = 0;
      queuedMessage = null;
      if (!guestFiles && !next.offline) {
        attachments.forEach(releaseAttachment);
        attachments = [];
        queuedGuestText = "";
        ui.input.value = "";
      }
      review = null;
      if (!guestFiles || !busy) {
        clearOperation();
        presentOperation();
      }
    }
    const reconnecting = state.offline && !next.offline;
    state = next;
    renderMessages({ scroll: false });
    renderAttachments();
    if (!busy || changedIdentity || state.offline) void renderSubject();
    if ((changedIdentity || reconnecting || workspaceOpened) && actor && workspaceReady && !next.offline) {
      const requestedEpoch = epoch;
      await Promise.allSettled([
        obtainSession({ fresh: reconnecting }).then(() => { if (requestedEpoch === epoch) renderMessages(); }).catch((error) => status(error.message, true)),
        bridge.api("/v1/assistant/preferences").then((result) => {
          if (requestedEpoch !== epoch) return;
          preference = result;
          renderAttachments();
        }).catch(() => {
          if (requestedEpoch === epoch && attachments.length) status("暂时无法核对识别设置，可直接补文字。");
        }),
        bridge.api("/v1/artifacts").then((result) => {
          if (requestedEpoch !== epoch) return;
          artifactEnabled = Boolean(result?.enabled);
          renderAttachments();
        }),
      ]);
    }
  }

  ui.input.addEventListener("input", updateControls);
  ui.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      submitInput();
    }
  });
  ui.secret.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); submitInput(); }
  });
  ui.send.addEventListener("click", submitInput);
  ui.files.addEventListener("change", () => { addFiles(ui.files.files); ui.files.value = ""; });
  ui.attach.addEventListener("click", () => ui.files.click());
  ui.record.addEventListener("click", () => void toggleRecording());
  ui.help.addEventListener("click", () => {
    showHelp = !showHelp;
    renderStart();
    void renderSubject();
    if (showHelp) ui.scroll.scrollTop = 0;
  });
  ui.care.addEventListener("click", () => { changePanel("care"); ui.scroll.scrollTop = 0; });
  ui.navigation.addEventListener("click", (event) => {
    const target = event.target.closest("a");
    if (!target || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const more = target.closest("details");
    if (more) {
      more.open = false;
      more.querySelector("summary").focus({ preventScroll: true });
    }
    changePanel(target.hash.slice(1));
  });
  ui.signout.addEventListener("click", () => void runBusy(async () => {
    await bridge.signOut(createId());
    await synchronize();
  }));
  window.addEventListener("hashchange", () => {
    currentPanel = panelFromHash();
    showHelp = false;
    renderStart();
    void renderSubject();
    ui.scroll.scrollTop = 0;
  });
  window.addEventListener("workbench:state", () => void synchronize());
  document.addEventListener("workbench:state", (event) => { if (!event.bubbles) void synchronize(); });
  document.addEventListener("workbench:panel", ({ detail }) => {
    if (detail?.panel) changePanel(detail.panel);
  });
  document.addEventListener("workbench:reset", () => {
    ++epoch;
    session = null;
    loadingSession = null;
    localMessages.length = 0;
    confirmed.clear();
    queuedMessage = null;
    renderMessages();
  });
  document.addEventListener("workbench:operation", ({ detail }) => {
    if (detail?.id) beginOperation(detail.id, detail.fields, detail.after);
  });
  window.addEventListener("pagehide", (event) => {
    if (recording) {
      recording.discard = true;
      closeCapture(recording);
    }
    if (!event.persisted) attachments.forEach(releaseAttachment);
  });
  void synchronize();
}
