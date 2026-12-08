const demos = require("../../lib/demos");
const { yuan, enter, auth, resume, conceal, trigger } = require("../../lib/view");

function publicDemo(id) {
  return { ...demos[id], outcomes: demos[id].outcomes.map((outcome) => ({ ...outcome, amount: yuan(outcome.amountMinor) })) };
}

function normalize(record) {
  if (record.status === "snapshot_revoked" || !record.run) return null;
  const run = record.run;
  return {
    id: record.id, branchId: record.activeBranchId, version: record.version,
    title: run.title || demos[run.cardId]?.title || "发薪月演练",
    balance: yuan(run.balanceMinor), status: run.status,
    shortfall: run.shortfall ? run.shortfall.day + "应付 " + yuan(run.shortfall.dueMinor) + "，仍缺 " + yuan(run.shortfall.missingMinor) : "",
    next: run.nextChoice || null,
    items: (run.timeline || []).map((item) => ({
      id: item.id, day: item.day, description: item.choiceLabel || item.label,
      amount: item.outcome === "shortfall" ? "到期未付，未扣款" : yuan(item.deltaMinor),
    })),
    actions: (run.actions || []).map((action) => ({ id: action.eventId, title: action.title })),
  };
}

Page({
  data: { busy: false, error: "", demoId: "", demo: null, example: null,
    signedIn: false, cloud: null, preview: null },
  onLoad() { this.actionKeys = new Map(); },
  onShow() {
    resume(this);
    this.setData({ signedIn: Boolean(auth()), busy: false, preview: null, cloud: null });
    if (auth() && this.runId) this.reload();
  },
  onHide() {
    conceal(this);
    this.setData({ cloud: null, preview: null, error: "" });
  },
  changeDemo(event) {
    const id = event.currentTarget.dataset.id;
    if (!Object.prototype.hasOwnProperty.call(demos, id)) return;
    this.runId = null;
    this.setData({ demoId: id, demo: publicDemo(id), example: null, cloud: null, preview: null, error: "" });
  },
  selectExample(event) {
    const outcome = this.data.demo?.outcomes.find((item) => item.id === event.currentTarget.dataset.id);
    this.setData({ example: outcome || null });
  },
  login() { enter("/pages/login/index"); },
  keyFor(action) {
    if (!this.actionKeys.has(action)) this.actionKeys.set(action, getApp().api.newKey());
    return this.actionKeys.get(action);
  },
  updateCloud(result, isCurrent) {
    if (!isCurrent()) return;
    const cloud = normalize(result);
    this.setData({ cloud, preview: null, ...(cloud ? {} : { error: "来源授权已失效，可切回演练例子。" }) });
  },
  start() {
    const demo = this.data.demoId;
    if (!demo) return;
    return trigger(this, async (isCurrent) => {
      const action = "start:" + demo;
      const result = await getApp().api.post("/v1/game/runs", { demo_id: demo }, this.keyFor(action));
      if (!isCurrent()) return;
      this.actionKeys.delete(action);
      this.runId = result.id;
      this.updateCloud(result, isCurrent);
    });
  },
  reload() {
    return trigger(this, async (isCurrent) => {
      if (this.runId) this.updateCloud(await getApp().api.get("/v1/game/runs/" + this.runId), isCurrent);
    });
  },
  choose(event) {
    const cloud = this.data.cloud;
    if (!cloud?.next || !cloud?.next.options.some((item) => item.id === event.currentTarget.dataset.id)) return;
    const choice = event.currentTarget.dataset.id;
    return this.advance("choices", { node_id: cloud.next.id, option_id: choice });
  },
  rewind() { return this.advance("branches", { mode: "from_payday" }); },
  advance(route, fields) {
    return trigger(this, async (isCurrent) => {
      const cloud = this.data.cloud;
      if (!cloud) return;
      const action = route + ":" + cloud.id + ":" + cloud.version + ":" + JSON.stringify(fields);
      const response = await getApp().api.post("/v1/game/runs/" + cloud.id + "/" + route,
        { expected_version: cloud.version, branch_id: cloud.branchId, ...fields }, this.keyFor(action));
      this.actionKeys.delete(action);
      this.updateCloud(response, isCurrent);
    });
  },
  previewAction(event) {
    const { id, branchId, actions } = this.data.cloud || {};
    const eventId = event.currentTarget.dataset.id;
    if (!id || !actions?.some((item) => item.id === eventId)) return;
    return trigger(this, async (isCurrent) => {
      const api = getApp().api;
      const intention = await api.post("/v1/game/runs/" + id + "/bridge-intents", { branch_id: branchId, event_id: eventId });
      const data = await api.post("/v1/bridge-previews", intention, this.keyFor("preview:" + intention.sourceKey));
      if (isCurrent()) this.setData({ preview: { title: data.plan.description, amount: yuan(data.plan.amountMinor),
        available: yuan(data.facts.availableMinor), receipt: data.id } });
    });
  },
  closePreview() { this.setData({ preview: null }); },
});
