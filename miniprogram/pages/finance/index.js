const { yuan, enter, auth, resume, conceal, trigger } = require("../../lib/view");

const views = {
  ledger: { title: "账本与凭证", endpoint: "/v1/transactions", field: "transactions", type: "transaction", empty: "当前没有可查看的已确认流水。" },
  calendar: { title: "14 天现金日历", empty: "暂时没有能核对的日历数据。" },
  drafts: { title: "记账草稿", endpoint: "/v1/drafts", field: "drafts", type: "draft", empty: "没有等待核对的草稿。" },
  goals: { title: "目标鸡与收益", endpoint: "/v1/goals", field: "goals", type: "goal", empty: "还没有建立愿望。" },
  inbox: { title: "站内提醒", endpoint: "/v1/inbox", field: "items", type: "notice", empty: "暂无站内提醒。" },
  care: { title: "照护优先", empty: "还没有可见的应急账户。" },
};

function card(type, item) {
  const amount = type === "goal" ? item.targetMinor : type === "draft" ? item.fields?.amountMinor : item.amountMinor;
  return {
    id: item.id, type,
    name: item.title || item.description || item.label || item.name || item.fields?.description || "待查详情",
    meta: [item.date || item.dueOn || item.day || item.fields?.date || "", ["draft", "notice"].includes(type) ? item.status || item.state : ""].filter(Boolean).join(" · "),
    amount: amount === undefined ? "" : yuan(amount),
  };
}

Page({
  data: { busy: false, error: "", view: "ledger", title: "", empty: "", rows: [], detail: "", nextCursor: null, authenticated: false },
  onLoad(options) {
    const mode = Object.prototype.hasOwnProperty.call(views, options.view) ? options.view : "ledger";
    this.setData({ view: mode, title: views[mode].title, empty: views[mode].empty });
  },
  onShow() {
    resume(this);
    this.setData({ authenticated: Boolean(auth()), busy: false, rows: [], detail: "", nextCursor: null });
    if (auth()) this.refresh();
  },
  onHide() {
    conceal(this);
    this.setData({ rows: [], detail: "", nextCursor: null, error: "" });
  },
  login() { enter("/pages/login/index"); },
  refresh() { return this.read(false); },
  next() { return this.read(true); },
  read(append) {
    return trigger(this, async (isCurrent) => {
      const api = getApp().api;
      const { view, nextCursor, rows } = this.data;
      const config = views[view];
      if (view === "calendar") {
        const result = await api.post("/v1/scenarios", { days: 14 });
        const dates = result.baseline?.days || [];
        if (isCurrent()) this.setData({
          rows: dates.map((item, index) => ({ id: item.date || String(index), type: "", name: item.date || "未定日期",
            amount: yuan(item.closingMinor),
            meta: item.minimumMinor == null ? "" : "最低 " + yuan(item.minimumMinor) })),
          detail: result.coverage?.complete ? "按当前已知义务与可用余额预估" : "资料未齐，只显示现有范围。未知金额不会显示为 0。",
        });
        return;
      }
      if (view === "care") {
        const home = await api.get("/v1/home");
        if (isCurrent()) this.setData({
          detail: "按当前授权显示可支用金额。先办需要照护的事，账单可以稍后核对。",
          rows: (home.accounts || []).filter((item) => item.kind === "cash").map((item) => ({
            id: item.id, type: "", name: item.name, amount: yuan(item.availableMinor), meta: "可支用",
          })),
        });
        return;
      }
      if (append && !nextCursor) return;
      const result = await api.get(config.endpoint + (append ? "?cursor=" + encodeURIComponent(nextCursor) : ""));
      const list = (result[config.field] || []).map((item) => card(config.type, item));
      if (isCurrent()) this.setData({ rows: append ? rows.concat(list) : list, nextCursor: result.nextCursor || null,
        detail: result.asOf ? "数据截至 " + result.asOf.slice(0, 10) : "" });
    });
  },
  open(event) {
    const { id, type } = event.currentTarget.dataset;
    if (type && id) enter("/pages/drill/index?type=" + type + "&id=" + encodeURIComponent(id));
  },
});
