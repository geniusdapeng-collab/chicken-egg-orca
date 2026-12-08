const kinds = Object.freeze([
  { id: "expense", name: "支出" }, { id: "income", name: "收入" }, { id: "refund", name: "退款" },
  { id: "interest", name: "利息" }, { id: "dividend", name: "分红" },
]);
const limits = { image: 10_000_000, audio: 4_000_000 };
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const recordingOptions = { duration: 20_000, sampleRate: 16_000, numberOfChannels: 1, encodeBitRate: 48_000, format: "wav" };

function signature(bytes, position, label) {
  return position + label.length <= bytes.length &&
    [...label].every((letter, index) => bytes[position + index] === letter.charCodeAt(0));
}

function wavDuration(bytes) {
  if (bytes.length < 44 || !signature(bytes, 0, "RIFF") || !signature(bytes, 8, "WAVE")) return null;
  const view = new DataView(bytes.buffer);
  if (view.getUint32(4, true) + 8 !== bytes.length) return null;
  let byteRate = 0;
  let audioSize = 0;
  for (let cursor = 12; cursor + 8 <= bytes.length;) {
    const size = view.getUint32(cursor + 4, true);
    const start = cursor + 8;
    if (start + size + (size % 2) > bytes.length) return null;
    if (signature(bytes, cursor, "fmt ")) {
      if (byteRate || size < 16 || view.getUint16(start, true) !== 1 || view.getUint16(start + 14, true) !== 16) return null;
      const channels = view.getUint16(start + 2, true);
      const rate = view.getUint32(start + 4, true);
      if (channels < 1 || channels > 2 || rate < 8000 || rate > 48_000) return null;
      byteRate = rate * channels * 2;
      if (view.getUint32(start + 8, true) !== byteRate || view.getUint16(start + 12, true) !== channels * 2) return null;
    }
    if (signature(bytes, cursor, "data")) {
      if (audioSize) return null;
      audioSize = size;
    }
    cursor = start + size + (size % 2);
  }
  return byteRate && audioSize ? 1000 * audioSize / byteRate : null;
}

function mediaType(buffer, kind) {
  if (!Object.prototype.hasOwnProperty.call(limits, kind) || !(buffer instanceof ArrayBuffer) ||
      !buffer.byteLength || buffer.byteLength > limits[kind]) throw new Error("图片上限为 10 MB，录音上限为 4 MB");
  const bytes = new Uint8Array(buffer);
  if (kind === "audio") {
    const duration = wavDuration(bytes);
    if (!duration || duration > 20_000) throw new Error("需要不超过 20 秒的 16 位 PCM WAV。可以从聊天选 WAV，或手动填写。");
    return { mime: "audio/wav", duration };
  }
  if ([137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) return { mime: "image/png" };
  if (bytes[0] === 255 && bytes[1] === 216) return { mime: "image/jpeg" };
  if (signature(bytes, 0, "RIFF") && signature(bytes, 8, "WEBP")) return { mime: "image/webp" };
  throw new Error("请选择 JPG、PNG 或 WebP 图片，也可以手动填写。");
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunks = [];
  let part = "";
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const [a, b, c] = [bytes[offset], bytes[offset + 1], bytes[offset + 2]];
    part += alphabet[a >> 2] + alphabet[((a & 3) << 4) | ((b || 0) >> 4)] +
      (b === undefined ? "=" : alphabet[((b & 15) << 2) | ((c || 0) >> 6)]) + (c === undefined ? "=" : alphabet[c & 63]);
    if (part.length >= 8192) { chunks.push(part); part = ""; }
  }
  return chunks.join("") + part;
}

function localFile(appWx, path) {
  if (typeof path !== "string" || !path || typeof appWx.getFileSystemManager !== "function") {
    return Promise.reject(new Error("此设备无法读取选中的原件，请重新选取或手填。"));
  }
  return new Promise((resolve, reject) => appWx.getFileSystemManager().readFile({
    filePath: path, success: ({ data }) => resolve(data), fail: () => reject(new Error("原件已无法读取，请重新选取或手填。")),
  }));
}

function selectFile(appWx, kind) {
  const isPhoto = kind === "image";
  const picker = isPhoto ? appWx.chooseMedia : appWx.chooseMessageFile;
  if (typeof picker !== "function") return Promise.reject(new Error("此设备不支持该文件选择方式，可以继续手填。"));
  const options = isPhoto ? { count: 1, mediaType: ["image"], sourceType: ["album"], sizeType: ["original"] } : { count: 1, type: "file", extension: ["wav"] };
  return new Promise((resolve, reject) => picker.call(appWx, {
    ...options,
    success(result) {
      const file = result.tempFiles?.[0];
      const path = isPhoto ? file?.tempFilePath : file?.path;
      if (!path) return resolve(null);
      if (file.size > limits[kind]) return reject(new Error("图片上限为 10 MB，录音上限为 4 MB"));
      resolve(path);
    },
    fail(error) {
      if (/cancel/i.test(error?.errMsg || "")) return resolve(null);
      reject(new Error("无法打开所选文件。可以检查微信权限，或继续手填。"));
    },
  }));
}

const nativeRecorders = new WeakMap();
function startRecording(appWx, complete) {
  if (typeof appWx.getRecorderManager !== "function") throw new Error("此设备不能直接录音，请从聊天选 WAV 或手填。");
  const recorder = appWx.getRecorderManager();
  let state = nativeRecorders.get(recorder);
  if (!state) {
    state = { active: null };
    nativeRecorders.set(recorder, state);
    const finish = (error, path) => {
      const active = state.active;
      state.active = null;
      active?.complete?.(error, path);
    };
    recorder.onStop(({ tempFilePath }) => finish(null, tempFilePath));
    recorder.onError(() => finish(new Error("无法录音。请检查麦克风权限，或从聊天选 WAV。")));
  }
  if (state.active) throw new Error("正在结束前一段录音，请稍后重试。");
  const active = { complete };
  state.active = active;
  try { recorder.start({ ...recordingOptions }); }
  catch {
    state.active = null;
    throw new Error("无法录音。请检查麦克风权限，或从聊天选 WAV。");
  }
  const stop = () => {
    if (state.active !== active) return;
    try { recorder.stop(); }
    catch {
      state.active = null;
      active.complete?.(new Error("无法结束这段录音，可以重新录制或手填。"));
    }
  };
  return { stop, cancel() { active.complete = null; stop(); } };
}

function suggestedForm(candidate) {
  const amount = candidate?.amountMinor;
  return {
    description: typeof candidate?.description === "string" ? candidate.description.slice(0, 160) : "",
    amount: Number.isSafeInteger(amount) && amount > 0 ? Math.floor(amount / 100) + "." + String(amount % 100).padStart(2, "0") : "",
    date: /^\d{4}-\d{2}-\d{2}$/.test(candidate?.date || "") ? candidate.date : "",
    kindIndex: Math.max(0, kinds.findIndex(({ id }) => id === candidate?.kind)),
  };
}

function draftPayload(data, accounts) {
  const account = accounts[Number(data.accountIndex) - 1];
  const description = (data.description || "").trim();
  const date = data.date;
  const amount = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec((data.amount || "").trim());
  if (!account) throw new Error("请选择本次扣款或收入账户。");
  const kind = kinds[data.kindIndex]?.id;
  const value = amount ? Number(amount[1]) * 100 + Number((amount[2] ?? "").padEnd(2, "0")) : 0;
  if (!description || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !kind || value <= 0 || value > 100_000_000_000) {
    throw new Error("请完整核对事项、日期、收支类型和正数金额，金额最多两位小数。");
  }
  return { accountId: account.id, description, amountMinor: value, kind, date };
}

module.exports = { kinds, base64, mediaType, localFile, selectFile, startRecording, suggestedForm, draftPayload };
