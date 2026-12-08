const periods = [["month", "本月"], ["previous-month", "上月"], ["days-90", "近 90 天"]];
const kinds = {
  income: "收入", yield: "收益", interest: "利息", dividend: "分红", refund: "退款或报销",
  expense: "支出", fee: "费用", transfer: "转账", repayment: "信用卡还款", reinvest: "再投入", reversal: "冲正",
};
const incomeKinds = new Set(["income", "yield", "interest", "dividend"]);
const expenseKinds = new Set(["expense", "fee"]);
const currencyNames = { CNY: "人民币", USD: "美元", HKD: "港元", EUR: "欧元", JPY: "日元", GBP: "英镑", SGD: "新加坡元" };
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function el(tag, text = "", className = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, { pressed, track } = {}) {
  const node = el("button", text, "insights-button");
  node.type = "button";
  if (track) node.dataset.insightsAction = track;
  if (pressed !== undefined) node.setAttribute("aria-pressed", String(pressed));
  node.addEventListener("click", action);
  return node;
}

function link(text, href) {
  const node = el("a", text);
  node.href = href;
  return node;
}

function moneyFormatter(currency) {
  const formatter = new Intl.NumberFormat("zh-CN", { style: "currency", currency });
  return (value) => Number.isSafeInteger(value) ? formatter.format(value / 100) : "待核对";
}

function bar(value, maximum, kind) {
  const meter = el("meter", "", "insights-meter");
  meter.dataset.flow = kind;
  meter.min = 0;
  meter.max = Math.max(maximum, 1);
  meter.value = Number.isFinite(value) ? Math.abs(value) : 0;
  if (value < 0) meter.dataset.negative = "true";
  meter.setAttribute("aria-hidden", "true");
  return meter;
}

function breakdownLabel(category) {
  return category.id == null ? "未分类" : category.label || category.id;
}

function rowDirection(row) {
  const kind = row.kind === "reversal" ? row.correctionOfKind : row.kind;
  if (incomeKinds.has(kind)) return "income";
  if (expenseKinds.has(kind)) return "expense";
  if (kind === "refund") return "refund";
  return "other";
}

function detailFilters(selection) {
  return [
    selection.flow && { income: "收入", expense: "支出", refund: "退款或报销" }[selection.flow],
    selection.category && breakdownLabel(selection.category),
    selection.bucket && (selection.bucket.label || selection.bucket.from + " 至 " + selection.bucket.to),
  ].filter(Boolean);
}

function showMore(label, expanded, callback, track) {
  const control = button(label, callback, { track });
  control.setAttribute("aria-expanded", String(expanded));
  return control;
}

function renderSummary(group, selection, change, format) {
  const grid = el("div", "", "insights-totals");
  for (const [flow, label, value] of [
    ["income", "收入", group.incomeMinor], ["expense", "支出", group.expenseMinor], ["refund", "退款或报销", group.refundMinor],
  ]) {
    const control = button("", () => change({ flow: selection.flow === flow ? "" : flow, category: null }), {
      pressed: selection.flow === flow, track: "total:" + flow,
    });
    control.dataset.flow = flow;
    control.append(el("span", label), el("strong", format(value)));
    grid.append(control);
  }
  const net = el("div", "", "insights-net");
  net.append(el("span", "净额"), el("strong", format(group.netMinor)));
  grid.append(net);
  return grid;
}

function renderTrend(group, selection, change, format) {
  const container = el("div", "", "insights-detail");
  container.append(el("h3", "收支趋势"));
  const entries = group.trend ?? [];
  if (!entries.length) {
    container.append(el("p", "当前范围没有可展示的趋势。", "insights-muted"));
    return container;
  }
  const peak = Math.max(0, ...entries.flatMap(({ incomeMinor, expenseMinor, refundMinor }) =>
    [incomeMinor, expenseMinor, refundMinor]).filter(Number.isFinite).map(Math.abs));
  const list = el("ul", "", "insights-slices");
  const visible = selection.allTrend ? entries : entries.slice(-6);
  const flows = [["income", "收入"], ["expense", "支出"], ["refund", "退款"]];
  for (const entry of visible) {
    const { from, to } = entry;
    const label = entry.label || (from === to ? from : from + " 至 " + to);
    const pressed = selection.bucket?.from === from && selection.bucket?.to === to;
    const item = el("li");
    const slice = button("", () => change({ bucket: pressed ? null : entry }), { pressed, track: "trend:" + from + ":" + to });
    slice.classList.add("insights-slice");
    slice.append(el("strong", label, "insights-slice-label"));
    if (label !== from && from === to) slice.append(el("span", from, "insights-slice-date"));
    if (from !== to && !label.includes(from)) slice.append(el("span", from + " 至 " + to, "insights-slice-date"));
    for (const [kind, name] of flows) {
      const value = entry[kind + "Minor"];
      const row = el("span", "", "insights-slice-metric");
      row.dataset.flow = kind;
      row.append(el("span", value < 0 ? name + "净冲减" : name), el("b", format(value)), bar(value, peak, kind));
      slice.append(row);
    }
    item.append(slice);
    list.append(item);
  }
  container.append(list);
  if (entries.length > 6) container.append(showMore(selection.allTrend ? "只看最近时段" :
    "显示全部 " + entries.length + " 个时段", selection.allTrend, () => change({ allTrend: !selection.allTrend }), "all-trend"));
  return container;
}

function renderCategories(group, selection, change, format) {
  const container = el("div", "", "insights-detail");
  const sets = [["expense", "支出分类", group.categories ?? []]];
  if (Array.isArray(group.incomeCategories)) sets.unshift(["income", "收入分类", group.incomeCategories]);
  for (const [flow, heading, entries] of sets) {
    container.append(el("h3", heading));
    if (!entries.length) {
      container.append(el("p", "当前范围没有" + (flow === "expense" ? "支出" : "收入") + "分类记录。", "insights-muted"));
      continue;
    }
    const total = Math.max(1, Math.abs(group[flow + "Minor"]), ...entries.map((entry) => Math.abs(entry[flow + "Minor"])));
    const list = el("ul", "", "insights-categories");
    const expanded = selection.allCategories === flow;
    for (const entry of expanded ? entries : entries.slice(0, 6)) {
      const id = entry.id ?? null;
      const amount = entry[flow + "Minor"];
      const pressed = selection.category?.flow === flow && selection.category.id === id;
      const action = button("", () => change({ category: pressed ? null : { ...entry, id, flow }, flow: pressed ? selection.flow : flow }),
        { pressed, track: "category:" + flow + ":" + (id ?? "") });
      action.classList.add("insights-category");
      action.append(el("strong", breakdownLabel(entry)), el("span", format(amount)),
        el("span", "已核 " + entry.count + " 笔", "insights-muted"), bar(amount, total, flow));
      const row = el("li");
      row.append(action);
      list.append(row);
    }
    container.append(list);
    if (entries.length > 6) container.append(showMore(expanded ? "收起" + heading :
      "查看全部" + heading, expanded, () => change({ allCategories: expanded ? "" : flow }), "all-categories:" + flow));
  }
  return container;
}

function renderRecent(group, selection, change, format, readPage, refreshScope) {
  const section = el("div", "", "insights-detail insights-recent");
  const header = el("div", "", "insights-recent-heading");
  const filters = detailFilters(selection);
  header.append(el("h3", filters.length ? "符合筛选的流水" : "近期流水"), link("打开账本", "/finance#ledger"));
  section.append(header);
  if (filters.length) {
    const active = el("div", "", "insights-active-filter");
    active.append(el("p", filters.join(" · ")), button("清除明细筛选", () => change({ flow: "", category: null, bucket: null }),
      { track: "clear" }));
    section.append(active);
  }
  const status = el("p", "", "insights-muted insights-detail-status");
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  const list = el("ul", "", "insights-records");
  const actions = el("div", "", "insights-detail-actions");
  section.append(status, list, actions);

  function appendRows(records) {
    for (const record of records) {
      const row = el("li");
      row.dataset.flow = rowDirection(record);
      const correction = record.kind === "reversal";
      const amount = correction ? -Math.abs(record.amountMinor) : record.amountMinor;
      const kind = correction && record.correctionOfKind ? "冲正 · 原" + (kinds[record.correctionOfKind] ?? "账务变动") :
        kinds[record.kind] ?? "其他账务变动";
      row.append(el("strong", record.description || "已核实的流水"),
        el("span", format(amount), "insights-record-amount"),
        el("span", record.date + " · " + kind, "insights-muted"));
      list.append(row);
    }
  }
  async function loadPage(cursor, control) {
    const restoreFocus = control === document.activeElement;
    if (control) control.disabled = true;
    status.textContent = "正在读取明细…";
    try {
      const page = await readPage(selection, cursor);
      if (!section.isConnected) return;
      if (!cursor) list.replaceChildren();
      appendRows(page.transactions);
      status.textContent = page.count ? `已显示 ${list.childElementCount} / ${page.count} 笔` : "当前账期没有符合这项筛选的流水。";
      actions.replaceChildren();
      if (page.nextCursor) {
        const more = button("加载更多流水", () => void loadPage(page.nextCursor, more));
        actions.append(more);
      }
    } catch (error) {
      if (!section.isConnected) return;
      if ([403, 404, 409].includes(error.status)) {
        refreshScope(error.status !== 409);
        return;
      }
      status.textContent = "暂时无法读取符合筛选的流水。";
      const retry = button("重新读取明细", () => void loadPage(cursor, retry));
      actions.replaceChildren(retry);
    } finally {
      if (control) control.disabled = false;
      if (restoreFocus && section.isConnected && !section.contains(document.activeElement)) {
        (actions.querySelector("button") ?? status).focus({ preventScroll: true });
      }
    }
  }
  if (filters.length) void loadPage();
  else {
    appendRows(group.recent ?? []);
    if (!list.childElementCount) status.textContent = "当前范围没有可查看的近期流水。";
    else if (list.childElementCount < group.count) status.textContent = "这里显示最近的流水，可点上方分类或时段筛选，或打开账本查看完整记录。";
  }
  return section;
}

export async function renderSpendingInsights(host, { api }) {
  const main = el("div", "", "spending-insights");
  const heading = el("h2", "账单分析");
  const toolbar = el("div", "", "insights-toolbar");
  const scope = el("p", "", "insights-scope");
  const source = el("p", "按当前获准账本里的已核实流水统计。", "insights-source");
  const status = el("p", "", "insights-status");
  status.setAttribute("role", "status");
  const output = el("div", "", "insights-output");
  main.append(heading, toolbar, scope, status, output, source);
  host.replaceChildren(main);

  let period = "month";
  let accountId = "";
  let accounts = [];
  let loading = false;
  let requestVersion = 0;
  const selections = new Map();

  function renderToolbar() {
    const time = el("div", "", "insights-periods");
    time.setAttribute("role", "group");
    time.setAttribute("aria-label", "分析周期");
    for (const [value, label] of periods) {
      time.append(button(label, () => { if (period !== value) { period = value; void load("period"); } }, { pressed: period === value }));
    }
    const chooser = el("details", "", "insights-accounts");
    const summary = el("summary", accountId ? accounts.find(({ id }) => accountId === id)?.name || "已选账户" : "全部账户");
    summary.setAttribute("aria-label", "筛选账户：" + summary.textContent);
    chooser.append(summary);
    const options = el("div", "", "insights-account-options");
    options.setAttribute("role", "group");
    options.setAttribute("aria-label", "当前授权的账户");
    for (const { id, name } of [{ id: "", name: "全部账户" }, ...accounts]) {
      if (!id && !accounts.length) continue;
      options.append(button(name, () => {
        chooser.open = false;
        if (accountId !== id) { accountId = id; void load("account"); }
      }, { pressed: id === accountId }));
    }
    if (!accounts.length) options.append(el("p", loading ? "正在读取可选账户…" : "当前没有获准用于分析的账户。", "insights-muted"));
    chooser.append(options);
    toolbar.replaceChildren(time, chooser);
  }

  function renderGroup(group) {
    const section = el("div", "", "insights-currency");
    const format = moneyFormatter(group.currency);
    function readPage(selection, cursor) {
      const query = new URLSearchParams({ period, currency: group.currency });
      if (accountId) query.set("accountId", accountId);
      if (selection.flow) query.set("flow", selection.flow);
      if (selection.category) query.set("categoryId", selection.category.id ?? "");
      if (selection.bucket) {
        query.set("from", selection.bucket.from);
        query.set("to", selection.bucket.to);
      }
      if (cursor) query.set("cursor", cursor);
      return api("/v1/insights/transactions?" + query);
    }
    function redraw(change = {}, focusKey = "") {
      const updated = { ...selections.get(group.currency), ...change };
      selections.set(group.currency, updated);
      const title = el("h3", (currencyNames[group.currency] ?? group.currency) + " · " + group.count + " 笔已核实流水", "insights-currency-title");
      title.tabIndex = -1;
      section.replaceChildren(title, renderSummary(group, updated, changeGroup, format));
      const split = el("div", "", "insights-breakdowns");
      split.append(renderCategories(group, updated, changeGroup, format), renderTrend(group, updated, changeGroup, format));
      section.append(split, renderRecent(group, updated, changeGroup, format, readPage, (resetAccount) => {
        if (resetAccount) accountId = "";
        void load();
      }));
      if (focusKey) {
        const hit = [...section.querySelectorAll("[data-insights-action]")].find(({ dataset }) => dataset.insightsAction === focusKey);
        (hit ?? title).focus({ preventScroll: true });
      }
    }
    function changeGroup(change) {
      redraw(change, document.activeElement?.dataset.insightsAction);
    }
    redraw();
    return section;
  }

  function renderSource(value) {
    source.replaceChildren(document.createTextNode("范围：当前获准用于分析的已核实流水。"));
    if (!value || typeof value.connected !== "boolean") {
      source.append(document.createTextNode(" 暂时无法核对 Sure 连接状态。"));
    } else if (value.connected) {
      source.append(document.createTextNode(" Sure 已连接，单笔资料来源可到原账核对。"));
    } else {
      source.append(document.createTextNode(value.available ? " Sure 尚未连接。" : " 当前环境未开启 Sure 连接。"));
    }
    source.append(document.createTextNode(" "), link("查看连接设置", "/finance#settings"));
  }

  async function load(focus = "") {
    const revision = ++requestVersion;
    const search = new URLSearchParams({ period });
    if (accountId) search.set("accountId", accountId);
    selections.clear();
    loading = true;
    renderToolbar();
    if (focus === "period") toolbar.querySelector(".insights-periods [aria-pressed=true]")?.focus({ preventScroll: true });
    if (focus === "account") toolbar.querySelector(".insights-accounts summary")?.focus({ preventScroll: true });
    main.setAttribute("aria-busy", "true");
    scope.textContent = "";
    output.replaceChildren();
    status.textContent = "正在读取账单分析…";
    try {
      const answer = await api("/v1/insights?" + search);
      if (revision !== requestVersion) return;
      const control = document.activeElement;
      const focusedTime = control?.closest(".insights-periods") === toolbar.firstElementChild;
      const focusedAccount = Boolean(control?.closest(".insights-accounts"));
      if (Array.isArray(answer.availableAccounts)) accounts = answer.availableAccounts;
      else if (!accountId) accounts = answer.accounts ?? [];
      loading = false;
      renderToolbar();
      if (focusedTime) toolbar.querySelector(".insights-periods [aria-pressed=true]")?.focus({ preventScroll: true });
      if (focusedAccount) toolbar.querySelector(".insights-accounts summary")?.focus({ preventScroll: true });
      const instant = answer.asOf ? new Date(answer.asOf) : null;
      const range = answer.from + " 至 " + answer.to;
      scope.textContent = range + (instant && !Number.isNaN(instant.valueOf()) ? " · 数据截至 " + dateTime.format(instant) : "");
      status.textContent = "";
      const groups = answer.groups ?? [];
      if (groups.length) output.append(...groups.map(renderGroup));
      if (!groups.some(({ count }) => count > 0)) {
        output.prepend(el("p", accounts.length ? "这个范围内还没有已核实的流水。" :
          "没有获准用于分析的账户。", "insights-empty"));
      }
    } catch {
      if (revision !== requestVersion) return;
      status.textContent = "暂时无法读取这项账单分析。";
      output.replaceChildren(button("重新读取", () => void load()));
      if (accountId) output.append(button("改看全部账户", () => { accountId = ""; void load("account"); }));
    } finally {
      if (revision === requestVersion) {
        loading = false;
        main.setAttribute("aria-busy", "false");
      }
    }
  }

  const requestSource = api("/v1/connections/sure").then(renderSource, () => renderSource(null));
  await Promise.all([load(), requestSource]);
}
