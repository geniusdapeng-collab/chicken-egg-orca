const { trigger } = require("../../lib/view");

Page({
  data: { busy: false, error: "", isNew: false, adult: false, passwordInput: "", origin: "" },
  onLoad() { this.setData({ origin: getApp().api.origin }); },
  changeMode() { this.setData({ isNew: !this.data.isNew, adult: false, error: "", passwordInput: "" }); },
  consent(event) { this.setData({ adult: event.detail.value.includes("adult") }); },
  submit(event) {
    return trigger(this, async () => {
      const fields = event.detail.value;
      if (!fields.email || !fields.password) throw new Error("请填写邮箱和密码");
      const form = { email: fields.email.trim(), password: fields.password };
      if (this.data.isNew) {
        if (!fields.name?.trim() || !this.data.adult) throw new Error("请填写昵称并确认已成年");
        form.name = fields.name.trim();
        form.adult = true;
      }
      this.setData({ passwordInput: "" });
      await getApp().api.login(form, this.data.isNew);
      wx.navigateBack();
    });
  },
});
