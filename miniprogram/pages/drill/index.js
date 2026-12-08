const { yuan, resume, conceal, trigger } = require("../../lib/view");

const detailRoutes = { transaction: "/v1/transactions/", draft: "/v1/drafts/", goal: "/v1/goals/", notice: "/v1/notifications/" };
const titleFor = { transaction: "已核账务凭证", draft: "待核对草稿", goal: "愿望留存与来源", notice: "提醒与来源" };
const recordId = /^[A-Za-z0-9_-]{1,120}$/;
const noticeId = /^[A-Za-z0-9:_-]{1,260}$/;

function rowsFor(type, value) {
  if (type === "transaction") return [
    { label: "发生日", value: value.date },
    { label: "实付／实收", value: yuan(value.amountMinor) },
    { label: "记账回执", value: value.id },
    { label: "账务来源", value: value.remoteReceipt || value.reference || value.sourceKey || "无本会话可查看的原件" },
  ];
  if (type === "draft") return [
    { label: "拟记金额", value: yuan(value.fields?.amountMinor) },
    { label: "发生日", value: value.fields?.date || "待核对" },
    { label: "版本", value: value.version || "待核对" },
    { label: "状态", value: value.status === "confirmed" ? "已经确认，请在账本查看" : "仍需在工作台由本人核对" },
  ];
  if (type === "goal") return [
    { label: "愿望金额", value: yuan(value.targetMinor) },
    { label: "经核实留存", value: yuan(value.principalMinor ?? value.originalPrincipalMinor ?? value.retainedMinor) },
    { label: "在投收益", value: yuan(value.hatchedMinor ?? value.reinvestedMinor) },
    { label: "编号", value: value.id },
  ];
  return [
    { label: "提醒类别", value: value.kind || "站内" },
    { label: "处理状态", value: value.state || "待查看" },
    { label: "到期／生成时点", value: value.dueOn || value.day || "未标记" },
    { label: "报告覆盖", value: value.report ? [value.first, value.last].filter(Boolean).join(" 至 ") : "此卡没有报告" },
    { label: "提醒回执", value: value.id },
  ];
}

Page({
  data: { busy: false, error: "", title: "", headline: "", rows: [] },
  onLoad({ type, id }) {
    const identifier = typeof id === "string" ? id.replace(/%3A/gi, ":") : "";
    const pattern = type === "notice" ? noticeId : recordId;
    if (!Object.prototype.hasOwnProperty.call(detailRoutes, type) || !pattern.test(identifier)) return;
    this.resource = { type, id: identifier };
    this.setData({ title: titleFor[type] });
  },
  onShow() {
    resume(this);
    if (this.resource) return this.refresh();
    this.setData({ error: "来源编号无效，请从账本重新进入" });
  },
  onHide() { conceal(this); this.setData({ headline: "", rows: [], error: "" }); },
  refresh() {
    return trigger(this, async (isCurrent) => {
      const { type, id } = this.resource;
      const result = await getApp().api.get(detailRoutes[type] + id);
      if (isCurrent()) this.setData({ headline: result.description || result.title || result.label || result.name || result.fields?.description || "",
        rows: rowsFor(type, result).filter(({ value }) => value !== undefined && value !== null && value !== "") });
    });
  },
});
