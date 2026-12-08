import { renderSpendingInsights } from "/spending-insights.mjs";

const template = document.getElementById("operation-templates");
const operationSource = document.importNode(template.content, true);
const elements = new Map(Array.from(operationSource.querySelectorAll("[id]"), (element) => [element.getAttribute("id"), element]));
const get = (id) => elements.get(id);
const panels = new Map(Array.from(operationSource.querySelectorAll("[data-panel]"), (element) => [element.id, element]));
const originalSelects = Array.from(operationSource.querySelectorAll("select"));
const originalDates = Array.from(operationSource.querySelectorAll("[data-today]"));
const operations = new Map();
let mountedPanel;
let offline = !navigator.onLine;
let activeOperation;
let nextPanel;
let preparedPanel;
const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const yuan = (minor) => minor == null ? "待补数据" : currency.format(minor / 100);
const today = () => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
let dashboard;
let draftEditing;
let bridge;
let currentUser;
let workbenchEpoch = 0;
const keys = new WeakMap();
let grantsByMember = [];
let publicProducts = [];
let publicProofEpoch = 0;
let stopExposure;
const motionKey = "chicken-egg.reduce-motion";
const systemReduction = window.matchMedia("(prefers-reduced-motion: reduce)");

function clearCoopEffects() {
  for (const subject of document.querySelectorAll("[data-coop-playing]")) delete subject.dataset.coopPlaying;
}

function applyMotionPreference(reduced) {
  get("workbench-reduce-motion").checked = reduced;
  if (reduced) {
    document.documentElement.dataset.reduceMotion = "1";
    clearCoopEffects();
  } else delete document.documentElement.dataset.reduceMotion;
}

const motionPreference = get("workbench-reduce-motion");
try { applyMotionPreference(localStorage.getItem(motionKey) === "1"); }
catch { applyMotionPreference(false); }
motionPreference.addEventListener("change", () => {
  applyMotionPreference(motionPreference.checked);
  try {
    if (motionPreference.checked) localStorage.setItem(motionKey, "1");
    else localStorage.removeItem(motionKey);
  } catch {
    notice("当前浏览器只在此页面保留动画设置。");
  }
});
window.addEventListener("storage", (event) => {
  if (event.key === motionKey || event.key === null) applyMotionPreference(event.newValue === "1");
});
systemReduction.addEventListener?.("change", (event) => { if (event.matches) clearCoopEffects(); });

function notice(text = "", bad = false) {
  const status = document.getElementById("talk-status");
  status.textContent = text;
  status.classList.toggle("problem", bad);
}

function notifyState() { document.dispatchEvent(new Event("workbench:state")); }

function showOperation(id, target = document) {
  target.dispatchEvent(new CustomEvent("workbench:operation", { bubbles: true, detail: { id } }));
}

async function api(path, { method = "GET", body, key } = {}) {
  const epoch = workbenchEpoch;
  const response = await fetch(path, {
    method, cache: "no-store",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(key ? { "Idempotency-Key": key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = response.status === 204 ? null : await response.json();
  if (epoch !== workbenchEpoch) throw new Error("连接状态已变化，请重新验证账户");
  if (!response.ok) {
    const error = new Error(payload?.message ?? "服务暂不可用");
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  return payload;
}

const post = (path, body, key = crypto.randomUUID()) => api(path, { method: "POST", body, key });
const patch = (path, body, key = crypto.randomUUID()) => api(path, { method: "PATCH", body, key });

function cents(value, { allowZero = false, optional = false } = {}) {
  if (optional && !value) return null;
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(value)) throw new Error("请填写精确到分的金额");
  const [whole, fraction = ""] = value.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!allowZero && amount === 0) throw new Error("该金额需要大于 0");
  return amount;
}

function dom(tag, value, parent, className) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (className) item.className = className;
  if (parent) parent.append(item);
  return item;
}

function control(parent, label, callback) {
  const button = dom("button", label, parent);
  button.type = "button";
  button.addEventListener("click", () => complete(button, callback));
  return button;
}

function coopEffect(target, effect) {
  if (!target || motionPreference.checked || systemReduction.matches || target.closest("[hidden]")) return;
  if (target.dataset.coopPlaying) {
    delete target.dataset.coopPlaying;
    // Restart a replay even when its last animation is still playing.
    target.getBoundingClientRect();
  }
  target.dataset.coopPlaying = effect;
}

function coopReplay(area, target, effect, label) {
  const button = dom("button", label, area, "coop-replay");
  button.type = "button";
  button.dataset.coopEffect = effect;
  button.addEventListener("click", () => coopEffect(target, effect));
  return button;
}

function coopScene(area, variant) {
  const scene = dom("div", undefined, area, "coop-mini-scene " + variant);
  const subject = dom("div", undefined, scene, "coop-subject");
  subject.setAttribute("aria-hidden", "true");
  subject.addEventListener("animationend", () => delete subject.dataset.coopPlaying);
  return { scene, subject };
}

async function complete(button, callback) {
  if (button.disabled) return;
  button.disabled = true;
  if (!keys.has(button)) keys.set(button, crypto.randomUUID());
  notice("正在办理…");
  try {
    const message = await callback(keys.get(button));
    if (message) notice(message);
    else if (document.getElementById("talk-status").textContent === "正在办理…") notice("");
    keys.delete(button);
  } catch (error) {
    notice(error instanceof TypeError ? "连接中断，请回到原操作重试。" : error.message, true);
    if (error.status && error.status < 500 && ![409, 429].includes(error.status)) keys.delete(button);
    if (error.status === 401 && currentUser) clearPrivateView();
  } finally {
    button.disabled = false;
  }
}

function bind(id, callback) {
  const form = get(id);
  const panel = form.closest("[data-panel]")?.id ?? form.closest("section")?.id;
  const label = form.querySelector("button");
  const container = form.parentElement;
  form.remove();
  operations.set(id, { form, panel, label, container, callback });
}

function currentOperations(panel) {
  const stage = !currentUser ? "auth" : dashboard?.needsHousehold ? "setup" : null;
  if (offline || (stage && panel && panel !== stage)) return [];
  return Array.from(operations.entries()).filter(([, operation]) => {
    if (stage) return operation.panel === stage;
    const node = panels.get(operation.panel);
    if (!node || (panel && panel !== operation.panel) || operation.form.hidden ||
        (operation.panel === "bridge" && !bridge?.sourceKey) ||
        (operation.dynamic && !node.contains(operation.container))) return false;
    for (let parent = operation.container; parent && parent !== panels.get(operation.panel); parent = parent.parentElement) {
      if (parent.hidden) return false;
    }
    return true;
  });
}

function dateOperation(area, id, panel, title, dateLabel, callback, min = "") {
  const button = dom("button", title, area);
  button.type = "button";
  const form = document.createElement("form");
  form.id = id;
  const label = dom("label", dateLabel, form);
  const field = dom("input", undefined, label);
  field.type = "date";
  field.name = "date";
  field.required = true;
  field.min = min;
  operations.set(id, { panel, form, label: button, container: area, dynamic: true, callback });
  button.addEventListener("click", () => showOperation(id, button));
}

function clearDateOperations(prefix) {
  for (const [id, operation] of operations) if (operation.dynamic && id.startsWith(prefix)) operations.delete(id);
}

function exposedControls(form, values) {
  const id = form.getAttribute("id");
  const discretionary = id === "decision" && (values.purpose ?? form.elements.purpose.value) === "discretionary";
  const yieldReceipt = id === "draft" && cashYieldKinds.has(values.kind ?? form.elements.kind.value);
  return Array.from(form.elements).filter((element) => {
    if (!element.name || element.readOnly || ["hidden", "submit", "button"].includes(element.type) || element.tagName === "FIELDSET") return false;
    if (id === "decision" && element.closest("#discretionary-fields")) return discretionary;
    if (id === "draft" && element.name === "reference") return yieldReceipt;
    return !element.matches(":disabled");
  });
}

function fieldTitle(element) {
  const label = (element.labels?.[0] ?? element.closest("label"))?.cloneNode(true);
  for (const control of label?.querySelectorAll("input,select,textarea") ?? []) control.remove();
  return label?.textContent.trim().replace(/\s+/gu, " ") || element.getAttribute("aria-label") || element.name;
}

function isSecret(id, { type, name }) {
  return type === "password" || (name === "code" && ["accept", "team-join", "redeem"].includes(id));
}

function fieldOptions(element, values) {
  if (element.form.getAttribute("id") === "public-lookup" && Object.hasOwn(values, "productId") && element.name !== "productId") {
    const product = publicProducts.find(({ id }) => id === values.productId);
    if (element.name === "locale") return (product?.locales ?? []).map((value) => ({ value, label: value }));
    return (product?.topics ?? []).map(({ id: value, label }) => ({ value, label }));
  }
  return Array.from(element.options).filter((option) => !option.disabled && !option.hidden)
    .map(({ value, label }) => ({ value, label }));
}

function describe(id, values = {}) {
  const operation = currentOperations().find(([name]) => name === id)?.[1];
  if (!operation) return null;
  const { form, panel, label } = operation;
  const fields = exposedControls(form, values).map((element) => {
    const type = element.tagName === "SELECT" ? (element.multiple ? "multiselect" : "select") :
      element.tagName === "TEXTAREA" ? "textarea" : element.type;
    const secret = isSecret(id, element);
    const options = element.options ? fieldOptions(element, values) : undefined;
    const value = secret || type === "file" ? "" : type === "checkbox" ? (element.checked ? "on" : "") :
      type === "multiselect" ? Array.from(element.selectedOptions, (option) => option.value) : element.value;
    const yieldRequired = id === "draft" && cashYieldKinds.has(values.kind ?? form.elements.kind.value);
    return { name: element.name, label: fieldTitle(element), type: secret ? "password" : type, value,
      required: element.required || (yieldRequired && (element.name === "sourceKey" || (element.name === "reference" && !draftEditing?.fields.artifactId))),
      min: element.min, max: element.max, step: element.step, minLength: element.minLength >= 0 ? element.minLength : undefined,
      maxLength: element.maxLength >= 0 ? element.maxLength : undefined, pattern: element.pattern,
      placeholder: element.placeholder, accept: element.accept, options };
  });
  return { id, title: label.textContent, panel, fields };
}

function setField(element, value) {
  if (element.type === "checkbox") {
    if (![true, false, "on", ""].includes(value)) throw new Error(`请核对${fieldTitle(element)}`);
    element.checked = value === true || value === "on";
  } else if (element.type === "file" && value instanceof File) {
    const files = new DataTransfer();
    files.items.add(value);
    element.files = files.files;
  } else if (element.multiple && element.tagName === "SELECT" && Array.isArray(value)) {
    const allowed = new Set(fieldOptions(element, {}).map((option) => option.value));
    if (value.some((item) => !allowed.has(item))) throw new Error(`请核对${fieldTitle(element)}`);
    for (const option of element.options) option.selected = value.includes(option.value);
  } else {
    if (typeof value !== "string" || (element.type === "file" && value) || element.multiple ||
        (element.tagName === "SELECT" && value && !fieldOptions(element, {}).some((option) => option.value === value))) {
      throw new Error(`请核对${fieldTitle(element)}`);
    }
    element.value = value;
    if (element.value !== value && !(element.type === "text" || element.type === "email" || element.type === "textarea")) {
      throw new Error(`请核对${fieldTitle(element)}`);
    }
  }
}

function validateFields(controls) {
  for (const element of controls) {
    const length = element.value.length;
    if (!element.checkValidity() || (length && element.minLength > length) || (element.maxLength >= 0 && element.maxLength < length)) {
      throw new Error(`请核对${fieldTitle(element)}${element.validationMessage ? ` · ${element.validationMessage}` : ""}`);
    }
  }
}

async function operate(id, values, requestId) {
  const operation = currentOperations().find(([name]) => name === id)?.[1];
  if (!operation) throw new Error("当前无法使用该操作，请重新核对登录和权限。");
  if (activeOperation) throw new Error("上一项操作仍在办理，请稍后重试。");
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("请填写本次需要的资料。");
  const { form, panel, container, callback } = operation;
  const controls = exposedControls(form, values);
  const names = new Set(controls.map(({ name }) => name));
  if (Object.keys(values).some((name) => !names.has(name))) throw new Error("有一项资料不适用于当前操作，请重新核对。");
  activeOperation = id;
  nextPanel = null;
  try {
    const controller = { decision: "purpose", draft: "kind", "public-lookup": "productId" }[id];
    if (controller && Object.hasOwn(values, controller) && form.elements[controller].value !== values[controller]) {
      setField(form.elements[controller], values[controller]);
      form.elements[controller].dispatchEvent(new Event("change", { bubbles: true }));
    }
    for (const element of controls) if (Object.hasOwn(values, element.name)) setField(element, values[element.name]);
    validateFields(controls);
    const message = await callback(Object.fromEntries(new FormData(form)), form, requestId || crypto.randomUUID());
    const disclosure = container?.closest("details");
    if (disclosure) disclosure.open = true;
    const target = nextPanel ?? (panels.has(panel) ? panel : undefined);
    if (target === panel && target) preparedPanel = target;
    return { message, panel: target };
  } catch (error) {
    if (error.status === 401 && currentUser) clearPrivateView();
    if (error instanceof TypeError) throw new Error("连接中断，请从这一项操作重试。");
    throw error;
  } finally {
    for (const element of controls) if (element.type === "file" || isSecret(id, element)) element.value = "";
    activeOperation = null;
    nextPanel = null;
  }
}

function list(id, rows, empty, build) {
  const target = get(id);
  target.replaceChildren();
  if (!rows.length) { dom("p", empty, target); return; }
  for (const value of rows) build(value, dom("div", undefined, target, "entry"));
}

function options(selector, items, label) {
  for (const select of originalSelects.filter((item) => item.matches(selector))) {
    const previous = new Set(Array.from(select.selectedOptions, ({ value }) => value));
    select.replaceChildren(dom("option", label));
    select.options[0].value = "";
    for (const item of items) {
      const option = dom("option", item.label, select);
      option.value = item.id;
      option.selected = previous.has(item.id);
    }
    if (items.length === 1 && select.required && !select.value) select.value = items[0].id;
  }
}

function renderOpening() {
  get("desk-title").textContent = dashboard.household.name;
  get("home-status").textContent = `当前可见 ${dashboard.accounts.length} 个账户 · 上海业务日 ${today()}`;
  get("available").textContent = yuan(dashboard.totalAvailableMinor);
  get("care-balance").textContent = "当前可用 " + yuan(dashboard.totalAvailableMinor);
  const due = dashboard.plans.find((item) => item.mandatory && item.status === "scheduled" && item.remainingMinor > 0);
  get("next-due").textContent = due ? `下一笔必付 · ${due.date} ${due.description} ${yuan(due.remainingMinor)}` : "暂无已录入的到期义务";
  get("goal-summary").textContent = dashboard.goals.length ? `你正在养 ${dashboard.goals.length} 个愿望` : "可以先给想做的事起个名字。";
  options("select[data-accounts]", dashboard.accounts.map((item) => ({ id: item.id, label: `${item.name} · ${yuan(item.availableMinor)}` })), "选择一个账户");
  options("select[data-owned-accounts]", dashboard.accounts.filter(({ isOwner, analysisOnly }) => isOwner && !analysisOnly)
    .map(({ id, name }) => ({ id, label: name })), "选择本人账户");
  options("select[data-investments]", dashboard.accounts.filter(({ kind }) => kind === "investment")
    .map((item) => ({ id: item.id, label: item.name })), "选择投资账户");
  options("select[data-goals]", dashboard.goals.map((item) => ({ id: item.id, label: item.name })), "选择愿望");
  options("select[data-eggs]", (dashboard.eggs || []).filter((item) => item.availableMinor > 0).map((item) =>
    ({ id: item.id, label: `${item.date} · ${yuan(item.availableMinor)}` })), "选择收益蛋");
  options("#forecast-plans", dashboard.plans.filter(({ status }) => status === "scheduled")
    .map(({ id, description }) => ({ id, label: description })), "不延后");
}

function openPanel(panel) {
  if (activeOperation) nextPanel = panel;
  else document.dispatchEvent(new CustomEvent("workbench:panel", { detail: { panel } }));
}

function showGate() {
  currentUser = null;
  dashboard = null;
  clearView();
  notifyState();
}

async function load() {
  const { user } = await api("/v1/auth/session");
  const home = await api("/v1/home");
  currentUser = user;
  dashboard = home;
  if (!dashboard.needsHousehold) renderOpening();
  notifyState();
}

function readBridge() {
  try { bridge = JSON.parse(sessionStorage.getItem("chicken-egg.bridge.v1") ?? "null"); }
  catch { bridge = null; }
  if (!bridge || typeof bridge.title !== "string" || !bridge.title.trim()) bridge = null;
}

function seedBridge() {
  const form = get("bridge-form");
  if (!bridge) return;
  form.elements.title.value = bridge.title;
  form.elements.amount.value = bridge.amountMinor == null ? "" : (bridge.amountMinor / 100).toString();
  form.elements.dueDate.value = bridge.dueDate || today();
}

const panelReaders = {
  bridge: seedBridge, intake: renderDrafts, ledger: renderLedgerPanel, calendar: renderCalendarPanel, returns: renderReturnsPanel,
  insights: () => renderSpendingInsights(get("spending-insights"), { api: async (path) => {
    try { return await api(path); }
    catch (error) {
      if (error.status === 401 && currentUser) clearPrivateView();
      throw error;
    }
  } }),
  plans: renderPlans, goals: async () => { renderGoals(); await renderGoalShares(); }, reports: renderReports, settings: renderSettings, membership: renderCommerce,
};

function clearView() {
  clearCoopEffects();
  stopExposure?.();
  mountedPanel?.remove();
  mountedPanel = null;
}

async function view(panel, host) {
  const node = panels.get(panel);
  if (!node || offline || !currentUser || dashboard?.needsHousehold) return;
  if (mountedPanel !== node) clearView();
  mountedPanel = node;
  node.hidden = false;
  node.classList.add("dialogue-detail");
  host.replaceChildren(node);
  if (preparedPanel === panel) preparedPanel = null;
  else {
    try { await panelReaders[panel]?.(); }
    catch (error) {
      if (error.status === 401) clearPrivateView();
      throw error;
    }
  }
}

async function refresh() {
  dashboard = await api("/v1/home");
  renderOpening();
  notifyState();
}

const cashYieldKinds = new Set(["interest", "dividend"]);

function updateYieldEvidence() {
  const { kind, sourceKey, reference } = get("draft").elements;
  const yieldReceipt = cashYieldKinds.has(kind.value);
  sourceKey.required = yieldReceipt;
  get("draft-source-label").textContent = yieldReceipt ? "已核对的来源业务编号" : "原始凭证号（可选）";
  get("yield-evidence").hidden = !yieldReceipt;
  reference.disabled = !yieldReceipt;
  reference.required = yieldReceipt && !draftEditing?.fields.artifactId;
}

function fillCandidate(candidate) {
  const form = get("draft");
  form.elements.kind.value = candidate.kind;
  form.elements.amount.value = (candidate.amountMinor / 100).toString();
  form.elements.date.value = candidate.date || today();
  form.elements.description.value = candidate.description;
  updateYieldEvidence();
}

get("draft").elements.kind.addEventListener("change", updateYieldEvidence);

async function renderDrafts() {
  const [{ drafts }, { enabled }] = await Promise.all([api("/v1/drafts"), api("/v1/artifacts")]);
  get("statement-retention").hidden = !enabled;
  get("statement-retention").disabled = !enabled;
  list("draft-list", drafts, "暂无草稿。", (item, area) => {
    const fields = item.fields;
    dom("strong", `${fields.description} · ${yuan(fields.amountMinor)}`, area);
    dom("p", `${fields.date} · ${item.status === "posted" ? "已核实入账" : item.status === "prepared" ? "等待原回执" : "待确认"}`, area);
    if (item.receiptId) {
      control(area, "查原账回执", async () => {
        const detail = await api("/v1/transactions/" + item.receiptId);
        return `回执 ${detail.id} · ${yuan(detail.amountMinor)}`;
      });
    } else {
      if (item.status !== "prepared") control(area, "修改草稿", () => {
        const form = get("draft");
        draftEditing = item;
        fillCandidate({ ...fields, kind: fields.kind === "yield" ? fields.yieldComponent : fields.kind });
        for (const field of ["accountId", "targetAccountId", "sourceKey", "reference", "planId", "originalReceiptId"]) form.elements[field].value = fields[field] ?? "";
        form.querySelector("button").textContent = "保存修改";
        showOperation("draft", area);
      });
      if (item.status === "prepared") control(area, "查看原入账任务", async () => {
        const { task } = await api(`/v1/drafts/${item.id}/accounting-task`);
        if (!task) return "请沿同一草稿的确认回读原记录";
        renderTask(task);
        return accountingMessage(task);
      });
      control(area, item.status === "prepared" ? "按原草稿核对进度" : "确认这笔真实流水", async (token) => {
        const result = await post(`/v1/drafts/${item.id}/confirm`, { version: item.version, confirmDigest: item.confirmDigest }, token);
        if (result.type === "accounting_confirmation") renderTask(result);
        const receiptId = result.type === "accounting_confirmation" && result.state !== "posted" ? undefined : result.receiptId;
        await refresh();
        await renderDrafts();
        const egg = receiptId && dashboard.eggs?.find((candidate) => candidate.receiptId === receiptId && candidate.netMinor > candidate.correctedMinor);
        if (egg) {
          const { scene, subject } = coopScene(get("draft-list"), "coop-egg-scene coop-arrival-result");
          const summary = dom("div", undefined, scene);
          dom("strong", `核实到账收益 ${yuan(egg.netMinor - egg.correctedMinor)}`, summary);
          const basket = dom("a", "查看收益蛋篮", summary);
          basket.href = "#goals";
          coopEffect(subject, "arrival");
        }
        return result.type === "accounting_confirmation" ? accountingMessage(result) : `已入账 · 回执 ${result.receiptId}`;
      });
    }
  });
}

function periodRange(mode) {
  const current = today();
  const [year, month] = current.split("-").map(Number);
  const dateString = (date) => date.toISOString().slice(0, 10);
  if (mode === "previous-month") {
    return { from: dateString(new Date(Date.UTC(year, month - 2, 1))), to: dateString(new Date(Date.UTC(year, month - 1, 0))) };
  }
  if (mode === "days-90") {
    return { from: dateString(new Date(Date.parse(current) - 89 * 86_400_000)), to: current };
  }
  return { from: current.slice(0, 7) + "-01", to: current };
}

const reportingPeriods = [["month", "本月"], ["previous-month", "上月"], ["days-90", "近90天"]];

function readChoices(host, label, options, initial, run) {
  const group = dom("div", undefined, host, "report-filters");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  for (const [value, title] of options) {
    const button = control(group, title, async () => {
      const peers = [...group.querySelectorAll("button")];
      peers.forEach((item) => { item.disabled = true; });
      try {
        await run(value);
        peers.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      } finally {
        peers.forEach((item) => { item.disabled = false; });
      }
    });
    button.setAttribute("aria-pressed", String(value === initial));
  }
}

async function renderLedgerPanel() {
  const host = get("ledger-periods");
  host.replaceChildren();
  readChoices(host, "流水日期", [["all", "全部"], ...reportingPeriods], "all", (period) =>
    renderLedger(period === "all" ? {} : periodRange(period)));
  await renderLedger();
}

async function renderCalendarPanel() {
  const host = get("forecast-periods");
  host.replaceChildren();
  const run = (days) => runForecast({ startDate: today(), days });
  readChoices(host, "现金日历期间", [14, 30, 90].map((days) => [days, days + " 天"]), 14, run);
  await run(14);
}

async function renderReturnsPanel() {
  const host = get("return-filters");
  const output = get("investment-output");
  host.replaceChildren();
  output.replaceChildren();
  const accounts = dashboard.accounts.filter(({ kind }) => kind === "investment");
  if (!accounts.length) {
    output.append(dom("p", "还没有可查看的投资账户。可以在对话里添加投资账户或记录估值。"));
    return;
  }
  let accountId = accounts[0].id;
  let period = "month";
  let request = 0;
  async function read() {
    const current = ++request;
    const { from, to } = periodRange(period);
    const opening = new Date(Date.parse(from) - 86_400_000).toISOString().slice(0, 10);
    output.replaceChildren(dom("p", "正在读取收益…"));
    try {
      const result = await getInvestmentReturn({ accountId, from: opening, to });
      if (current !== request || mountedPanel?.id !== "returns") return;
      renderInvestmentReturn(result);
    } catch (error) {
      if (current !== request || mountedPanel?.id !== "returns") return;
      if (error.status === 401) { clearPrivateView(); return; }
      output.replaceChildren(dom("p", error.message || "暂时无法读取收益。", null, "problem"));
      control(output, "重新加载收益", read);
    }
  }
  readChoices(host, "收益账户", accounts.map(({ id, name }) => [id, name]), accountId, (value) => { accountId = value; return read(); });
  readChoices(host, "收益期间", reportingPeriods, period, (value) => { period = value; return read(); });
  await read();
}

async function renderLedger(filters = {}) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  const payload = await api("/v1/transactions" + (query ? "?" + query : ""));
  list("ledger-list", payload.transactions, "当前日期范围没有已确认流水。", (item, area) => {
    dom("strong", `${item.description} · ${yuan(item.amountMinor)}`, area);
    dom("p", `${item.date} · 回执 ${item.id}`, area);
    if (item.reference) dom("p", item.reference, area);
    if (item.remoteReceipt) dom("p", `Sure 回执 ${item.remoteReceipt.id}`, area);
    control(area, "查看来源", async () => {
      const detail = await api("/v1/transactions/" + item.id);
      dom("p", detail.sourceKey ? `来源编号 ${detail.sourceKey}` : "来源为本人确认的手工记录", area);
      return "已读取当前授权下的来源";
    });
  });
  if (payload.nextCursor) control(get("ledger-list"), "下一页", () => renderLedger({ ...filters, cursor: payload.nextCursor }));
  await renderCalibrations(get("calibration").elements.accountId.value);
}

async function renderCalibrations(accountId) {
  const target = get("calibrations");
  target.replaceChildren();
  if (!accountId) return;
  const value = await api(`/v1/accounts/${accountId}/balance-calibrations`);
  if (get("calibration").elements.accountId.value !== accountId) return;
  list("calibrations", value.calibrations, "这个账户暂时没有校准记录。", (item, area) => {
    dom("p", `${item.asOf} · ${yuan(item.balanceMinor)} · 记录 ${item.id}`, area);
  });
}

get("calibration").elements.accountId.addEventListener("change", ({ target }) => {
  renderCalibrations(target.value).catch((error) => notice(error.message, true));
});

bind("calibration", async (fields, form, token) => {
  const account = dashboard.accounts.find(({ id, isOwner }) => id === fields.accountId && isOwner);
  if (!account) throw new Error("请刷新账户资料");
  const negative = fields.amount.startsWith("-");
  if (negative && account.kind === "credit") throw new Error("信用卡请填写正数欠款金额");
  const balanceMinor = fields.unknown === "on" ? null :
    (negative ? -1 : 1) * cents(negative ? fields.amount.slice(1) : fields.amount, { allowZero: true });
  const result = await post(`/v1/accounts/${account.id}/balance-calibrations`, {
    asOf: fields.asOf, balanceMinor, version: account.version,
    ...(fields.at ? { effectiveAt: `${fields.asOf}T${fields.at.length === 5 ? fields.at + ":00" : fields.at}+08:00` } : {}),
    coveredReceiptIds: fields.included.split(/[,，]/u).map((item) => item.trim()).filter(Boolean),
  }, token);
  await refresh(); await renderCalibrations(account.id);
  return result.account.balanceStatus === "needs-reconciliation" ? "已记录，请核对仍未确定的同日流水" : "余额依据已更新";
});

async function runForecast(fields) {
  const { baseline, scenario, coverage } = await post("/v1/scenarios", fields);
  const provisional = coverage.source === "self-reported scenario";
  get("forecast-basis").textContent = provisional ? "按你自填的条件试算，未保存到账本。" :
    (coverage.complete ? "按当前账本和计划计算。" : "当前资料有缺项。日期可查，余额或金额可能待核。");
  const existing = (scenario || baseline).days;
  list("forecast-result", existing, "无可用的现金数据。", (row, area) => {
    dom("strong", `${row.date} · 日结 ${yuan(row.closingMinor)}`, area);
    const original = baseline.days.find((item) => item.date === row.date);
    if (original && original.closingMinor !== row.closingMinor) dom("p", "原计划日结 " + yuan(original.closingMinor), area);
    if (row.orderUnknown) dom("p", "到账、付款顺序未定。最紧时 " + yuan(row.minimumMinor) + "，较好时 " + yuan(row.bestOrderMinimumMinor), area);
    if (row.shortfallMinor > 0) dom("p", "预计现金缺口 " + yuan(row.shortfallMinor), area, "problem");
    if (row.events.length) {
      const details = dom("details", undefined, area);
      dom("summary", "查看这天的收支和来源", details);
      for (const item of row.events) {
        const source = { fact: "已核实", plan: "待发生计划", estimate: "估计", scenario: "本次假设", "balance-change": "仅余额授权" }[item.source];
        dom("p", `${source ?? "计划"} · ${item.description} · ${yuan(item.signedMinor)}`, details);
      }
    }
  });
  if (scenario?.minimumOn) get("forecast-result").prepend(dom("p", `最紧日期 ${scenario.minimumOn} · ${yuan(scenario.minimumMinor)}`));
}

async function renderPlans() {
  const [{ plans }, { products }] = await Promise.all([api("/v1/plans"), api("/v1/public-product-evidence/options")]);
  publicProducts = products;
  options("#public-lookup select[name=productId]", products.map(({ id, product, model }) => ({ id, label: product + " · " + model })), "选择核对型号");
  renderPublicQueryOptions();
  const progress = await api("/v1/progress");
  for (const id of ["title-select", "team-join"]) {
    const select = get(id).elements.title;
    const current = select.value;
    select.replaceChildren(dom("option", "不佩戴称号"));
    select.options[0].value = "";
    for (const name of progress.eligibleTitles.filter(Boolean)) dom("option", name, select).value = name;
    select.value = id === "title-select" ? progress.title ?? "" : current;
  }
  get("progress").textContent = `已有 ${progress.balancePoints} 分。今天 ${progress.todayPoints} 分；完成复盘 ${progress.reviewDayCount} 天。`;
  clearDateOperations("plan-date-");
  list("plan-list", plans, "暂无现实待办。", (item, area) => {
    dom("strong", `${item.description} · 预计 ${yuan(item.amountMinor)}`, area);
    dom("p", `${item.date} · 已核实 ${yuan(item.paidMinor)} · 待核对 ${yuan(item.remainingMinor)}`, area);
    if (item.review) dom("p", `已复盘（${item.review.basis === "receipt" ? "有回执" : "本人自报"}）`, area);
    if (item.shared || item.status !== "scheduled") return;
    control(area, "结算或补记付款", () => {
      get("draft").elements.planId.value = item.id;
      get("draft").elements.description.value = item.description;
      get("draft").elements.accountId.value = item.accountId;
      showOperation("draft", area);
    });
    control(area, "这次没买", async (token) => {
      await post(`/v1/plans/${item.id}/reviews`, { version: item.version, outcome: "not-purchased" }, token);
      await refresh(); await renderPlans(); return "已保存本人复盘";
    });
    control(area, "这次花得值", async (token) => {
      await post(`/v1/plans/${item.id}/reviews`, { version: item.version, outcome: "worthwhile" }, token);
      await refresh(); await renderPlans(); return "已保存复盘";
    });
    dateOperation(area, `plan-date-${item.id}`, "plans", "改到另一天", "新的计划日期", async ({ date }, form, token) => {
      await patch(`/v1/plans/${item.id}`, { version: item.version, action: "reschedule", changes: { date } }, token);
      await refresh(); await renderPlans(); return "已更新日期";
    }, today());
  });
}

const coopStages = {
  empty: "食盆空着，可以从一笔已核实的留存开始。",
  fed: "小鸡有了已核实的留存。",
  wish: "已攒到一半，愿望卡挂在窝边。",
  ready: "已攒够愿望金额，出发牌亮了。",
};

function renderGoals(feedback) {
  list("goal-list", dashboard.goals, "你还没有愿望。", (item, area) => {
    const current = item.currentMinor;
    const target = item.targetMinor;
    const hasWithdrawn = item.withdrawnMinor > 0;
    const stage = current <= 0 ? "empty" : !target || current / target < 0.5 ? "fed" : current < target ? "wish" : "ready";
    const { scene, subject } = coopScene(area, "coop-goal-scene");
    scene.dataset.coopGoal = stage;
    if (hasWithdrawn) scene.dataset.coopWithdrawn = "1";
    const description = dom("div", undefined, scene);
    dom("strong", item.name, description, "coop-name");
    dom("p", `当前已核实留存 ${yuan(current)}${target ? " / " + yuan(target) : ""}`, description, "money");
    if (target) {
      const progress = dom("progress", undefined, description, "coop-progress");
      progress.max = target;
      progress.value = Math.min(target, current);
      progress.setAttribute("aria-label", `${item.name}的愿望进度`);
    }
    dom("p", stage === "empty" && hasWithdrawn ? "曾取回留存，可以从下一笔重新开始。" : coopStages[stage], description, "coop-caption");
    dom("p", `已核实原始本金 ${yuan(item.originalPrincipalMinor)} · 已孵化 ${yuan(item.reinvestedMinor)}`, area);
    if (hasWithdrawn) dom("p", "累计已取回 " + yuan(item.withdrawnMinor), area);
    if (feedback?.goalId === item.id) coopEffect(subject, feedback.effect);
    if (current > 0) coopReplay(area, subject, "grow", "回看小鸡成长");
    if (hasWithdrawn) coopReplay(area, subject, "withdraw", "回看取回");
    control(area, "查看来源分配", async () => {
      const data = await api("/v1/goals/" + item.id);
      const all = data.allocations ?? data.goal?.allocations ?? [];
      const parts = dom("div", undefined, area);
      for (const allocation of all) dom("p", `分配 ${allocation.id} · ${yuan(allocation.remainingMinor)}`, parts);
      for (const hatch of data.hatches ?? []) dom("p", `孵化 ${hatch.id} · ${yuan(hatch.remainingMinor)}`, parts);
      return parts.childElementCount ? "已显示可共享的真实份额" : "尚无可见份额";
    });
  });
  list("egg-list", dashboard.eggs ?? [], "这个账期还没有已核实的收益。", (item, area) => {
    const { scene, subject } = coopScene(area, "coop-egg-scene");
    const description = dom("div", undefined, scene);
    dom("strong", `${item.date} · 到账 ${yuan(item.netMinor)}`, description, "coop-name");
    dom("p", `待分配 ${yuan(item.availableMinor)} · 已孵化 ${yuan(item.reinvestedMinor)}`, description, "money");
    if (item.correctedMinor > 0) dom("p", "已更正 " + yuan(item.correctedMinor), description);
    if (item.pendingReclassificationMinor > 0) dom("p", "待重新核对 " + yuan(item.pendingReclassificationMinor), description);
    if (item.receiptId) dom("p", "到账回执 " + item.receiptId, area);
    if (feedback?.eggId === item.id) coopEffect(subject, feedback.effect);
    if (item.netMinor > item.correctedMinor) {
      coopReplay(area, subject, "arrival", "回看收益到账");
      if (!item.collected) control(area, "收蛋并标为已看", async (token) => {
        await post(`/v1/eggs/${item.id}/collect`, {}, token);
        await refresh();
        renderGoals({ eggId: item.id, effect: "arrival" });
        return "收益已标为看过";
      });
      else dom("p", "已看过这笔到账", area);
    }
    const hatches = item.hatches ?? [];
    if (hatches.length) {
      const details = dom("details", undefined, area);
      dom("summary", "查看实际孵化和投入回执", details);
      for (const hatch of hatches) {
        const line = dom("div", undefined, details, "entry");
        const { scene: hatchScene, subject: chick } = coopScene(line, "coop-hatch-scene");
        const hatchDescription = dom("div", undefined, hatchScene);
        dom("strong", hatch.automatic ? "自动结转孵化" : "实际再投入孵化", hatchDescription, "coop-name");
        dom("p", `${hatch.date} · ${yuan(hatch.amountMinor)} · 仍留存 ${yuan(hatch.remainingMinor)}`, hatchDescription);
        control(line, "核对投入回执", async () => {
          const receipt = await api("/v1/transactions/" + encodeURIComponent(hatch.reinvestmentReceiptId));
          const readback = line.querySelector(".coop-receipt") ?? dom("p", undefined, line, "coop-receipt");
          readback.textContent = `投入回执 ${receipt.id} · ${receipt.date}`;
          return "已读取当前权限下的投入回执";
        });
        if (hatch.remainingMinor > 0) coopReplay(line, chick, "hatch", "回看孵化");
      }
    }
  });
}

async function renderReports() {
  const [{ items }, { mandates }, preferences] = await Promise.all([
    api("/v1/inbox"), api("/v1/mandates"), api("/v1/reminder-preferences"),
  ]);
  const form = get("reminder-prefs");
  form.elements.version.value = preferences.version;
  form.elements.inApp.checked = preferences.channels.includes("in_app");
  const wechat = preferences.availableChannels.includes("wechat_subscription");
  get("reminder-wechat").hidden = !wechat;
  form.elements.wechat.disabled = !wechat;
  form.elements.wechat.checked = wechat && preferences.channels.includes("wechat_subscription");
  form.elements.frequency.value = preferences.frequency;
  form.elements.quietStart.value = preferences.quiet_hours?.start ?? "";
  form.elements.quietEnd.value = preferences.quiet_hours?.end ?? "";
  list("inbox-list", items, "暂时没有到期提示。", (item, area) => {
    dom("strong", `${item.day} · ${item.label}`, area);
    control(area, "查看", async () => {
      const result = await api("/v1/notifications/" + item.id);
      if (result.state === "unread") await post("/v1/notifications/" + item.id + "/actions", { action: "read" });
      if (result.external) {
        const deliveryNames = { queued: "待派发", sending: "渠道核对中", accepted: "渠道已受理", failed: "未受理", unknown: "结果待核对" };
        const latest = area.querySelector(".external-delivery") ?? dom("p", undefined, area, "external-delivery");
        latest.textContent = "站外渠道 · " + (deliveryNames[result.external.state] ?? "待核对");
      }
      if (result.report) renderReport(result.report);
      else if (result.targetId && !result.external) openPanel("plans");
    });
    if (item.state !== "resolved") control(area, "已办", async () => {
      await post("/v1/notifications/" + item.id + "/actions", { action: "resolved" }); await renderReports();
    });
    control(area, "收起这条", async () => {
      await post("/v1/notifications/" + item.id + "/actions", { action: "dismissed" }); await renderReports();
    });
  });
  list("mandate-list", mandates, "暂无持续委托。", (item, area) => {
    dom("strong", `${item.schedule} · 到 ${item.expiresOn} · ${item.status}`, area);
    if (item.status === "revoked") return;
    control(area, item.status === "paused" ? "恢复" : "暂停", async () => {
      await patch("/v1/mandates/" + item.id, { version: item.version, status: item.status === "paused" ? "active" : "paused" });
      await renderReports();
    });
    control(area, "撤回委托", async () => {
      await api("/v1/mandates/" + item.id, { method: "DELETE", body: { version: item.version } });
      await renderReports();
    });
  });
}

function renderReport(value) {
  const output = get("report-result");
  output.replaceChildren(dom("p", `${value.first} 至 ${value.last} · ${value.coverage}`),
    dom("p", `已核入 ${yuan(value.incoming)} · 已核出 ${yuan(value.outgoing)} · ${value.records} 笔`));
}

async function renderOriginals() {
  const { enabled, items } = await api("/v1/artifacts");
  get("private-originals").hidden = !enabled;
  get("clear-originals").disabled = !enabled;
  get("clear-originals").hidden = !enabled;
  if (!enabled) return;
  list("originals-list", items, "目前没有暂存原件。", (item, area) => {
    const names = { statement: "账单", image: "截图", audio: "录音" };
    dom("strong", names[item.kind] + " · " + item.id, area);
    dom("p", "保留至 " + item.expiresAt.slice(0, 10), area);
    control(area, "下载本人原件", async () => {
      const { token } = await post("/v1/artifacts/" + item.id + "/download-token", {});
      const response = await fetch("/v1/artifacts/" + item.id + "/download", {
        cache: "no-store", headers: { "X-Artifact-Token": token },
      });
      if (!response.ok) throw new Error("当前原件无法下载，请刷新并核对权限");
      const url = URL.createObjectURL(await response.blob());
      const link = dom("a");
      link.href = url; link.download = /filename="([^"]+)"/u.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "receipt";
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      return "已下载经当前授权的本人原件";
    });
    control(area, "删除这份原件", async () => {
      if (!window.confirm("确定清除本服务暂存的这份原件？")) return "已取消";
      await api("/v1/artifacts/" + item.id, { method: "DELETE" });
      await renderOriginals();
      return "已删除暂存内容，原来确认的账务继续可查";
    });
  });
}

async function renderSettings() {
  const [preferences, memory, sure, grants, members] = await Promise.all([
    api("/v1/assistant/preferences"), api("/v1/memories"), api("/v1/connections/sure"), api("/v1/account-grants"), api("/v1/members"),
  ]);
  options("select[data-members]", members.members.filter(({ id }) => id !== currentUser?.id)
    .map(({ id, name }) => ({ id, label: name })), "选择一个家庭成员");
  get("prefs").elements.roleVoices.checked = preferences.roleVoices;
  get("prefs").elements.mediaConsent.checked = preferences.mediaConsent;
  list("memory-list", memory.items, "没有已保存的偏好。", (item, area) => {
    dom("strong", `${item.name} · ${item.value}`, area);
    control(area, "修改此项", () => {
      const form = get("memory");
      form.elements.id.value = item.id;
      form.elements.version.value = item.version ?? 1;
      form.elements.name.value = item.name;
      form.elements.value.value = item.value;
      form.querySelector("button").textContent = "保存这项修改";
      showOperation("memory", area);
    });
    control(area, "清除此项", async () => { await api("/v1/memories/" + item.id, { method: "DELETE" }); await renderSettings(); });
  });
  grantsByMember = grants.grants;
  list("grant-list", grants.grants, "没有主动共享的账户。", (item, area) => {
    const user = members.members.find(({ id }) => id === item.userId);
    dom("p", `${user?.name ?? item.userId} · ${item.permissions.join("、")} · ${item.active ? "有效" : "已失效"}`, area);
  });
  list("members-list", members.members, "目前只有你在使用账本。", (item, area) => {
    dom("p", item.name, area);
    if (dashboard.member.role === "owner" && item.id !== currentUser.id && !item.removedAt) {
      control(area, "移除此成员的家庭授权", async () => {
        if (!window.confirm("确认移除这名成员对家庭共享的访问？")) return "已取消";
        await api("/v1/members/" + item.id, { method: "DELETE" });
        await renderSettings(); return "已移除家庭授权";
      });
    }
  });
  const pilot = await api("/v1/pilot/consent").catch((error) => {
    if (error.status === 404) return null;
    throw error;
  });
  get("pilot-settings").hidden = !pilot;
  if (pilot) get("pilot-consent").elements.enabled.checked = pilot.metricsConsent;
  get("sure-status").textContent = sure.connected ? "本人 Sure 已连接" : sure.available ? "待连接" : "本机尚未设置 Sure 来源";
  get("sure").hidden = !sure.available;
  if (sure.connected) await renderSureAccounts();
  await renderOriginals();
}

async function renderSureAccounts() {
  const accounts = await api("/v1/connections/sure/accounts");
  list("sure-accounts", accounts, "Sure 暂无人民币账户。", (item, area) => {
    dom("p", `${item.name} · ${yuan(item.cashMinor)}`, area);
    control(area, "关联这个账户", async (token) => {
      await post("/v1/connections/sure/accounts", { sureAccountId: item.id }, token);
      await refresh(); return "账户已加入";
    });
  });
}

function trackGuideExposure(target, card, column) {
  if (!card.display_id || !card.display_token || !window.IntersectionObserver) return;
  let ratio = 0;
  let timer;
  function finish() {
    clearTimeout(timer); timer = undefined;
    observer.disconnect();
    document.removeEventListener("visibilitychange", update);
    if (stopExposure === finish) stopExposure = undefined;
  }
  function update() {
    if (ratio < 0.5 || document.visibilityState !== "visible" || location.hash !== "#membership" || !target.isConnected) {
      clearTimeout(timer); timer = undefined;
    } else if (!timer) {
      const start = performance.now();
      timer = setTimeout(() => {
        if (document.visibilityState !== "visible" || location.hash !== "#membership" || !target.isConnected) return finish();
        finish();
        post("/v1/life-guide/exposures", { display_id: card.display_id, display_token: card.display_token,
          card_id: card.id, version: card.version, column, visible_basis_points: Math.floor(ratio * 10_000),
          visible_ms: Math.floor(performance.now() - start) }).catch((error) => {
          if (error.status >= 500) console.warn("生活指南展示回执暂不可用");
        });
      }, 1_100);
    }
  }
  const observer = new IntersectionObserver(([entry]) => { ratio = entry.intersectionRatio; update(); }, { threshold: 0.5 });
  stopExposure = finish;
  observer.observe(target);
  document.addEventListener("visibilitychange", update);
}

async function renderCommerce() {
  stopExposure?.();
  try {
    const data = await api("/v1/offers");
    const items = data.offers ?? data.items ?? [];
    list("offers", items, "可继续使用免费功能。", (item, area) => {
      dom("strong", item.name ?? item.title ?? item.sku, area);
      dom("p", yuan(item.amount_minor ?? item.amountMinor ?? item.priceMinor), area);
      control(area, "查看此方案", async () => {
        const result = await post("/v1/orders", { offer_id: item.sku ?? item.id, offer_version: item.version });
        showOrder(result);
        return "请按该订单的当前状态处理";
      });
    });
    const guide = await api("/v1/life-guide");
    list("guide", guide.cards ?? guide.items ?? [], "当前没有生活指南条目。", (item, area) => {
      dom("strong", item.title, area);
      if (item.advertiser) dom("p", "广告 · " + item.advertiser, area);
      if (item.description) dom("p", item.description, area);
      if (item.destination) {
        const link = dom("a", "打开广告主页面", area);
        link.href = item.destination; link.rel = "noreferrer";
      }
      control(area, "隐藏这一条", async () => {
        await post(`/v1/life-guide/cards/${item.id}/feedback`, { action: "hide" }); await renderCommerce();
      });
      control(area, "投诉此广告", async () => {
        await post(`/v1/life-guide/cards/${item.id}/feedback`, { action: "complaint", reason: "other" }); await renderCommerce();
        return "已记录投诉并隐藏本条";
      });
      trackGuideExposure(area, item, guide.column);
    });
    const current = await api("/v1/entitlements");
    dom("p", current.tier === "member" ? "当前家庭具有会员权益。" : "当前家庭使用基础功能。", get("offers"));
    for (const source of current.sources) dom("p", `权益来源 ${source.offer_id} · ${source.status} · 到 ${source.end_at.slice(0,10)}`, get("offers"));
    await renderMarket();
    await renderPartners();
  } catch (error) {
    if (error.status !== 404) throw error;
    get("offers").textContent = "当前可使用免费功能。";
    get("guide").textContent = "生活指南尚未启用。";
  }
}

function showOrder(order) {
  const area = get("commercial");
  area.replaceChildren(dom("p", `订单 ${order.id} · ${order.status} · ${yuan(order.amount_minor)}`));
  get("order-lookup").elements.id.value = order.id;
  get("order-refund").elements.id.value = order.id;
  if (order.checkout_url) {
    const link = dom("a", "在已批准的渠道核对并付款", area, "button");
    link.href = order.checkout_url;
    link.rel = "noreferrer";
  }
}

async function renderPartners() {
  const value = await api("/v1/partnerships");
  list("partners", value.sections, "暂无通过准入的合作专区。", (item, area) => {
    dom("strong", item.entity, area);
    dom("p", item.disclosure, area);
    dom("p", "服务承接渠道 " + item.destination_host, area);
    dom("p", "投诉与协助 " + item.complaint, area);
    control(area, "核对并看机构入口", async (token) => {
      const entered = await post(`/v1/partnerships/${item.id}/enter`, { confirmed: true }, token);
      const link = dom("a", "前往机构自营渠道", area);
      link.href = entered.destination; link.rel = "noreferrer";
      return "请在机构页面查看正式服务信息";
    });
  });
}

async function renderMarket() {
  const [subscriptions, facts] = await Promise.all([api("/v1/market/subscriptions"), api("/v1/market/alerts")]);
  list("market-items", subscriptions.subscriptions ?? subscriptions.filter?.(({ active }) => active) ?? [], "暂无事实订阅。", (item, area) => {
    dom("p", `${item.symbol} · ${item.source_id} · ${item.kind === "price" ? "价格" : "公开公告"}`, area);
    control(area, "取消订阅", async (token) => {
      await api("/v1/market/subscriptions/" + item.id, { method: "DELETE", key: token });
      await renderMarket();
    });
  });
  for (const item of facts.alerts ?? []) {
    const area = get("market-items");
    dom("p", `${item.symbol} · ${item.observed_at} · ${item.title ?? item.source_id}`, area);
    if (item.url) {
      const anchor = dom("a", "查阅来源", area);
      anchor.href = item.url; anchor.rel = "noreferrer";
    }
  }
}

async function renderGoalShares() {
  const [{ members }, shares] = await Promise.all([api("/v1/members"), api("/v1/goal-shares")]);
  options("select[data-members]", members.filter(({ id }) => id !== currentUser?.id).map(({ id, name }) => ({ id, label: name })), "选择家庭成员");
  list("goal-shares", shares.invitations ?? shares.shares ?? [], "暂无共同目标。", (item, area) => {
    dom("p", `${item.label} · ${item.status} · ${yuan(item.currentMinor)}`, area);
    if (item.status === "offered" && item.direction === "incoming") control(area, "确认接受份额共享", async (token) => {
      await post(`/v1/goal-shares/${item.id}/accept`, { version: item.version }, token); await renderGoalShares();
    });
    if (item.status !== "revoked") control(area, "撤回这一项共享", async (token) => {
      await post(`/v1/goal-shares/${item.id}/revoke`, { version: item.version }, token); await renderGoalShares();
    });
  });
}

bind("title-select", async ({ title }) => {
  await api("/v1/progress/title", { method: "PUT", body: { title: title || null } });
  await renderPlans();
  return "称号已更新";
});

async function renderTeam(id, ownerControls = false) {
  const area = get("team-result");
  const team = await api("/v1/teams/" + encodeURIComponent(id) + "/weekly");
  area.replaceChildren(dom("h3", team.name), dom("p", `${team.weekStart} 至 ${team.weekEnd} · ${team.teamId}`));
  if (!team.rows.length) dom("p", "尚无自愿公开的复盘。", area);
  for (const row of team.rows) dom("p", `第 ${row.rank} 位 · ${row.nickname} · ${row.effectiveDays} 天${row.title ? " · " + row.title : ""}`, area);
  if (ownerControls || team.canInvite) control(area, "生成邀请口令", async (token) => {
    const invite = await post("/v1/teams/" + id + "/invites", {}, token);
    dom("p", `邀请 ${id} · ${invite.code} · ${invite.expiresAt.slice(0, 10)}前有效`, area);
    return "已生成新邀请";
  });
  if (team.joined) control(area, "退出公示", async () => {
    await api("/v1/teams/" + id + "/participation", { method: "DELETE" });
    area.replaceChildren(dom("p", "已经撤回你的榜单展示。"));
  });
}
bind("team-create", async ({ name }, form, token) => {
  const result = await post("/v1/teams", { name }, token);
  get("team-join").elements.id.value = result.id;
  get("team-view").elements.id.value = result.id;
  await renderTeam(result.id, true);
  return "小队已建立。公开复盘需要另外加入。";
});
bind("team-join", async ({ id, code, nickname, title }) => {
  if (!id) throw new Error("请填入发给你的小队编号");
  const team = await api("/v1/teams/" + encodeURIComponent(id) + "/participation", { method: "PUT", body: {
    code: code || undefined, nickname, title: title || null,
  } });
  get("team-view").elements.id.value = team.teamId;
  await renderTeam(team.teamId);
  return "已按你的选择参加小队";
});
bind("team-view", async ({ id }) => { await renderTeam(id); });
bind("goal-share", async (fields, form, token) => {
  const ids = (value) => value.split(/[，,]/u).map((item) => item.trim()).filter(Boolean);
  await post(`/v1/goals/${fields.goalId}/shares`, { userId: fields.userId, label: fields.label,
    allocationIds: ids(fields.allocationIds), hatchIds: ids(fields.hatchIds) }, token);
  await renderGoalShares(); return "已发出份额共享，需受邀人确认";
});
bind("education-package", async (fields, form, token) => {
  const result = await post("/v1/education/packages", { ...fields, totalLessons: Number(fields.totalLessons) }, token);
  get("education-attendance").elements.packageId.value = result.id;
  get("education-attendance").elements.version.value = result.version;
  return "已关联原付款回执。出勤不会新增流水。";
});
bind("education-attendance", async (fields, form, token) => {
  const result = await post(`/v1/education/packages/${fields.packageId}/attendance`, { ...fields, version: Number(fields.version) }, token);
  form.elements.version.value = result.package.version;
  return "课次已更新";
});
bind("semester", async (fields) => {
  const result = await api("/v1/semesters/report?" + new URLSearchParams(fields));
  const target = get("semester-result");
  target.replaceChildren(dom("p", `已上 ${result.attended} 次；本期实付 ${yuan(result.paidMinor)}，已到账退款 ${yuan(result.refundedMinor)}。`));
  for (const item of result.packages) dom("p", `${item.label} · 已上 ${item.attended} 次 · 实付 ${yuan(item.paidMinor)}`, target);
});
bind("valuation", async (fields, form, token) => {
  await post("/v1/portfolio/valuations", { ...fields, valueMinor: cents(fields.amount, { allowZero:true }), complete: fields.complete === "on" }, token);
  return "估值已保存，和现金流水分开显示";
});
const getInvestmentReturn = (fields) => api("/v1/portfolio/returns?" + new URLSearchParams(fields));

function renderInvestmentReturn(result) {
  const formatter = new Intl.NumberFormat("zh-CN", { style: "currency", currency: result.currency });
  const amount = (minor) => minor == null ? "待补数据" : formatter.format(minor / 100);
  get("investment-output").replaceChildren(
    dom("p", result.from + " 至 " + result.to),
    dom("p", `期初 ${amount(result.openingMinor)} · 期末 ${amount(result.closingMinor)}`),
    dom("p", `范围外净入金 ${amount(result.externalNetMinor)} · 当期净收益 ${amount(result.netReturnMinor)}`),
    dom("p", `已到账收益 ${amount(result.collectedNetYieldMinor)} · 已核费用 ${amount(result.feesMinor)}`));
}

bind("investment-return", async (fields) => {
  renderInvestmentReturn(await getInvestmentReturn(fields));
});
bind("portfolio-performance", async ({ currency, from, to }, form) => {
  const query = new URLSearchParams({ currency, from, to });
  for (const option of form.elements.accountIds.selectedOptions) if (option.value) query.append("accountId", option.value);
  if (!query.has("accountId")) throw new Error("请选中至少一个投资账户");
  const value = await api("/v1/portfolio/performance?" + query);
  const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency });
  const unit = (minor) => minor == null ? "待补数据" : money.format(minor / 100);
  const available = (percent) => typeof percent === "number" ? (percent * 100).toFixed(2) + "%" : "条件不足";
  const output = get("portfolio-output");
  output.replaceChildren(dom("p", `净收益 ${unit(value.netReturnMinor)} · 期初 ${unit(value.openingMinor)} · 期末 ${unit(value.closingMinor)}`));
  dom("p", `时间加权 ${available(value.timeWeighted?.ratio)} · 资金加权 ${available(value.moneyWeighted?.ratio)}`, output);
});
bind("order-lookup", async ({ id }) => showOrder(await api("/v1/orders/" + encodeURIComponent(id))));
bind("order-refund", async (fields, form, token) => {
  if (fields.kind === "unused_period" && !fields.endsOn) throw new Error("请填入已核对的权益截止日");
  const result = await post(`/v1/orders/${encodeURIComponent(fields.id)}/refunds`, {
    amount_minor: cents(fields.amount), kind: fields.kind, reason: fields.reason,
    cutoff_at: fields.endsOn ? fields.endsOn + "T23:59:59+08:00" : undefined,
  }, token);
  const area = get("commercial");
  area.replaceChildren(dom("p", `退款 ${result.id} · ${result.status}`));
  control(area, "回读退款状态", async () => {
    const value = await api(`/v1/orders/${fields.id}/refunds/${result.id}`);
    return `退款 ${value.id} · ${value.status}`;
  });
});
bind("market", async (fields, form, token) => {
  await post("/v1/market/subscriptions", { source_id: fields.source, symbol: fields.symbol,
    kind: fields.kind, currency: "CNY", drop_basis_points: fields.kind === "price" ? cents(fields.drop) : undefined }, token);
  await renderMarket(); return "已保存这项事实订阅";
});

bind("login", async (fields, form) => {
  await post("/v1/auth/login", fields);
  form.reset();
  await load();
  return "欢迎回来";
});
bind("register", async (fields, form) => {
  await post("/v1/auth/register", { ...fields, adult: fields.adult === "on" });
  form.reset();
  await load();
  return "个人空间已建立";
});
function clearPrivateView() {
  ++workbenchEpoch;
  bridge = null;
  sessionStorage.removeItem("chicken-egg.bridge.v1");
  showGate();
  location.replace("/finance");
}

async function signOut(requestId) {
  await post("/v1/auth/logout", {}, requestId);
  clearPrivateView();
}
bind("household", async (fields) => { await post("/v1/households", fields); await load(); return "账本已建立"; });
bind("accept", async ({ code }, form, token) => {
  const preview = await post("/v1/invitations/inspect", { token: code }, token);
  if (form.dataset.inspected !== preview.id) {
    form.dataset.inspected = preview.id;
    form.querySelector("button").textContent = "确认加入 " + preview.householdName;
    return `${preview.inviterName} 邀请你加入 ${preview.householdName}。当前没有随邀请共享的账户。`;
  }
  await post("/v1/invitations/accept", { token: code }, token);
  await load();
  return "已加入家庭";
});
bind("start-account", async (fields, form, token) => {
  const openingMinor = cents(fields.opening, { allowZero: true });
  if (Boolean(fields.income) !== Boolean(fields.incomeDate)) throw new Error("预计收入需要同时填日期和金额");
  if ([fields.dueTitle, fields.due, fields.dueDate].some(Boolean) && ![fields.dueTitle, fields.due, fields.dueDate].every(Boolean)) {
    throw new Error("必付事项需要同时填写名称、金额和日期");
  }
  const future = [];
  if (fields.income) future.push({ description: "下笔预计收入", amountMinor: cents(fields.income, { allowZero: true }), date: fields.incomeDate, kind: "income" });
  if (fields.due) future.push({ description: fields.dueTitle, amountMinor: cents(fields.due), date: fields.dueDate, kind: "expense", mandatory: true });
  const account = await post("/v1/accounts", { name: fields.name, openingMinor, asOf: fields.asOf || today(), kind: fields.accountKind || "cash" }, token);
  for (let index = 0; index < future.length; index += 1) {
    await post("/v1/plans", { ...future[index], accountId: account.id }, token + ":" + index);
  }
  form.reset(); form.elements.asOf.value = today(); await refresh(); openPanel("calendar");
  return "起始资料已保存";
});
function accountingMessage(task) {
  switch (task.state) {
    case "posted":
      return `已核实原账 · 回执 ${task.receiptId}。原账余额仍待校准。`;
    case "blocked_authorization":
      return "授权已变化，请回到原任务核对。";
    case "needs_review":
      return task.outcomeUnknown ? "原账结果待人工核对，请保留这项任务。" : "这项确认需要人工核对。";
    case "reconciling":
      return "后台正在按原编号核对，请从这项任务回读。";
    default:
      return "已受理，等待后台核对。";
  }
}

function renderTask(task) {
  const resultArea = get("assistant-outcome");
  resultArea.replaceChildren();
  if (task.type === "accounting_confirmation") {
    dom("p", accountingMessage(task), resultArea);
    dom("p", "原任务 " + task.id, resultArea);
    get("task-read").elements.id.value = task.id;
    return;
  }
  for (const step of task.steps) {
    const body = step.result ?? {};
    const description = body.totalAvailableMinor != null ? "当前可用 " + yuan(body.totalAvailableMinor) :
      body.next ? body.detail : body.scenario?.minimumMinor != null ? "试算区间最低 " + yuan(body.scenario.minimumMinor) : (step.message ?? body.detail ?? "可查看");
    dom("p", step.role + " · " + description, resultArea);
  }
  dom("p", "原任务 " + task.id, resultArea);
  get("task-read").elements.id.value = task.id;
}
bind("task-read", async ({ id }) => {
  renderTask(await api("/v1/tasks/" + encodeURIComponent(id)));
  return "已读取当前权限下的原任务";
});
get("conversation")?.remove();
get("media")?.closest("details")?.remove();
function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",", 2)[1]);
    reader.onerror = () => reject(new Error("无法读取文件"));
    reader.onabort = () => reject(new Error("已取消读取文件"));
    reader.readAsDataURL(file);
  });
}
bind("draft", async (fields, form, token) => {
  const yieldReceipt = cashYieldKinds.has(fields.kind);
  const reference = fields.reference?.trim();
  if (yieldReceipt && (!fields.sourceKey.trim() || (!reference && !draftEditing?.fields.artifactId))) {
    throw new Error("请填写实际到账的来源业务编号和已核对的凭证说明。");
  }
  const draft = { accountId: fields.accountId, description: fields.description, date: fields.date,
    amountMinor: cents(fields.amount), kind: fields.kind, sourceKey: fields.sourceKey || null,
    planId: fields.planId || null, originalReceiptId: fields.originalReceiptId || null,
    targetAccountId: fields.targetAccountId || null, ...(yieldReceipt ? { reference: reference || null } : {}) };
  if (draftEditing) {
    await patch("/v1/drafts/" + draftEditing.id, { version: draftEditing.version, changes: draft }, token);
  } else await post("/v1/drafts", draft, token);
  draftEditing = null; form.reset(); form.elements.date.value = today();
  updateYieldEvidence();
  form.querySelector("button").textContent = "保存草稿";
  await renderDrafts();
  return "草稿已保存，余额待你确认后才变化";
});
const statementStates = { ready: "可核对", matched: "已匹配原账", duplicate: "重复", conflict: "资料冲突",
  invalid: "无法读取", "needs-edit": "待补资料" };

function renderStatement(initial) {
  const target = get("statement-results");
  const path = `/v1/intakes/${initial.id}`;
  const eligible = ({ state, draftId }) => state === "ready" && !draftId;
  const selected = new Set(initial.rows.filter(eligible).map(({ id }) => id));
  const errors = new Map();
  let item = initial;
  let batches = [];
  let feedback = "";
  let busy = false;
  let currentControls;

  function replacePreview(next) {
    const previous = new Set(item.rows.filter(eligible).map(({ id }) => id));
    for (const row of next.rows) {
      if (!eligible(row)) {
        selected.delete(row.id);
        errors.delete(row.id);
      } else if (!previous.has(row.id)) selected.add(row.id);
    }
    item = next;
  }

  function applyBatch(answer, { ids }) {
    const results = new Map((answer.drafts ?? []).map((entry) => [entry.id, entry]));
    if (results.size !== ids.length || ids.some((id) => !results.has(id))) throw new Error("批次回执不完整，请按原批继续核对。");
    if ([...results.values()].some((result) => !result.error && !result.draft?.id && result.state !== "matched")) {
      throw new Error("批次回执缺少账单行状态，请按原批继续核对。");
    }
    item = { ...item, rows: item.rows.map((row) => {
      const result = results.get(row.id);
      if (!result) return row;
      if (result.error) { errors.set(row.id, result.message); return row; }
      selected.delete(row.id);
      errors.delete(row.id);
      return result.draft ? { ...row, draftId: result.draft.id, ...(result.draft.receiptId ? { state: "matched" } : {}) } :
        { ...row, state: "matched", receiptId: result.receiptId };
    }) };
  }

  async function sendSelected(subKey, status) {
    if (busy) return;
    if (!batches.length) {
      const ids = [...selected];
      if (!ids.length) throw new Error("请选中至少一条需核对的流水");
      batches = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        batches.push({ ids: ids.slice(offset, offset + 100), key: `${subKey}:${offset / 100}` });
      }
    }
    const total = batches.length;
    let completed = 0;
    busy = true;
    for (const control of target.querySelectorAll("button,input")) control.disabled = true;
    try {
      while (batches.length && target.contains(status)) {
        const batch = batches[0];
        status.textContent = `正在放入第 ${completed + 1}/${total} 批，这一步只生成草稿。`;
        applyBatch(await post(path + "/drafts", { ids: batch.ids }, batch.key), batch);
        batches.shift();
        completed += 1;
      }
      if (!target.contains(status)) return;
      const staged = item.rows.filter(({ state, draftId }) => state === "ready" && draftId).length;
      feedback = `${staged} 条待逐笔确认${errors.size ? `，${errors.size} 条需要核对后重试` : ""}。`;
      await renderDrafts();
    } catch (error) {
      feedback = batches.length ? `已核对 ${completed}/${total} 批。${error.status ? error.message : "连接中断或回执未齐。"}可继续原批，或重新核对这份账单。` :
        `${feedback}暂时无法刷新草稿列表，可打开收件箱重新读取。`;
      if (error.status === 401) throw error;
    } finally {
      busy = false;
      draw("submit");
    }
    return feedback;
  }

  function draw(focus) {
    if (currentControls && !target.contains(currentControls)) return;
    let submit;
    let count;
    const setCount = () => {
      if (count) count.textContent = `已选择 ${selected.size} 行`;
      if (submit) submit.disabled = busy || (!selected.size && !batches.length);
    };
    list("statement-results", item.rows, "账单没有记录", (row, area) => {
      const staged = row.draftId && row.state === "ready";
      const state = staged ? "已放入草稿箱" : (statementStates[row.state] ?? "待核对");
      const fields = ["第 " + row.line + " 行", row.description ?? row.reason,
        row.amountMinor == null ? null : yuan(row.amountMinor), state];
      dom("p", fields.filter(Boolean).join(" · "), area);
      if (row.reason && row.description) dom("p", row.reason, area);
      if (errors.has(row.id)) dom("p", errors.get(row.id), area, "problem");
      if (!eligible(row)) return;
      const box = dom("input", undefined, area);
      box.type = "checkbox";
      box.value = row.id;
      box.checked = selected.has(row.id);
      box.disabled = busy || Boolean(batches.length);
      box.setAttribute("aria-label", `选择第 ${row.line} 行`);
      box.addEventListener("change", () => {
        if (box.checked) selected.add(row.id);
        else selected.delete(row.id);
        setCount();
      });
    });
    const controls = dom("div", undefined, undefined, "entry");
    target.prepend(controls);
    currentControls = controls;
    count = dom("p", "", controls);
    const status = dom("p", feedback, controls);
    status.setAttribute("aria-live", "polite");
    if (batches.length || item.rows.some(eligible)) {
      submit = control(controls, batches.length ? "继续原批放入草稿箱" : "把所选行放入草稿箱", (subKey) => sendSelected(subKey, status));
    }
    const refreshButton = control(controls, "重新核对这份账单", async () => {
      if (busy) return;
      busy = true;
      for (const node of target.querySelectorAll("button,input")) node.disabled = true;
      try {
        replacePreview(await api(path));
        batches = [];
        feedback = "已按原账单更新匹配和草稿状态。";
        await renderDrafts();
        return feedback;
      } finally {
        busy = false;
        draw("refresh");
      }
    });
    setCount();
    if (focus && target.isConnected) {
      (focus === "submit" && submit && !submit.disabled ? submit : refreshButton).focus({ preventScroll: true });
    }
  }
  draw();
}

bind("statement", async (fields, form, token) => {
  if (!fields.file?.size || fields.file.size > 25_000_000) throw new Error("请选择不超过 25 MB 的账单文件");
  const content = await fileBase64(fields.file);
  let source = { content };
  if (fields.retain === "on") {
    if (!fields.retentionDays) throw new Error("请先选择账单原件的留存期限");
    const extension = fields.file.name.split(".").at(-1).toLowerCase();
    const mime = { csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json" }[extension] ?? "text/plain";
    const artifact = await post("/v1/artifacts", { kind: "statement", mime, content, consent: true,
      accountId: fields.accountId, retentionDays: Number(fields.retentionDays) }, token + ":artifact");
    if (artifact.state !== "available") throw new Error("原件已结束留存，请重新选择文件");
    source = { artifactId: artifact.id };
  }
  const item = await post("/v1/intakes", { type: "statement", ...source, accountId: fields.accountId, format: fields.format }, token);
  renderStatement(item);
  return `可核对 ${item.totals.ready} 行 · 重复 ${item.totals.duplicate} 行 · 已入账 ${item.reconciliation.matched} 行 · 待人工核对 ${item.reconciliation.needsEdit} 行 · 冲突或错误 ${item.totals.conflict + item.totals.invalid} 行`;
});
bind("ledger-filter", renderLedger);
bind("forecast", async (fields) => {
  const body = { startDate: fields.startDate, days: Number(fields.days), expenses: [], changes: [] };
  if (fields.amount || fields.purchaseDate) {
    if (!fields.amount || !fields.purchaseDate) throw new Error("假设购买需要金额和日期");
    body.expenses.push({ date: fields.purchaseDate, amountMinor: cents(fields.amount), description: "这一天买" });
  }
  if (fields.planId || fields.delayedDate) {
    if (!fields.planId || !fields.delayedDate) throw new Error("改期需要选中现有事项和新日子");
    body.changes.push({ action: "move", planId: fields.planId, date: fields.delayedDate });
  }
  await runForecast(body);
  return "试算已更新";
});
bind("temporary-forecast", async ({ opening, income, incomeDate, bill, billDate }) => {
  if (Boolean(income) !== Boolean(incomeDate) || Boolean(bill) !== Boolean(billDate)) throw new Error("预计金额和日期需要成对填写");
  const openingMinor = opening ? (opening.startsWith("-") ? -1 : 1) * cents(opening.replace(/^-/, ""), { allowZero: true }) : null;
  await runForecast({
    accountIds: [], openingMinor, startDate: today(), days: 14,
    income: income ? [{ date: incomeDate, amountMinor: cents(income, { allowZero: true }), description: "本人预计收入" }] : [],
    expenses: bill ? [{ date: billDate, amountMinor: cents(bill), description: "本人预计必付", mandatory: true }] : [],
  });
  return "已生成当前自填条件，账本未修改";
});

function clearPublicProof() {
  ++publicProofEpoch;
  get("public-proof-result").replaceChildren();
}
function renderPublicQueryOptions() {
  const form = get("public-lookup");
  const product = publicProducts.find(({ id }) => id === form.elements.productId.value);
  options("#public-lookup select[name=locale]", (product?.locales ?? []).map((id) => ({ id, label: id })), "选择适用地区");
  options("#public-lookup select[name=topic]", product?.topics ?? [], "选择查证项目");
  get("public-proof").hidden = !publicProducts.length || get("decision").elements.purpose.value !== "discretionary";
}
get("decision").elements.purpose.addEventListener("change", ({ target }) => {
  const disabled = target.value !== "discretionary";
  get("discretionary-fields").hidden = disabled;
  get("discretionary-fields").disabled = disabled;
  clearDateOperations("decision-date-");
  get("decision-result").replaceChildren();
  clearPublicProof(); renderPublicQueryOptions();
});
get("decision").elements.description.addEventListener("input", clearPublicProof);
get("public-lookup").addEventListener("change", () => { clearPublicProof(); renderPublicQueryOptions(); });
bind("public-lookup", async ({ productId, locale, topic }) => {
  const revision = ++publicProofEpoch;
  const result = await post("/v1/public-product-evidence/lookup", { productId, locale, topic });
  if (revision !== publicProofEpoch) return;
  const area = get("public-proof-result");
  area.replaceChildren();
  for (const item of result.evidence) {
    const article = dom("div", undefined, area, "entry");
    const link = dom("a", item.title, article);
    link.href = item.url; link.rel = "noreferrer";
    dom("p", `${item.publisher} · ${item.model} · ${item.locale} · 查阅于 ${item.accessedAt.slice(0, 10)}`, article);
    dom("p", item.claim, article);
    if (item.conditions) dom("p", item.conditions, article);
    if (item.use === "question-only") dom("p", "公开个案，仅用于补充核对问题。", article);
  }
  if (result.comparison) dom("p", result.comparison.message, area);
  if (result.status !== "ready") dom("p", result.message, area);
});
bind("decision", async (fields, form, token) => {
  const detail = fields.purpose === "discretionary" ? { accountId: fields.accountId, date: fields.date,
    amountMinor: cents(fields.amount), description: fields.description } : {};
  const result = await post("/v1/decision-cards", { ...detail, purpose: fields.purpose }, token);
  const area = get("decision-result");
  clearDateOperations("decision-date-");
  area.replaceChildren();
  if (result.role === "老丈人") {
    const { scene, subject } = coopScene(area, "coop-role-scene");
    const copy = dom("div", undefined, scene);
    dom("strong", result.role, copy);
    dom("p", result.message, copy);
    coopEffect(subject, "review");
  } else dom("p", result.question ?? result.message, area);
  if (result.step === "direct") {
    const link = dom("a", "直接去照护页", area, "button");
    link.href = "#care";
  }
  if (!result.id) return;
  if (result.minimum != null) dom("p", "最低可用 " + yuan(result.minimum), area);
  const choose = async (action, requestKey, date) => {
    const next = await post("/v1/decision-cards/" + result.id + "/choice",
      { action, version: result.version, ...(date ? { date } : {}) }, requestKey);
    clearDateOperations("decision-date-");
    area.replaceChildren(dom("p", next.message));
    await refresh(); await renderPlans(); return next.message;
  };
  for (const [action, label] of [["buy", "按这个计划买"], ["skip", "先不买"], ["cool", "冷静 24 小时"]]) {
    control(area, label, (requestKey) => choose(action, requestKey));
  }
  dateOperation(area, `decision-date-${result.id}`, "plans", "改到另一天", "把计划改到哪一天",
    ({ date }, form, requestKey) => choose("delay", requestKey, date), today());
});
bind("plan", async (fields, form, token) => {
  await post("/v1/plans", { ...fields, amountMinor: cents(fields.amount), mandatory: fields.mandatory === "on",
    decisionId: token }, token);
  form.reset(); form.elements.date.value = today(); await refresh(); await renderPlans();
  return "已保存计划，余额暂无变化";
});
bind("bridge-form", async (fields, form, token) => {
  if (!bridge?.sourceKey) throw new Error("请回到演练结算，选择要带回的决定");
  const preview = await post("/v1/bridge-previews", { title: fields.title, amountMinor: cents(fields.amount, { optional: true }),
    dueDate: fields.dueDate, sourceKey: bridge.sourceKey, accountId: fields.accountId }, token);
  const area = get("bridge-result");
  area.replaceChildren(dom("p", `仅预览 · ${preview.plan.description} · ${yuan(preview.plan.amountMinor)}。当前账户可用 ${yuan(preview.facts.availableMinor)}。`));
  control(area, "确认只建现实计划", async (confirmKey) => {
    const result = await post(`/v1/bridge-previews/${preview.id}/confirm`, { version: preview.version, confirmDigest: preview.confirmDigest,
      realSnapshotVersion: preview.realSnapshotVersion }, confirmKey);
    sessionStorage.removeItem("chicken-egg.bridge.v1"); bridge = null;
    await refresh(); openPanel("plans"); return "已建一项待办 · " + result.planId;
  });
  return "已经预览。确认计划后也要等实付才能记账。";
});
bind("goal", async (fields, form, token) => {
  await post("/v1/goals", { name: fields.name, targetMinor: cents(fields.amount, { optional: true }) }, token);
  form.reset(); await refresh(); renderGoals(); return "愿望已建立";
});
bind("allocation", async (fields, form, token) => {
  await post(`/v1/goals/${fields.goalId}/allocations`, { accountId: fields.accountId, amountMinor: cents(fields.amount),
    direction: fields.direction, confirmed: true, ...(fields.direction === "out" ? { allocationId: fields.sourceRef } : { sourceRef: fields.sourceRef || null }),
  }, token);
  await refresh();
  renderGoals({ goalId: fields.goalId, effect: fields.direction === "out" ? "withdraw" : "grow" });
  return "已有资金的归属已更新";
});
bind("hatch", async (fields, form, token) => {
  await post(`/v1/eggs/${fields.eggId}/hatches`, { goalId: fields.goalId, amountMinor: cents(fields.amount),
    reinvestmentReceiptId: fields.reinvestmentReceiptId }, token);
  await refresh();
  renderGoals({ goalId: fields.goalId, eggId: fields.eggId, effect: "hatch" });
  return "已核对实际再投入";
});
bind("report", async (fields, form, token) => {
  const accountIds = Array.from(form.elements.accountIds.selectedOptions, ({ value }) => value).filter(Boolean);
  if (!accountIds.length) throw new Error("请选中至少一个报告账户");
  renderReport(await post("/v1/reports", { accountIds, from: fields.from, to: fields.to }, token));
  return "报告按当前可见账户计算";
});
bind("reminder-prefs", async (fields) => {
  if (Boolean(fields.quietStart) !== Boolean(fields.quietEnd)) throw new Error("请同时填写安静时段的起止");
  await api("/v1/reminder-preferences", { method: "PUT", body: {
    expected_version: Number(fields.version),
    channels: [...(fields.inApp ? ["in_app"] : []), ...(fields.wechat ? ["wechat_subscription"] : [])], frequency: fields.frequency,
    quiet_hours: fields.quietStart ? { start: fields.quietStart, end: fields.quietEnd } : null,
  } });
  await renderReports();
  return "提醒偏好已更新";
});
bind("mandate", async (fields, form, token) => {
  await post("/v1/mandates", { accountIds: [fields.accountId], purposes: [fields.purpose],
    schedule: fields.schedule, expiresOn: fields.expiresOn, floorMinor: fields.floor ? cents(fields.floor, { allowZero: true }) : 0 }, token);
  await renderReports(); return "已签发定期委托";
});
bind("invite", async (fields, form, token) => {
  const result = await post("/v1/invitations", fields, token);
  return "将口令交给该邮箱的本人 · " + result.token;
});
bind("grant", async (fields, form, token) => {
  const revoke = fields.permission === "revoke";
  const existing = grantsByMember.find(({ userId, accountId }) => userId === fields.userId && accountId === fields.accountId);
  await api("/v1/account-grants", {
    method: revoke ? "DELETE" : "PUT", key: token,
    body: { userId: fields.userId, accountId: fields.accountId, version: existing?.version ?? 0,
      ...(!revoke ? { permissions: [fields.permission === "confirm" ? "write" : "read"], purposes: ["finance", ...["simulation", "report", "notification", "export"].filter((item) => fields[item] === "on")] } : {}) },
  });
  await renderSettings(); return revoke ? "已撤回" : "这项授权已更新";
});
bind("pilot-consent", async ({ enabled }) => {
  const result = await api("/v1/pilot/consent", { method: "PUT", body: { enabled: enabled === "on" } });
  return result.metricsConsent ? "已保存你的试点选择" : "已停止采集并撤回可归属的试点记录";
});
bind("pilot-enroll", async ({ route }, form, token) => {
  await post("/v1/pilot/enrollment", { route }, token);
  await post("/v1/pilot/evidence/calendar", {}, token + ":calendar");
  return "已登记，后续可随时撤回";
});
bind("prefs", async (fields) => {
  await api("/v1/assistant/preferences", { method: "PUT", body: {
    roleVoices: fields.roleVoices === "on", mediaConsent: fields.mediaConsent === "on",
  } });
  return "偏好已更新";
});
bind("memory", async ({ name, value, id, version }, form, token) => {
  if (id) await patch("/v1/memories/" + id, { name, value, version: Number(version) }, token);
  else await post("/v1/memories", { name, value }, token);
  form.reset(); form.querySelector("button").textContent = "保存偏好";
  await renderSettings(); return "已保存该偏好";
});
bind("sure", async (fields, form) => {
  await post("/v1/connections/sure", fields); form.reset(); await renderSettings(); return "已验证 Sure 凭证";
});
bind("data-controls", async ({ operation }, form, token) => {
  const area = get("privacy-receipt");
  if (operation === "export") {
    const task = await post("/v1/exports", {}, token);
    if (!task.downloadUrl) throw new Error("当前授权或时段已变，请重新生成导出");
    area.replaceChildren(dom("p", "导出任务 " + task.id + " · 十分钟内须再次校验"));
    const link = dom("a", "下载本人及获准资料", area, "button");
    link.href = task.downloadUrl;
    link.download = "chicken-egg-export.json";
    return "资料已就绪，请点击下载";
  }
  if (!window.confirm("确认清除选中的本人资料？")) return "已取消";
  const value = await post("/v1/privacy/erasure-requests", { scope: operation }, token);
  if (operation === "memories") {
    get("memory").reset();
    get("memory").querySelector("button").textContent = "保存偏好";
    await renderSettings();
  }
  if (operation === "conversations") {
    get("assistant-outcome").replaceChildren();
    get("task-read").reset();
    document.dispatchEvent(new Event("workbench:reset"));
  }
  if (operation === "artifacts") await renderOriginals();
  if (operation === "statements") {
    get("statement").reset();
    get("statement-results").replaceChildren();
  }
  area.replaceChildren(dom("p", `处理回执 ${value.id} · 本服务已清除 ${value.removed} 项`), dom("p", value.retention));
  for (const remaining of value.remaining) dom("p", remaining.detail, area);
  return "已生成删除回执";
});
bind("redeem", async ({ code }, form, token) => {
  const answer = await post("/v1/benefits/redeem", { code }, token);
  dom("p", `兑换回执 ${answer.id ?? answer.entitlementId}`, get("commercial"));
  form.reset();
  return "已核对福利";
});

for (const input of originalDates) input.value = today();
for (const detail of operationSource.querySelectorAll("[data-panel] details")) {
  if (Array.from(detail.children).every((element) => element.tagName === "SUMMARY")) detail.remove();
}
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
document.addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href^='#']");
  if (!link || !mountedPanel?.contains(link) || !panels.has(link.hash.slice(1))) return;
  event.preventDefault();
  openPanel(link.hash.slice(1));
});
window.addEventListener("offline", () => {
  ++workbenchEpoch;
  offline = true;
  showGate();
  notice("已离线。重新连接并验证授权后才能查看真实账务。", true);
});
window.addEventListener("online", () => location.reload());
readBridge();
const { startDialogue } = await import("/dialogue-ui.mjs");
startDialogue({
  api, clearView, describe, operate, signOut, view,
  list: (panel) => currentOperations(panel).filter(([, { dynamic }]) => !dynamic)
    .map(([id, { label }]) => ({ id, title: label.textContent })),
  state: () => ({ user: currentUser, dashboard, offline, bridge: bridge ? { title: bridge.title.slice(0, 160),
    amountMinor: Number.isSafeInteger(bridge.amountMinor) && bridge.amountMinor >= 0 ? bridge.amountMinor : null,
    dueDate: typeof bridge.dueDate === "string" ? bridge.dueDate : null } : null }),
});
try { if (!offline) await load(); }
catch (error) { showGate(); if (error.status !== 401) notice(error.message, true); }
