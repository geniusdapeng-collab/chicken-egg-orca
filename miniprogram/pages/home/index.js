const { yuan, enter, auth, resume, conceal, trigger } = require("../../lib/view");

Page({
  data: { busy: false, error: "", user: "", loaded: false, needsHousehold: false, title: "", amount: "", due: "", asOf: "" },
  onShow() {
    resume(this);
    this.setData({ loaded: false, user: auth()?.name || "", error: "", busy: false, amount: "", due: "", asOf: "" });
    if (auth()) this.refresh();
  },
  onHide() { conceal(this); this.setData({ loaded: false, amount: "", due: "", asOf: "" }); },
  refresh() {
    return trigger(this, async (isCurrent) => {
      const home = await getApp().api.get("/v1/home");
      if (!isCurrent()) return;
      const due = (home.plans || []).filter((row) => row.mandatory && row.status === "scheduled" && row.remainingMinor > 0)
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      this.setData({
        loaded: true, needsHousehold: home.needsHousehold === true, title: home.household?.name || "",
        amount: yuan(home.totalAvailableMinor), asOf: (home.asOf || "").slice(0, 10),
        due: due ? due.date + " · " + due.description + " · " + yuan(due.remainingMinor) : "暂无已录的必付事项",
      });
    });
  },
  doLogin() { enter("/pages/login/index"); },
  intake() { enter("/pages/intake/index"); },
  play() { enter("/pages/game/index"); },
  shortcut(event) { enter("/pages/finance/index?view=" + event.currentTarget.dataset.view); },
  boot() {
    return trigger(this, async (isCurrent) => {
      await getApp().api.post("/v1/households", { householdName: "我的家庭账本" });
      if (!isCurrent()) return;
      this.setData({ needsHousehold: false, loaded: false, busy: false });
      return this.refresh();
    });
  },
  logout() {
    return trigger(this, async (isCurrent) => {
      await getApp().api.logout();
      if (!isCurrent()) return;
      this.setData({ user: "", loaded: false, title: "", amount: "", due: "", asOf: "" });
    });
  },
});
