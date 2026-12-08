import { createHash, randomUUID } from "node:crypto";

export class FinanceError extends Error {
  constructor(code, message, status = 422, details = {}) {
    super(message);
    this.name = "FinanceError";
    this.code = code;
    this.status = status;
    this.retryable = status === 429 || status === 503;
    this.details = details;
  }
}

export const fail = (code, message, status, details) => {
  throw new FinanceError(code, message, status, details);
};

export function text(value, label, max = 160) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    fail("invalid_field", `${label}不能为空或超过 ${max} 字符`);
  }
  return value.trim();
}

export const id = () => randomUUID();
export const opaque = (value) => text(value, "编号", 160);
export const optionalText = (value, label, max) => value == null || value === "" ? null : text(value, label, max);

export function amount(value, { signed = false, nonzero = false } = {}) {
  if (!Number.isSafeInteger(value) || (!signed && value < 0) || (nonzero && value === 0)) {
    fail("invalid_amount", "请输入有效的人民币整数分");
  }
  return value === 0 ? 0 : value;
}

export function add(...values) {
  const sum = values.reduce((result, value) => result + BigInt(value), 0n);
  if (sum < BigInt(Number.MIN_SAFE_INTEGER) || sum > BigInt(Number.MAX_SAFE_INTEGER)) {
    fail("amount_overflow", "金额超出可逐分核对的范围");
  }
  return Number(sum);
}

export function businessDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) || value < "1900-01-01" || value > "9999-12-31") {
    fail("invalid_date", "日期须为 YYYY-MM-DD");
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    fail("invalid_date", "日期不存在");
  }
  return value;
}

export function advance(date, days) {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

const formatDate = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Asia/Shanghai" });
export function today(now) {
  const entries = Object.fromEntries(formatDate.formatToParts(now).map(({type, value}) => [type, value]));
  return `${entries.year.padStart(4, "0")}-${entries.month}-${entries.day}`;
}

export function instant(value) {
  if (typeof value !== "string" || !/(Z|[+\-]\d\d:\d\d)$/.test(value) || Number.isNaN(Date.parse(value))) {
    fail("invalid_instant", "时刻须为带时区的日期时间");
  }
  return new Date(value).toISOString();
}

export function versioned(entity, expected) {
  if (expected != null && entity.version !== expected) {
    fail("stale_version", "记录已更新，请重新核对", 409, { currentVersion: entity.version });
  }
}

export function entity(list, entityId) {
  const item = list.find((entry) => entry.id === entityId);
  if (!item) fail("not_found", "没有可见的记录", 404);
  return item;
}

export function useCurrency(currency = "CNY") {
  if (currency !== "CNY") fail("unsupported_currency", "逐分账本仅核对人民币账户");
  return currency;
}

export function listOf(value, maximum = 100) {
  if (!Array.isArray(value) || value.length > maximum) fail("invalid_list", `最多处理 ${maximum} 项`);
  return value;
}

export function digest(value) {
  const canonical = (item) => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.keys(item).sort().filter((key) => item[key] !== undefined).map((key) => [key, canonical(item[key])]));
    }
    return item;
  };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

// Store references only. The caller resolves the reference from current permissions on every replay.
export function keyOnce(state, actor, action, key, fields, apply, required = true) {
  if (key == null && !required) return apply();
  key = text(key, "重试键", 160);
  const hash = digest(fields);
  const previous = state.requests.find((row) => row.actor === actor && row.action === action && row.key === key);
  if (previous) {
    if (previous.hash !== hash) fail("idempotency_conflict", "相同重试键对应了其他内容", 409);
    return previous.reference;
  }
  const reference = apply();
  state.requests.push({ actor, action, key, hash, reference });
  return reference;
}
