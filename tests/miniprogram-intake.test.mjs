import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createProduct } from "../src/product-server.mjs";

const require = createRequire(import.meta.url);
const kit = require("../miniprogram/lib/intake.js");
const { createApi } = require("../miniprogram/lib/api.js");

function pcmWav(seconds) {
  const length = Math.round(seconds * 32_000);
  const file = new ArrayBuffer(44 + length);
  const bytes = new Uint8Array(file);
  const data = new DataView(file);
  for (const [position, name] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
    bytes.set([...name].map((value) => value.charCodeAt(0)), position);
  }
  for (const [offset, value] of [[4, 36 + length], [16, 16], [24, 16000], [28, 32000], [40, length]]) data.setUint32(offset, value, true);
  for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) data.setUint16(offset, value, true);
  return file;
}

function loadPage(t, api, wx) {
  const previous = Object.fromEntries(["Page", "getApp", "wx"].map((key) => [key, globalThis[key]]));
  let definition;
  Object.assign(globalThis, { Page(value) { definition = value; }, getApp: () => ({ api }), wx });
  const name = require.resolve("../miniprogram/pages/intake/index.js");
  delete require.cache[name];
  require(name);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    delete require.cache[name];
  });
  return { ...definition, data: { ...definition.data }, setData(fields) { Object.assign(this.data, fields); } };
}

test("本地 WAV、尺寸、格式和 Base64 按真实文件字节核验", () => {
  const exactly = pcmWav(20);
  assert.deepEqual(kit.mediaType(exactly, "audio"), { mime: "audio/wav", duration: 20_000 });
  assert.throws(() => kit.mediaType(pcmWav(20.01), "audio"), /20 秒/u);
  const wrongFormat = pcmWav(0.5);
  new DataView(wrongFormat).setUint16(20, 3, true);
  assert.throws(() => kit.mediaType(wrongFormat, "audio"), /16 位/u);
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  assert.deepEqual(kit.mediaType(png, "image"), { mime: "image/png" });
  assert.throws(() => kit.mediaType(new ArrayBuffer(10_000_001), "image"), /10 MB/u);
  assert.throws(() => kit.mediaType(exactly, "image"), /JPG、PNG 或 WebP/u);
  assert.equal(kit.base64(png), Buffer.from(png).toString("base64"));
  assert.equal(kit.base64(exactly), Buffer.from(exactly).toString("base64"));
});

test("同一录音管理器使用短 WAV 参数，取消不会泄露结果，拒绝权限后可重试", () => {
  let onError, onStop;
  const recorder = {
    n: 0, onError(callback) { onError = callback; }, onStop(callback) { onStop = callback; },
    start(options) {
      ++this.n;
      assert.deepEqual(options, { duration: 20_000, sampleRate: 16_000, numberOfChannels: 1, encodeBitRate: 48_000, format: "wav" });
    },
    stop() { onStop({ tempFilePath: "wxfile://recorded.wav" }); },
  };
  const appWx = { getRecorderManager: () => recorder };
  const heard = [];
  const start = () => kit.startRecording(appWx, (error, path) => heard.push(error?.message || path));
  const first = start();
  assert.throws(start, /前一段录音/u);
  first.cancel();
  assert.deepEqual(heard, []);
  start();
  onError({ errMsg: "permission denied" });
  assert.match(heard[0], /麦克风权限/u);
  start().stop();
  assert.equal(heard[1], "wxfile://recorded.wav");
  assert.equal(recorder.n, 3);
});

test("截图、WAV 需独立选取和逐份同意，失败可原号重试", async (t) => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  const wave = pcmWav(1);
  const requests = [];
  let calls = 0;
  const api = {
    user: { id: "tester" }, newKey: () => "mini-key-" + (++calls),
    async get(path) {
      return path === "/v1/home" ? { accounts: [] } : { media: true, mediaConsent: false };
    },
    async put(path, body) { requests.push({ path, body }); return body; },
    async post(path, body, key) {
      requests.push({ path, body, key });
      if (requests.length === 2) throw Error("synthetic network failure");
      return { text: "识别到的合成文字" };
    },
  };
  const page = loadPage(t, api, {
    getFileSystemManager: () => ({ readFile({ filePath, success }) { success({ data: filePath.endsWith("wav") ? wave : png }); } }),
    chooseMedia({ sourceType, count, success }) { assert.deepEqual(sourceType, ["album"]); assert.equal(count, 1); success({ tempFiles: [{ tempFilePath: "wxfile://input.png" }] }); },
    chooseMessageFile({ extension, success }) { assert.deepEqual(extension, ["wav"]); success({ tempFiles: [{ path: "wxfile://input.wav" }] }); },
  });
  await page.onShow();
  await page.chooseImage();
  assert.equal(page.data.attachment, "");
  await page.changeMediaPreference();
  await page.chooseImage();
  assert.equal(page.data.preview, "wxfile://input.png");
  await page.recognize();
  assert.equal(requests.length, 1);
  page.allowSingleFile({ detail: { value: ["file"] } });
  await page.chooseWav();
  assert.equal(page.data.consent, false);
  assert.match(page.data.attachment, /1.0 秒/u);
  await page.recognize();
  assert.equal(requests.length, 1);
  page.allowSingleFile({ detail: { value: ["file"] } });
  await page.recognize();
  assert.match(page.data.error, /network failure/u);
  await page.recognize();
  assert.equal(requests.length, 3);
  assert.equal(requests[1].key, requests[2].key);
  assert.deepEqual(requests[1].body, { kind: "audio", mime: "audio/wav", content: Buffer.from(wave).toString("base64"), shareWithProvider: true });
  assert.deepEqual(requests.slice(1).map(({ path }) => path), ["/v1/intakes/media", "/v1/intakes/media"]);
  assert.equal(page.data.text, "识别到的合成文字");
  assert.equal(page.data.attachment, "");
  page.onHide();
  assert.equal(page.data.text, "");
  assert.equal(page._selection, null);
});

test("实际 HTTP 产品默认关闭识别，文字经编辑和账户选择只落草稿", async (t) => {
  const { server } = createProduct({ allowRegistration: true, clock: () => new Date("2026-12-01T04:30:00Z") });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const request = (options) => fetch(options.url, { method: options.method, headers: options.header,
    body: options.data ? JSON.stringify(options.data) : undefined }).then(async (response) => {
    options.success({ statusCode: response.status, cookies: response.headers.getSetCookie(), data: await response.json() });
  }).catch(options.fail);
  const api = createApi({ request }, "http://127.0.0.1:" + server.address().port);
  await api.login({ name: "测试", email: "intake@example.invalid", password: "test-password-long", adult: true }, true);
  await api.post("/v1/households", { householdName: "我的测试账本" });
  const account = await api.post("/v1/accounts", { name: "现金", currency: "CNY", openingMinor: 420000, asOf: "2026-12-01", kind: "cash" }, api.newKey());
  const page = loadPage(t, api, { chooseMedia() { throw Error("capture must stay disabled"); } });
  await page.onShow();
  assert.equal(page.data.preferences.media, false);
  assert.equal(page.data.accounts[0].id, account.id);
  page.setData({ text: "今天买菜花了 86.50 元" });
  await page.extract();
  assert.equal(page.data.amount, "86.50");
  assert.equal(page.data.date, "2026-12-01");
  await page.saveDraft();
  assert.match(page.data.error, /请选择/u);
  assert.equal((await api.get("/v1/drafts")).drafts.length, 0);
  page.setData({ accountIndex: "1", amount: "86.51", description: "按凭证核对后的事项" });
  const original = api.post;
  let previousKey;
  api.post = async (path, body, key) => {
    const answer = await original(path, body, key);
    if (path === "/v1/drafts" && !previousKey) { previousKey = key; throw Error("synthetic lost response"); }
    if (path === "/v1/drafts") assert.equal(key, previousKey);
    return answer;
  };
  await page.saveDraft();
  assert.match(page.data.error, /lost response/u);
  await page.saveDraft();
  assert.ok(page.data.savedId);
  const { drafts } = await api.get("/v1/drafts");
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].fields.amountMinor, 8651);
  assert.equal(drafts[0].fields.description, "按凭证核对后的事项");
  assert.equal((await api.get("/v1/transactions")).transactions.length, 0);
  assert.equal((await api.get("/v1/home")).totalAvailableMinor, 420000);
});
