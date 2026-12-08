import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { check, ServiceError } from "./error.mjs";
import { statementByteLimit } from "./intake.mjs";

const metadataNamespace = "private-artifact-metadata";
const payloadNamespace = "private-artifact-payloads";
const indexNamespace = "private-artifact-index";
const dayMs = 86_400_000;
const maxBytesByKind = { image: 10_000_000, audio: 4_000_000, statement: statementByteLimit };
const images = new Map([
  ["image/png", { extension: "png", valid: (bytes) => bytes.length > 24 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) && bytes.toString("ascii", 12, 16) === "IHDR" }],
  ["image/jpeg", { extension: "jpg", valid: (bytes) => bytes.length > 3 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff }],
  ["image/webp", { extension: "webp", valid: (bytes) => bytes.length > 16 &&
    bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" }],
]);
const statementExtensions = new Map([
  ["text/csv", "csv"], ["text/tab-separated-values", "tsv"], ["application/json", "json"], ["text/plain", "txt"],
]);
const ids = /^[A-Za-z0-9_-]{1,120}$/;
const versions = /^[A-Za-z0-9_.-]{1,80}$/;
const requestKeys = /^[A-Za-z0-9:_-]{8,120}$/;
const uploadFields = ["kind", "mime", "content", "formatVersion", "accountId", "consent", "retentionDays"];
const downloadToken = /^(\d{1,16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

function actorId(value) {
  check(typeof value === "string" && ids.test(value), 401, "login_required", "请进入本人空间");
  return value;
}

function wavDuration(bytes) {
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WAVE" || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;
  let bytesPerSecond;
  let frameBytes;
  let dataLength;
  let cursor = 12;
  while (cursor + 8 <= bytes.length) {
    const tag = bytes.toString("ascii", cursor, cursor + 4);
    const size = bytes.readUInt32LE(cursor + 4);
    const offset = cursor + 8;
    cursor = offset + size + (size % 2);
    if (cursor > bytes.length) return null;
    if (tag === "fmt ") {
      if (bytesPerSecond || size < 16 || bytes.readUInt16LE(offset) !== 1 || bytes.readUInt16LE(offset + 14) !== 16) return null;
      const channels = bytes.readUInt16LE(offset + 2);
      const sampleRate = bytes.readUInt32LE(offset + 4);
      if ((channels !== 1 && channels !== 2) || sampleRate < 8_000 || sampleRate > 48_000) return null;
      frameBytes = channels * 2;
      bytesPerSecond = frameBytes * sampleRate;
      if (bytes.readUInt16LE(offset + 12) !== frameBytes || bytes.readUInt32LE(offset + 8) !== bytesPerSecond) return null;
    }
    if (tag === "data") {
      if (dataLength !== undefined) return null;
      dataLength = size;
    }
  }
  return cursor === bytes.length && bytesPerSecond && dataLength && dataLength % frameBytes === 0 ?
    dataLength * 1_000 / bytesPerSecond : null;
}

function validateUpload(value) {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((key) => uploadFields.includes(key)), 422, "artifact_fields", "请选择凭证和原件保存选项");
  const { kind, mime, content, consent, accountId = null, formatVersion = "raw-v1" } = value;
  check(consent === true, 403, "artifact_consent_required", "保存私有原件需要你的明确同意");
  check(typeof kind === "string" && Object.hasOwn(maxBytesByKind, kind), 422, "artifact_kind", "请选择截图、录音或账单");
  check((accountId === null || typeof accountId === "string" && ids.test(accountId)) &&
    typeof formatVersion === "string" && versions.test(formatVersion), 422, "artifact_scope", "账户或原件格式版本无效");
  const retentionDays = value.retentionDays ?? (kind === "statement" ? null : 7);
  check(Number.isSafeInteger(retentionDays) && retentionDays >= 1 && retentionDays <= (kind === "statement" ? 30 : 7),
    422, "artifact_retention", kind === "statement" ? "请为账单原件选择 1 至 30 天的留存期" : "截图和录音最多留存 7 天");
  const maxBytes = maxBytesByKind[kind];
  check(typeof content === "string" && content.length > 0 && content.length % 4 === 0,
    422, "artifact_encoding", "无法读取原件编码");
  check(content.length <= 4 * Math.ceil(maxBytes / 3), 413, "artifact_too_large", "原件超过允许的大小");
  check(/^[A-Za-z0-9+/]+={0,2}$/u.test(content), 422, "artifact_encoding", "无法读取原件编码");
  const bytes = Buffer.from(content, "base64");
  check(bytes.length <= maxBytes, 413, "artifact_too_large", "原件超过允许的大小");
  let extension;
  if (kind === "image") {
    const image = images.get(mime);
    check(image?.valid(bytes), 422, "artifact_image", "请选择有效的 PNG、JPEG 或 WebP 截图");
    extension = image.extension;
  } else if (kind === "audio") {
    const duration = mime === "audio/wav" && wavDuration(bytes);
    check(duration > 0 && duration <= 20_000, 422, "artifact_audio", "请上传不超过 20 秒的 PCM WAV 录音");
    extension = "wav";
  } else {
    extension = statementExtensions.get(mime);
    check(extension, 422, "artifact_statement", "请选择 CSV、TSV、JSON 或文本账单");
    try {
      check(new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim(), 422, "artifact_statement", "账单内容为空");
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(422, "artifact_encoding", "账单须为 UTF-8 编码");
    }
  }
  return { bytes, kind, mime, extension, accountId, formatVersion, retentionDays };
}

function additionalData(actor, row) {
  return Buffer.from(JSON.stringify([actor, row.id, row.kind, row.mime, row.extension, row.accountId, row.formatVersion,
    row.byteLength, row.createdAt, row.expiresAt]));
}

function publicMetadata(row, now) {
  if (row.state !== "available") return { id: row.id, kind: row.kind, state: row.state, endedAt: row.endedAt };
  if (row.expiresAt <= now) return { id: row.id, kind: row.kind, state: "expired", endedAt: row.expiresAt };
  const { id, kind, mime, accountId, formatVersion, byteLength, state, createdAt, expiresAt } = row;
  return { id, kind, mime, accountId, formatVersion, byteLength, state, createdAt, expiresAt };
}

export function createArtifacts({ store, encryptionKey, clock = () => new Date(), authorize,
  downloadMs = 5 * 60_000, maxOwnerBytes = 100_000_000, maxOwnerItems = 100 }) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw new TypeError("凭证加密密钥须为 32 字节");
  if (!Number.isSafeInteger(downloadMs) || downloadMs < 1 || downloadMs > 600_000 ||
      !Number.isSafeInteger(maxOwnerBytes) || maxOwnerBytes < 1 ||
      !Number.isSafeInteger(maxOwnerItems) || maxOwnerItems < 1) throw new TypeError("凭证留存限制无效");
  const derive = (label) => createHmac("sha256", encryptionKey).update("private-artifacts/v1/" + label).digest();
  const contentKey = derive("content");
  const digestKey = derive("fingerprint");
  const tokenKey = derive("download");

  function ensureScope(actor, row, purpose) {
    if (row.accountId === null || row.accountId === undefined) return;
    check(authorize?.(actor, { accountId: row.accountId, purpose }) === true,
      404, "artifact_not_found", "找不到当前可访问的原件");
  }

  function get(actor, id) {
    const row = typeof id === "string" && ids.test(id) ? store.get(metadataNamespace, actor, id) : null;
    check(row, 404, "artifact_not_found", "找不到当前可访问的原件");
    return row;
  }

  function available(actor, id, purpose, now) {
    const row = get(actor, id);
    ensureScope(actor, row, purpose);
    check(row.state === "available" && row.expiresAt > now, 410, "artifact_gone", "原件已删除或过期，已记账回执继续留存");
    return row;
  }

  function seal(actor, row, bytes) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", contentKey, nonce, { authTagLength: 16 });
    cipher.setAAD(additionalData(actor, row));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return { ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
  }

  function open(actor, row, now) {
    const stored = store.get(payloadNamespace, actor, row.id);
    check(stored, 503, "artifact_unavailable", "原件暂时无法读取，请保留原编号");
    try {
      const decipher = createDecipheriv("aes-256-gcm", contentKey, Buffer.from(stored.nonce, "base64"), { authTagLength: 16 });
      decipher.setAAD(additionalData(actor, row));
      decipher.setAuthTag(Buffer.from(stored.tag, "base64"));
      const bytes = Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, "base64")), decipher.final()]);
      if (bytes.length !== row.byteLength) throw new Error("artifact_length_mismatch");
      return { artifact: publicMetadata(row, now), bytes, filename: `receipt.${row.extension}` };
    } catch {
      throw new ServiceError(503, "artifact_unavailable", "原件暂时无法读取，请保留原编号");
    }
  }

  function end(actor, row, state, now) {
    if (row.state !== "available") return publicMetadata(row, now);
    store.remove(payloadNamespace, actor, row.id);
    if (store.get(indexNamespace, actor, row.fingerprint)?.id === row.id) store.remove(indexNamespace, actor, row.fingerprint);
    const receipt = { id: row.id, kind: row.kind, state, endedAt: state === "expired" ? row.expiresAt : now };
    store.put(metadataNamespace, actor, row.id, receipt);
    return receipt;
  }

  function signature(actor, id, expires, nonce) {
    return createHmac("sha256", tokenKey).update(JSON.stringify([actor, id, expires, nonce])).digest();
  }

  return {
    create(actor, fields, key) {
      const who = actorId(actor);
      check(typeof key === "string" && requestKeys.test(key), 422, "invalid_idempotency_key", "请保留原操作编号后重试");
      const source = validateUpload(fields);
      ensureScope(who, source, "intake");
      const { bytes, kind, mime, extension, accountId, formatVersion, retentionDays } = source;
      const fingerprint = createHmac("sha256", digestKey).update(JSON.stringify([who, kind, formatVersion]) + "\n").update(bytes).digest("hex");
      const id = store.once(who, "artifact-upload:" + key, { fingerprint, mime, accountId, retentionDays }, () => {
        const point = clock();
        const createdAt = point.toISOString();
        const old = store.get(indexNamespace, who, fingerprint);
        if (old) {
          const row = get(who, old.id);
          if (row.state === "available" && row.expiresAt > createdAt) {
            check(row.accountId === accountId && row.mime === mime, 409, "artifact_scope_conflict", "相同原件已有不同的账户或格式，请先检查原留存设置");
            check(row.retentionDays === retentionDays, 409, "artifact_retention_conflict", "相同原件已按原期限保存，如需调整请先清除原件");
            return row.id;
          }
        }
        const candidates = store.list(metadataNamespace, who).filter(({ state }) => state === "available");
        const active = candidates.filter((row) => row.expiresAt > createdAt);
        check(active.length < maxOwnerItems && active.reduce((total, row) => total + row.byteLength, bytes.length) <= maxOwnerBytes,
          429, "artifact_quota", "已到私有原件留存上限，可提前删除后重试");
        for (const row of candidates) {
          if (row.expiresAt <= createdAt) end(who, row, "expired", createdAt);
        }
        const row = { id: randomUUID(), kind, mime, extension, accountId, formatVersion, fingerprint, byteLength: bytes.length, retentionDays,
          state: "available", createdAt, expiresAt: new Date(point.valueOf() + retentionDays * dayMs).toISOString() };
        store.put(payloadNamespace, who, row.id, seal(who, row, bytes));
        store.put(metadataNamespace, who, row.id, row);
        store.put(indexNamespace, who, fingerprint, { id: row.id });
        return row.id;
      });
      return publicMetadata(get(who, id), clock().toISOString());
    },

    metadata(actor, id) {
      const who = actorId(actor);
      const row = get(who, id);
      ensureScope(who, row, "metadata");
      return publicMetadata(row, clock().toISOString());
    },

    list(actor) {
      const who = actorId(actor);
      const now = clock().toISOString();
      return store.list(metadataNamespace, who)
        .filter((row) => row.state === "available" && row.expiresAt > now &&
          (row.accountId === null || authorize?.(who, { accountId: row.accountId, purpose: "metadata" }) === true))
        .map((row) => publicMetadata(row, now));
    },

    readForIntake(actor, id) {
      const who = actorId(actor);
      return store.transaction(() => {
        const now = clock().toISOString();
        return open(who, available(who, id, "intake", now), now);
      });
    },

    issueDownload(actor, id) {
      const who = actorId(actor);
      const point = clock();
      const row = available(who, id, "download", point.toISOString());
      const expires = Math.min(Date.parse(row.expiresAt), point.valueOf() + downloadMs);
      const nonce = randomBytes(16).toString("base64url");
      return { token: `${expires}.${nonce}.${signature(who, id, expires, nonce).toString("base64url")}`,
        expiresAt: new Date(expires).toISOString() };
    },

    download(actor, id, token) {
      const who = actorId(actor);
      return store.transaction(() => {
        const point = clock();
        const now = point.toISOString();
        const row = available(who, id, "download", now);
        const match = typeof token === "string" && downloadToken.exec(token);
        check(match, 403, "artifact_download_token", "请重新取得本人下载凭证");
        const [, expiry, nonce, proof] = match;
        const expires = Number(expiry);
        const supplied = Buffer.from(proof, "base64url");
        check(Number.isSafeInteger(expires) && expires > point.valueOf() && expires <= Date.parse(row.expiresAt) &&
          supplied.toString("base64url") === proof && timingSafeEqual(signature(who, id, expires, nonce), supplied),
        403, "artifact_download_token", "请重新取得本人下载凭证");
        return open(who, row, now);
      });
    },

    erase(actor, id) {
      const who = actorId(actor);
      return store.transaction(() => end(who, get(who, id), "erased", clock().toISOString()));
    },

    eraseAll(actor, kind) {
      const who = actorId(actor);
      check(kind === undefined || typeof kind === "string" && Object.hasOwn(maxBytesByKind, kind),
        422, "artifact_kind", "请选择要删除的原件类型");
      return store.transaction(() => {
        const now = clock().toISOString();
        return store.list(metadataNamespace, who).filter((row) => row.state === "available" && (!kind || row.kind === kind))
          .map((row) => end(who, row, "erased", now));
      });
    },

    sweepExpired({ limit = 200 } = {}) {
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 1_000,
        422, "artifact_sweep_limit", "请按批次处理过期原件");
      const now = clock().toISOString();
      let expired = 0;
      for (const actor of store.owners(metadataNamespace)) {
        expired += store.transaction(() => {
          const rows = store.list(metadataNamespace, actor).filter((row) => row.state === "available" && row.expiresAt <= now)
            .slice(0, limit - expired);
          for (const row of rows) end(actor, row, "expired", now);
          return rows.length;
        });
        if (expired >= limit) break;
      }
      return { expired };
    },
  };
}
