import { randomUUID } from "node:crypto";
import { check, localDay, requiredText, ServiceError } from "./error.mjs";
import { interpretText } from "./intake.mjs";

export const mediaLimit = 10_500_000;
const images = {
  "image/png": { ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) },
  "image/jpeg": { ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/webp": { ext: "webp", test: (b) => b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
};

function wavDuration(buffer) {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" ||
      buffer.toString("ascii", 8, 12) !== "WAVE" || buffer.readUInt32LE(4) + 8 !== buffer.length) return null;
  let bytesPerSecond;
  let samples;
  for (let cursor = 12; cursor + 8 <= buffer.length;) {
    const kind = buffer.toString("ascii", cursor, cursor + 4);
    const size = buffer.readUInt32LE(cursor + 4);
    const offset = cursor + 8;
    if (offset + size > buffer.length) return null;
    if (kind === "fmt " && size >= 16) {
      if (bytesPerSecond || buffer.readUInt16LE(offset) !== 1 || buffer.readUInt16LE(offset + 14) !== 16) return null;
      const channels = buffer.readUInt16LE(offset + 2);
      const rate = buffer.readUInt32LE(offset + 4);
      if (channels < 1 || channels > 2 || rate < 8_000 || rate > 48_000) return null;
      bytesPerSecond = channels * rate * 2;
      if (buffer.readUInt32LE(offset + 8) !== bytesPerSecond) return null;
    }
    if (kind === "data") {
      if (samples) return null;
      samples = size;
    }
    cursor = offset + size + (size % 2);
  }
  return bytesPerSecond && samples ? 1000 * samples / bytesPerSecond : null;
}

function checkedMedia({ kind, mime, content }) {
  check(typeof content === "string" && content.length <= Math.ceil(mediaLimit * 4 / 3) + 4 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(content) && content.length % 4 === 0,
  413, "invalid_media", "文件过大或无法读取");
  const bytes = Buffer.from(content, "base64");
  check(bytes.length <= (kind === "image" ? 10_000_000 : 4_000_000),
    413, "media_limit", "图片上限 10 MB，录音上限 4 MB");
  if (kind === "image") {
    const format = Object.hasOwn(images, mime) ? images[mime] : null;
    check(format?.test(bytes), 422, "unsupported_image", "请选择有效的 PNG、JPEG 或 WebP 截图");
    return { bytes, filename: "receipt." + format.ext, mime };
  }
  const duration = wavDuration(bytes);
  check(kind === "audio" && mime === "audio/wav" && duration && duration <= 20_000,
    422, "unsupported_audio", "请选择不超过 20 秒的 PCM WAV 录音");
  return { bytes, filename: "voice.wav", mime };
}

export function createAssistant(store, {
  apiKey, request = fetch, clock = () => new Date(), limitPerDay = 6,
} = {}) {
  function reserve(actor, purpose, id, key) {
    return store.once(actor, "model:" + key, { purpose, id }, () => {
      const slot = localDay(clock());
      const limit = store.get("ai-limits", actor, slot)?.count ?? 0;
      check(limit < limitPerDay, 429, "recognition_allowance", "今天的识别额度已用完，仍可手动记账");
      store.put("ai-limits", actor, slot, { count: limit + 1 });
      const attempt = { id: randomUUID(), day: slot, purpose, state: "reserved" };
      return store.put("ai-attempts", actor, attempt.id, attempt);
    });
  }

  function finish(actor, attempt, fields) {
    store.put("ai-attempts", actor, attempt.id, { ...attempt, ...fields });
  }

  return {
    info: () => ({ media: !!apiKey, deterministic: true }),
    preferences(actor) {
      return { roleVoices: true, mediaConsent: false, ...store.get("assistant-prefs", actor, "prefs") };
    },
    update(actor, { roleVoices, mediaConsent }) {
      return store.transaction(() => {
        const prior = this.preferences(actor);
        for (const value of [roleVoices, mediaConsent]) {
          check(value == null || typeof value === "boolean", 422, "invalid_preference", "设置值应为布尔值");
        }
        return store.put("assistant-prefs", actor, "prefs", {
          roleVoices: roleVoices ?? prior.roleVoices, mediaConsent: mediaConsent ?? prior.mediaConsent,
          updatedAt: clock().toISOString(),
        });
      });
    },
    interpret: (query, now = clock()) => interpretText(query, now),
    memory(actor) { return store.list("memory", actor); },
    readMemory(actor, id) {
      const row = store.get("memory", actor, id);
      check(row, 404, "memory_not_found", "未找到该偏好");
      return { ...row, version: row.version ?? 1 };
    },
    remember(actor, { name, value }, key) {
      const fields = { name: requiredText(name, "偏好名称", 64), value: requiredText(value, "偏好内容", 240) };
      const saved = store.once(actor, "memory:" + key, fields, () => {
        const row = { id: randomUUID(), ...fields, version: 1, createdAt: clock().toISOString() };
        store.put("memory", actor, row.id, row);
        return row.id;
      });
      return this.readMemory(actor, typeof saved === "string" ? saved : saved.id);
    },
    updateMemory(actor, id, { name, value, version }, key) {
      const fields = { name: requiredText(name, "偏好名称", 64), value: requiredText(value, "偏好内容", 240), version };
      store.once(actor, "edit-memory:" + key, { id, ...fields }, () => {
        const row = this.readMemory(actor, id);
        check(row.version === version, 409, "stale_version", "偏好已改过，请刷新后重新核对");
        store.put("memory", actor, id, { ...row, ...fields, version: version + 1, updatedAt: clock().toISOString() });
        return id;
      });
      return this.readMemory(actor, id);
    },
    forget(actor, id) {
      return store.transaction(() => {
        if (!store.remove("memory", actor, id)) throw new ServiceError(404, "memory_not_found", "未找到该偏好");
        store.scrubLegacyMemoryResponses(actor);
        return { removed: true };
      });
    },

    async recognize(actor, fields, key) {
      check(!!apiKey, 503, "recognition_disabled", "本环境未启用外部识别，请手动录入");
      check(this.preferences(actor).mediaConsent && fields.shareWithProvider === true,
        403, "recognition_consent_required", "请先确认仅将这份经遮挡的材料交给识别服务");
      const checked = checkedMedia(fields);
      const { kind } = fields;
      const identity = (await import("node:crypto")).createHash("sha256").update(checked.bytes).digest("hex");
      const attempt = reserve(actor, kind, identity, key);
      const claim = store.transaction(() => {
        const current = store.get("ai-attempts", actor, attempt.id);
        if (current?.state === "complete") return current;
        check(current?.state === "reserved", 409, "recognition_check_needed", "识别已受理，请查原编号或改用手动输入");
        return store.put("ai-attempts", actor, attempt.id, { ...current, state: "sent" });
      });
      if (claim.state === "complete") return claim.result;
      const form = new FormData();
      form.append("file", new Blob([checked.bytes], { type: checked.mime }), checked.filename);
      if (kind === "image") form.append("purpose", "text_recognition");
      let response;
      try {
        response = await request("https://api.deepseek.com/v1/tools/" + (kind === "image" ? "ocr" : "asr"), {
          method: "POST", headers: { Authorization: "Bearer " + apiKey }, body: form, redirect: "error",
          signal: AbortSignal.timeout(14_000),
        });
        check(response.ok, response.status === 429 ? 429 : 503, "recognition_provider", "识别未返回可用结果，仍可手填");
        const report = await response.json();
        const text = kind === "image" ? report.pages?.map(({ text: line }) => line).join("\n") : report.text;
        const result = { id: attempt.id, text: requiredText(text, "识别结果", 12_000), state: "needs_review", provider: "DeepSeek" };
        // A second request does not re-send the image. Only the receipt is kept, not private recognized content.
        finish(actor, attempt, { state: "complete", result: { id: attempt.id, state: "reviewed_on_device", text: null,
          provider: "DeepSeek" }, providerReceipt: report.id ?? report.request_id });
        return result;
      } catch (error) {
        finish(actor, attempt, { state: "needs_reconciliation", upstreamStatus: response?.status ?? null });
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(503, "recognition_incomplete", "识别暂不可用，请保留原编号或手填");
      }
    },
  };
}
