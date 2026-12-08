import { createHash } from "node:crypto";
import { businessDate, check, minorAmount, requiredText, localDay, ServiceError } from "./error.mjs";

const kindMap = new Map(Object.entries({
  expense: "expense", income: "income", interest: "interest", dividend: "dividend",
  refund: "refund", 支出: "expense", 收入: "income", 利息: "interest", 分红: "dividend", 退款: "refund",
}));

export function yuanMinor(value) {
  check(typeof value === "string" && /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value.trim()),
    422, "invalid_money", "请输入精确到分的人民币金额");
  const [yuan, cents = ""] = value.trim().split(".");
  return minorAmount(Number(yuan) * 100 + Number(cents.padEnd(2, "0")), "金额");
}

export const statementByteLimit = 25_000_000;

export function csvRows(value, separator = ",") {
  check(typeof value === "string" && Buffer.byteLength(value) <= statementByteLimit,
    413, "statement_too_large", "单份账单上限为 25 MB");
  const text = value.replace(/^\uFEFF/, "");
  const records = [];
  let fields = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;
  let line = 1;
  let startLine = 1;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        i += 1;
        field += '"';
      } else if (char === '"') {
        quoted = false;
        afterQuote = true;
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
    } else if (char === separator || char === "\n" || char === "\r") {
      fields.push(field);
      field = "";
      afterQuote = false;
      if (char !== separator) {
        if (char === "\r" && text[i + 1] === "\n") i += 1;
        if (fields.some((item) => item !== "")) {
          check(records.length < 2501, 413, "too_many_rows", "一次最多预览 2,500 行");
          records.push({ line: startLine, fields });
        }
        line += 1;
        startLine = line;
        fields = [];
      }
    } else if (char === '"' && !field && !afterQuote) {
      quoted = true;
    } else {
      check(!afterQuote && char !== '"', 422, "invalid_csv_quote", `第 ${line} 行的引号格式无效`);
      field += char;
    }
  }
  check(!quoted, 422, "unclosed_csv_quote", `第 ${startLine} 行的引号未闭合`);
  if (field || fields.length) {
    fields.push(field);
    records.push({ line: startLine, fields });
  }
  check(records.length <= 2501, 413, "too_many_rows", "一次最多预览 2,500 行");
  return records;
}

const formats = [
  { id: "chicken-egg-csv-v1", separator: ",", header: ["date", "amount", "kind", "description", "source_id"] },
  { id: "chicken-egg-tsv-cn-v1", separator: "\t", header: ["日期", "金额", "类型", "说明", "凭证号"] },
];

export function statementPreview(value, formatId) {
  const format = formats.find(({ id }) => id === formatId);
  check(format, 422, "unknown_statement_format", "请选择已验证的账单格式");
  const [header, ...data] = csvRows(value, format.separator);
  check(header?.fields.length === 5 && format.header.every((label, i) => header.fields[i]?.trim() === label),
    422, "unexpected_statement_header", "账单表头与所选格式不一致");
  check(data.length > 0, 422, "no_statement_rows", "账单没有可预览记录");
  const sources = new Map();
  const rows = data.map(({ line, fields }) => {
    try {
      check(fields.length === 5, 422, "column_count", "列数不符合格式");
      const [date, amount, rawKind, description, source] = fields.map((field) => field.trim());
      const kind = kindMap.get(rawKind);
      check(kind, 422, "unknown_statement_kind", "类型不在账单格式列表中");
      const row = {
        id: `line-${line}`, line, date: businessDate(date), amountMinor: yuanMinor(amount),
        kind, description: requiredText(description, "说明"),
        sourceKey: requiredText(source, "凭证号"),
      };
      const prior = sources.get(row.sourceKey);
      if (prior) {
        const same = ["date", "amountMinor", "kind", "description"].every((key) => prior[key] === row[key]);
        return { ...row, state: same ? "duplicate" : "conflict", previousLine: prior.line };
      }
      sources.set(row.sourceKey, row);
      return { ...row, state: "ready" };
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      return { id: `line-${line}`, line, state: "invalid", reason: error.message };
    }
  });
  const totals = { ready: 0, duplicate: 0, conflict: 0, invalid: 0, incomeMinor: 0, expenseMinor: 0 };
  for (const row of rows) {
    totals[row.state] += 1;
    if (row.state === "ready") totals[row.kind === "expense" ? "expenseMinor" : "incomeMinor"] += row.amountMinor;
  }
  return { format: format.id, fingerprint: createHash("sha256").update(value).digest("hex"), rows, totals };
}

export function interpretText(query, time = new Date()) {
  const text = requiredText(query, "输入", 2_000);
  if (/照护优先|带孩子去医院|急诊|急用/.test(text)) return { intent: "care" };
  if (/如果|计划|想买|试算|会不会|工资晚/.test(text)) return { intent: "scenario", input: text };
  if (/对账|账单|花了多少|还有多少钱|余额|支出多少|收入多少/.test(text)) return { intent: "read" };
  if (/^模拟[:：]|演练(?:里|中)|假设/.test(text)) return { intent: "clarify", question: "这句话是在描述演练吗？实际付款请到草稿页核对。" };
  const amount = text.match(/(?<![\d.,-])(?:[¥￥]\s*)?(\d+(?:\.\d{1,2})?)\s*(?:元|块)/);
  const hasAction = /买|付|花|报销|收到|到账|收入|支出|消费|扣了|利息|分红/.test(text);
  if (!amount || !hasAction) return { intent: "clarify", question: "请区分已经收付、查看账本或试算，并补上日期与金额。" };
  const date = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const relative = /昨天|昨晚/.test(text) ? localDay(new Date(time.getTime() - 86_400_000)) :
    (/今天|今日|刚才/.test(text) ? localDay(time) : null);
  let kind = "expense";
  if (/收到.*报销|退款到账/.test(text)) kind = "refund";
  else if (/收到.*利息|利息.*到账/.test(text)) kind = "interest";
  else if (/收到.*分红|分红.*到账/.test(text)) kind = "dividend";
  else if (/收到|到账|工资|收入/.test(text)) kind = "income";
  return {
    intent: "draft", candidate: {
      amountMinor: yuanMinor(amount[1]), kind, date: date ? businessDate(date) : relative,
      description: text.slice(0, 160), evidence: "本人文字，待核对",
    },
  };
}
