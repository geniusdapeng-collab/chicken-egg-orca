const { auth, enter, resume, conceal, trigger } = require("../../lib/view");
const { kinds, base64, mediaType, localFile, selectFile, startRecording, suggestedForm, draftPayload } = require("../../lib/intake");

const chooseAccount = { id: "", name: "请选择" };
const emptyForm = () => ({ text: "", description: "", amount: "", date: "", kindIndex: 0, accountIndex: 0, hint: "", savedId: "",
  attachment: "", preview: "", consent: false, recording: false });

Page({
  data: { ...emptyForm(), kinds, accounts: [], accountOptions: [chooseAccount], busy: false, error: "", authenticated: false, preferences: null },
  onShow() {
    resume(this);
    this.setData({ authenticated: Boolean(auth()) });
    if (auth()) return this.load();
  },
  onHide() {
    conceal(this);
    this._recording?.cancel();
    this._recording = null;
    this._selection = null;
    this._draftOperation = null;
    this.setData({ ...emptyForm(), accounts: [], accountOptions: [chooseAccount], preferences: null, error: "", busy: false });
  },
  onUnload() { this.onHide(); },
  goLogin() { enter("/pages/login/index"); },
  goDraft() { if (this.data.savedId) enter("/pages/drill/index?type=draft&id=" + encodeURIComponent(this.data.savedId)); },
  load() {
    return trigger(this, async (isCurrent) => {
      const api = getApp().api;
      const home = await api.get("/v1/home");
      const accounts = (home.accounts || []).filter(({ analysisOnly, currency }) => !analysisOnly && currency === "CNY");
      if (isCurrent()) this.setData({ accounts, accountOptions: [chooseAccount, ...accounts], accountIndex: 0 });
      const preferences = await api.get("/v1/assistant/preferences");
      if (isCurrent()) this.setData({ preferences });
    });
  },
  inputField(event) {
    const field = event.currentTarget.dataset.field;
    if (["text", "description", "amount", "date", "accountIndex", "kindIndex"].includes(field)) this.setData({ [field]: event.detail.value });
  },
  setToday() { this.setData({ date: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10) }); },
  allowSingleFile(event) { this.setData({ consent: Boolean(this._selection && event.detail.value.includes("file")) }); },
  changeMediaPreference() {
    if (!this.data.preferences?.media) return;
    return trigger(this, async (isCurrent) => {
      const mediaConsent = this.data.preferences?.mediaConsent !== true;
      if (!mediaConsent) this.clearMedia();
      const updated = await getApp().api.put("/v1/assistant/preferences", { mediaConsent });
      if (isCurrent()) this.setData({ preferences: { ...this.data.preferences, ...updated }, consent: false });
    });
  },
  removeFile() { this.clearMedia(); },
  clearMedia() {
    this._selection = null;
    this.setData({ attachment: "", preview: "", consent: false });
  },
  chooseImage() { return this.pick("image"); },
  chooseWav() { return this.pick("audio"); },
  pick(kind) {
    if (this.data.recording || !this.data.preferences?.mediaConsent) return;
    return trigger(this, async (isCurrent) => {
      const path = await selectFile(wx, kind);
      if (path && isCurrent()) await this.prepareFile(path, kind, isCurrent);
    });
  },
  async prepareFile(path, kind, isCurrent) {
    const buffer = await localFile(wx, path);
    const type = mediaType(buffer, kind);
    if (!isCurrent()) return;
    this._selection = { path, kind, ...type, key: getApp().api.newKey() };
    this.setData({ attachment: kind === "image" ? "已选一张本地图片" : "已选录音 · " + (type.duration / 1000).toFixed(1) + " 秒",
      preview: kind === "image" ? path : "", consent: false, hint: "" });
  },
  startAudio() {
    if (this.data.recording || this.data.busy || !this.data.preferences?.mediaConsent) return;
    this.setData({ recording: true, error: "" });
    try {
      const recording = startRecording(wx, (error, path) => {
        if (this._hidden) return;
        this._recording = null;
        this.setData({ recording: false });
        if (error) return this.setData({ error: error.message });
        if (path) return trigger(this, (isCurrent) => this.prepareFile(path, "audio", isCurrent));
        this.setData({ error: "没有可读取的录音，请重新录制、从聊天选 WAV 或手填。" });
      });
      if (this.data.recording) this._recording = recording;
    } catch (error) { this.setData({ recording: false, error: error.message }); }
  },
  stopAudio() { this._recording?.stop(); },
  openPermissions() {
    if (typeof wx.openSetting === "function") wx.openSetting({ fail: () => this.setData({ error: "无法打开微信权限设置，仍可手填。" }) });
  },
  recognize() {
    return trigger(this, async (isCurrent) => {
      const file = this._selection;
      if (!this.data.preferences?.media || !this.data.preferences.mediaConsent || !file || !this.data.consent) {
        throw new Error("请先允许识别，并确认仅发送当前这份已遮挡的材料。");
      }
      const buffer = await localFile(wx, file.path);
      const type = mediaType(buffer, file.kind);
      if (!isCurrent() || this._selection !== file || !this.data.consent) return;
      const result = await getApp().api.post("/v1/intakes/media", {
        kind: file.kind, mime: type.mime, content: base64(buffer), shareWithProvider: true,
      }, file.key);
      if (!isCurrent()) return;
      if (!result.text) throw new Error("这份材料已识别。可以核对现有文字，或直接手填草稿。");
      this.clearMedia();
      this.setData({ text: result.text.slice(0, 2000), hint: "已填入识别文字。请核对后再提取草稿字段。" });
    });
  },
  extract() {
    return trigger(this, async (isCurrent) => {
      const text = this.data.text.trim();
      if (!text) throw new Error("请输入要提取的记账说明。");
      const result = await getApp().api.post("/v1/intakes", { text, type: "text" });
      if (!isCurrent()) return;
      this.setData(result.candidate ? { ...suggestedForm(result.candidate), hint: "请核对草稿字段并选择账户。" } :
        { hint: "没有提取到完整的记账信息，你可以手填草稿。" });
    });
  },
  saveDraft() {
    return trigger(this, async (isCurrent) => {
      const payload = draftPayload(this.data, this.data.accounts);
      const fingerprint = JSON.stringify(payload);
      const api = getApp().api;
      if (this._draftOperation?.fingerprint !== fingerprint) this._draftOperation = { fingerprint, key: api.newKey() };
      const result = await api.post("/v1/drafts", payload, this._draftOperation.key);
      if (!isCurrent()) return;
      this._draftOperation = null;
      this.clearMedia();
      this.setData({ ...emptyForm(), savedId: result.id, hint: "草稿已保存。实际金额需由本人在工作台核对后入账。" });
    });
  },
});
