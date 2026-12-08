export class ServiceError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function check(condition, status, code, message) {
  if (!condition) throw new ServiceError(status, code, message);
}

export function requiredText(value, name, limit = 160) {
  check(typeof value === "string" && value.trim().length > 0 && value.trim().length <= limit,
    422, "invalid_field", `${name} 需要 1–${limit} 个字符`);
  return value.trim();
}

export function minorAmount(value, name, { zero = false } = {}) {
  check(Number.isSafeInteger(value) && value >= (zero ? 0 : 1) && value <= 100_000_000_000,
    422, "invalid_amount", `${name} 需要使用合法的整数分`);
  return value;
}

export function businessDate(value, name = "日期") {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value) : null;
  check(date && Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value &&
    value >= "1900-01-01" && value <= "2199-12-31", 422, "invalid_date", `${name}格式无效`);
  return value;
}

export function localDay(value = new Date(), timeZone = "Asia/Shanghai") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
