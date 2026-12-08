import { createHash } from "node:crypto";
import { businessDate, check, localDay, minorAmount, requiredText, ServiceError } from "./error.mjs";
import { csvRows, statementByteLimit, statementPreview as legacyPreview } from "./intake.mjs";

const MAX_FILES_ROWS = 2500;
export const statementEnvelopeLimit = 4 * Math.ceil(statementByteLimit / 3) + 2_000;
const CSV = "chicken-egg-csv-v1";
const TSV = "chicken-egg-tsv-cn-v1";
const BOOKED = "chicken-egg-booked-json-v1";
const HEADER = {
  [CSV]: ["date", "amount", "kind", "description", "source_id"],
  [TSV]: ["日期", "金额", "类型", "说明", "凭证号"],
};

export const supportedStatementFormats = Object.freeze([CSV, TSV, BOOKED]);

function bookedKind(record) {
  const category = record.kind ?? (record.direction === "debit" ? "expense" : "income");
  const incoming = ["income", "refund", "interest", "dividend"];
  const outgoing = ["expense", "fee"];
  check((incoming.includes(category) && record.direction === "credit") ||
    (outgoing.includes(category) && record.direction === "debit"),
  422, "statement_kind_direction", "收付方向与交易类型不符");
  return category;
}

function postedTime(value, date) {
  if (value == null) return null;
  check(typeof value === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value),
    422, "invalid_posting_time", "实际到账时间须带时区");
  businessDate(value.slice(0, 10), "实际到账日期");
  const parsed = new Date(value);
  check(Number.isFinite(parsed.valueOf()) && localDay(parsed) === date,
    422, "invalid_posting_time", "实际到账时间与上海账务日不一致");
  return parsed.toISOString();
}

function receiptNumber(value, label) {
  if (value == null || value === "") return null;
  const reference = requiredText(value, label);
  check(!/[\u0000-\u001f\u007f]/.test(reference), 422, "invalid_statement_reference", "原机构编号不可含控制字符");
  return reference;
}

function detectFormat(value) {
  const initial = value.replace(/^\uFEFF/, "").trimStart();
  if (initial.startsWith("{")) return BOOKED;
  const firstLine = initial.split(/\r\n|\r|\n/u, 1)[0];
  check(firstLine.length <= 1024, 422, "unknown_statement_format", "表头无法识别，请选择已验证模板或手工录入");
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const [header] = csvRows(firstLine, delimiter);
  const match = delimiter === "\t" ? TSV : CSV;
  check(header?.fields.length === HEADER[match].length && HEADER[match].every((col, i) => header.fields[i].trim() === col),
    422, "unknown_statement_format", "表头无法识别，请选择已验证模板或手工录入");
  return match;
}

function readBooked(value) {
  try {
    return JSON.parse(value.replace(/^\uFEFF/, ""));
  } catch {
    throw new ServiceError(422, "invalid_statement_json", "账单不是有效的 JSON，未读取任何流水");
  }
}

function bookedRows(value) {
  const input = readBooked(value);
  check(input && typeof input === "object" && !Array.isArray(input) && input.schema === BOOKED,
    422, "unexpected_statement_schema", "账单没有匹配的格式版本");
  check(Array.isArray(input.transactions) && input.transactions.length > 0,
    422, "no_statement_rows", "账单没有可预览记录");
  check(input.transactions.length <= MAX_FILES_ROWS, 413, "too_many_rows", "一次最多预览 2,500 行");
  const rows = input.transactions.map((record, i) => {
    const line = i + 1;
    const id = `line-${line}`;
    try {
      check(record && typeof record === "object" && !Array.isArray(record), 422, "invalid_statement_record", "流水记录须为对象");
      const currency = record.currency;
      check(currency === "CNY", 422, "unsupported_statement_currency", "逐笔入账仅接收人民币");
      check(["settled", "pending", "rejected"].includes(record.status), 422, "invalid_statement_status", "账务状态不是明确的机构记录");
      const date = businessDate(record.posted_on, "记账日");
      const occurredAt = postedTime(record.posted_at, date);
      const kind = bookedKind(record);
      const description = requiredText(record.description, "说明");
      const categoryId = record.category_id == null || record.category_id === "" ? undefined : requiredText(record.category_id, "分类", 80);
      const amountMinor = minorAmount(record.amount_minor, "原账金额");
      const sourceKey = receiptNumber(record.receipt_id, "已结流水原机构编号");
      const originalSourceKey = receiptNumber(record.original_receipt_id, "原付款机构编号");
      const row = { id, line, date, occurredAt, kind, description, amountMinor, sourceKey, originalSourceKey,
        ...(categoryId && { categoryId }),
        evidence: { type: "statement", path: `transactions[${i}]`, state: record.status, currency } };
      if (record.status !== "settled") return { ...row, state: "needs-edit", reason: "机构记录尚未结算，核实实际到账后手工录入" };
      if (!sourceKey) return { ...row, state: "needs-edit", reason: "缺少机构流水编号，需要先核对是否已记账，再手工录入" };
      if (kind === "refund" && !originalSourceKey) return { ...row, state: "needs-edit", reason: "缺少原付款机构编号，请人工关联原流水" };
      if (kind === "refund" && originalSourceKey === sourceKey) {
        return { ...row, state: "invalid", reason: "退款与原付款需要不同的回执编号" };
      }
      return kind === "refund" ? { ...row, state: "needs-edit", reason: "确认原付款后才能选择此退款" } : { ...row, state: "ready" };
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      return { id, line, state: "invalid", reason: error.message, errorCode: error.code };
    }
  });
  return labelFileDuplicates(rows);
}

function completeFact(row, other) {
  const externalKind = other.kind === "yield" ? other.yieldComponent : other.kind;
  return row.kind === externalKind && row.date === other.date && row.amountMinor === other.amountMinor &&
    (row.kind !== "refund" || !!row.originalReceiptId && row.originalReceiptId === other.originalReceiptId);
}

function sameFileFact(a, b) {
  return a.kind === b.kind && a.date === b.date && a.amountMinor === b.amountMinor && a.originalSourceKey === b.originalSourceKey;
}

function labelFileDuplicates(rows) {
  const eligible = (row) => (row.state === "ready" ||
    (row.kind === "refund" && row.evidence?.state === "settled" && row.originalSourceKey && row.state === "needs-edit")) && row.sourceKey;
  const groups = new Map();
  for (const row of rows.filter(eligible)) {
    if (!groups.has(row.sourceKey)) groups.set(row.sourceKey, []);
    groups.get(row.sourceKey).push(row);
  }
  return rows.map((row) => {
    if (!eligible(row)) return row;
    const lineage = groups.get(row.sourceKey);
    const first = lineage[0];
    if (!lineage.every((item) => sameFileFact(first, item))) {
      return { ...row, state: "conflict", previousLine: first.line, reason: "同一机构流水编号的入账日、金额或收付类型互相冲突" };
    }
    if (first !== row) return { ...row, state: "duplicate", previousLine: first.line, reason: "同一账单内号码、日期、金额与方向一致" };
    return row;
  });
}

function summarize(rows) {
  // Keep the first format's published totals compatible. New states and document coverage are additive.
  const totals = { ready: 0, duplicate: 0, conflict: 0, invalid: 0, incomeMinor: 0, expenseMinor: 0 };
  const reconciliation = { matched: 0, needsEdit: 0, documentIncomeMinor: 0, documentExpenseMinor: 0, documentAmountsComplete: true };
  for (const row of rows) {
    if (row.state === "matched") reconciliation.matched += 1;
    else if (row.state === "needs-edit") reconciliation.needsEdit += 1;
    else totals[row.state] += 1;
    if (typeof row.amountMinor !== "number") {
      reconciliation.documentAmountsComplete = false;
      continue;
    }
    const outgoing = row.kind === "expense" || row.kind === "fee";
    reconciliation[outgoing ? "documentExpenseMinor" : "documentIncomeMinor"] += row.amountMinor;
    if (row.state === "ready") totals[outgoing ? "expenseMinor" : "incomeMinor"] += row.amountMinor;
  }
  return { totals, reconciliation };
}

export function statementText({ text, content }) {
  if (content === undefined) return text;
  check(text === undefined && typeof content === "string" && content.length <= 4 * Math.ceil(statementByteLimit / 3) &&
    content.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(content), 422, "invalid_statement_encoding", "请选择一份有效的账单文件");
  const bytes = Buffer.from(content, "base64");
  check(bytes.length <= statementByteLimit, 413, "statement_too_large", "单份账单上限为 25 MB");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ServiceError(422, "invalid_statement_encoding", "账单须为 UTF-8 编码，可重新导出或手工录入");
  }
}

export function statementPreview(value, formatId = "auto") {
  check(typeof value === "string", 422, "invalid_statement", "账单内容须为 UTF-8 文本");
  check(Buffer.byteLength(value) <= statementByteLimit,
    413, "statement_too_large", "单份账单上限为 25 MB");
  check(value.trim().length > 0, 422, "no_statement_rows", "账单没有可预览记录");
  const format = !formatId || formatId === "auto" ? detectFormat(value) : formatId;
  check(supportedStatementFormats.includes(format), 422, "unknown_statement_format", "请选择已验证的账单格式");
  if (format !== BOOKED) {
    const legacy = legacyPreview(value, format);
    const tagged = legacy.rows.map((row) => {
      if (row.state !== "invalid" && row.kind === "refund") {
        return { ...row, state: "needs-edit", reason: "本模板没有原付款编号，请手工关联原流水" };
      }
      return (row.state === "duplicate" || row.state === "conflict") && row.sourceKey ? { ...row, state: "ready", previousLine: undefined } : row;
    });
    // A legacy parser kept the first candidate ready when a same-file entry disagreed. Flag the whole group.
    const rows = labelFileDuplicates(tagged).map(({ previousLine, ...row }) => previousLine == null ? row : { ...row, previousLine });
    return { ...legacy, rows, ...summarize(rows) };
  }
  const rows = bookedRows(value);
  return { format, fingerprint: createHash("sha256").update(value, "utf8").digest("hex"), rows, ...summarize(rows) };
}

// Call with a server-authorized, single-account ledger scope. A match is informational and cannot post or change a draft.
export function matchStatementLedger(preview, confirmedTransactions) {
  const trusted = new Map(confirmedTransactions.filter((row) => row.sourceKey && row.id).map((row) => [row.sourceKey, row]));
  const rows = preview.rows.map((row) => {
    if (!row.sourceKey || !["ready", "needs-edit"].includes(row.state)) return row;
    if (row.state === "needs-edit" && (row.kind !== "refund" || !row.originalSourceKey || row.evidence?.state !== "settled")) return row;
    let candidate = row;
    if (row.kind === "refund") {
      const original = trusted.get(row.originalSourceKey);
      if (!original || original.kind !== "expense" || original.date > row.date || original.amountMinor < row.amountMinor) return row;
      candidate = { ...row, originalReceiptId: original.id, state: "ready", reason: undefined };
    }
    const imported = trusted.get(row.sourceKey);
    if (!imported) return candidate;
    if (completeFact(candidate, imported)) {
      return { ...candidate, state: "matched", receiptId: imported.id, reason: "该来源编号已核实入账，无需再次确认" };
    }
    return { ...candidate, state: "conflict", reason: "当前流水与原机构编号发现冲突，请勿重复入账" };
  });
  return { ...preview, rows, ...summarize(rows) };
}
