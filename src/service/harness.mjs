import { randomUUID } from "node:crypto";
import { businessDate, check, localDay, minorAmount, requiredText } from "./error.mjs";

const specs = Object.freeze({
  draft: { title: "记账员", capability: "suggest" },
  balance: { title: "账本员", capability: "read", purpose: "finance" },
  forecast: { title: "现金规划员", capability: "forecast", purpose: "finance" },
  report: { title: "报表员", capability: "report", purpose: "report" },
  care: { title: "照护入口", capability: "navigate" },
  followup: { title: "账后回访", capability: "read" },
  clarify: { title: "澄清用途", capability: "navigate" },
});
const opaque = (value) => typeof value === "string" && /^[\w-]{1,120}$/u.test(value);
const asksPurchase = /(?:如果|假如|要是|想|打算|计划|能不能|能否|可不可以|是否可以|够不够)[^。；;！？!?]{0,24}(?:买|下单|购物|付款|付)|买得起|(?:买|付款)[^。；;！？!?]{0,16}(?:行不行|够不够|吗)/u;
const asksForecast = /试算|哪天最紧|工资晚|改到|再算|会不会不够/u;
const simulationText = /^\s*(?:模拟|演练)[：:，,]|(?:模拟|演练)(?:里|中)/u;
const actualPayment = /补(?:记|登)|已(?:经)?(?:付|花了|买了|支付|扣款|结账|收款|到账)|(?:付|花|买|支付|扣|交|消费|支出|退|报销)了|(?:我|本人)(?:已|刚|确实)?(?:付|支付|付款)|收到|到账|实付|实际(?:支付|花费)|支付成功|已结清/u;
const uncertainPayment = /如果|假如|假设|要是|倘若|假定|预计|打算|准备|计划|想(?:买|付|花)|能不能|可不可以|是否|能否|会不会|买得起|买不起|付不起|[未没](?:有|能|实际|再|\s)*(?:付|支付|花|买|收|到账|扣|交|结账|消费|支出|报销)|待(?:付款|支付|到账)|不曾|不(?:买|付|花)|多少钱|多少元|还剩|吗$|[?？]$/u;
const otherCurrency = /美元|美金|港币|港元|日元|欧元|英镑|澳元|加元|韩元|新加坡元|台币|卢布|(?:\b(?:USD|HKD|JPY|EUR|GBP|AUD|CAD|KRW|SGD|TWD|RUB)\b)|[$€£]/iu;
const sentenceEnd = /[。！!；;\n]|(?<!\d)\.|\.(?!\d)|(?<=[?？])/u;
const clauseEnd = /[，、]|(?<!\d),|,(?!\d)|(?=(?:顺便|另外|再)(?:帮我)?(?:看|查|试算|算|问))/u;
const conditionStart = /^(?:如果|假如|假设|要是|倘若|假定)/u;
const paymentDate = /今天|今日|昨天|昨日|昨晚|刚才|\b\d{4}-\d{2}-\d{2}\b/u;
const implicitYuan = /(?<![\d.,-])(?:[¥￥]\s*\d+(?:\.\d{1,2})?|\d+\.\d{2})(?![\d.%％]|\s*[元块])/gu;
const explicitYuan = /(?<![\d.,-])(?:[¥￥]\s*)?\d+(?:\.\d{1,2})?\s*(?:元|块)/gu;

function normalizePayment(phrase) {
  const normalized = phrase.replace(implicitYuan, (original) => original + "元");
  return { normalized, amounts: [...normalized.matchAll(explicitYuan)].length };
}

function extract(assistant, text, date) {
  if (simulationText.test(text)) return { intent: "clarify", mixedWorld: true };
  const direct = assistant.interpret(text, date);
  if (direct.intent === "care") return direct;
  const sentences = text.split(sentenceEnd).map((part) => part.trim()).filter(Boolean);
  const candidates = [];
  const allowed = (phrase) => !uncertainPayment.test(phrase) && !otherCurrency.test(phrase);
  const ambiguous = () => ({ ...direct, candidate: undefined, ambiguousDraft: true });
  for (const sentence of sentences) {
    if (conditionStart.test(sentence)) continue;
    const clauses = sentence.split(clauseEnd).map((part) => part.trim()).filter(Boolean);
    for (const [index, clause] of clauses.entries()) {
      if (!actualPayment.test(clause) || !allowed(clause)) continue;
      const previous = clauses[index - 1];
      let phrase = clause;
      let parsed = normalizePayment(phrase);
      if (!parsed.amounts && previous && paymentDate.test(previous) && allowed(previous) && !actualPayment.test(previous)) {
        phrase = previous + "，" + clause;
        parsed = normalizePayment(phrase);
      }
      if (parsed.amounts > 1) return ambiguous();
      if (parsed.amounts !== 1) continue;
      const evidence = assistant.interpret("已付 " + parsed.normalized, date);
      if (evidence.intent === "draft") candidates.push({ ...evidence.candidate, description: phrase.slice(0, 160) });
    }
  }
  if (candidates.length > 1) return ambiguous();
  if (candidates.length === 1) return { ...direct, candidate: candidates[0] };
  const oneClause = sentences.length === 1 && sentences[0].split(clauseEnd).filter((part) => part.trim()).length === 1;
  if (oneClause && allowed(text) && direct.candidate) {
    return normalizePayment(text).amounts > 1 ? ambiguous() : direct;
  }
  return { ...direct, candidate: undefined };
}

function planFor(extracted, source) {
  const { text } = source;
  if (extracted.intent === "care") return { kinds: ["care"], message: "先办必要照护" };
  if (extracted.mixedWorld) return { kinds: ["clarify"], message: "请先核对这笔是否发生在真实账本" };
  const kinds = [];
  if (extracted.candidate) kinds.push("draft");
  if (extracted.ambiguousDraft) kinds.push("clarify");
  if (/余额|还剩多少|还有多少钱/u.test(text) || extracted.intent === "read") kinds.push("balance");
  if (asksForecast.test(text) || asksPurchase.test(text) || extracted.intent === "scenario" || source.plannedExpenseMinor !== undefined) kinds.push("forecast");
  if (/报告|月报|周报|看收支/u.test(text)) kinds.push("report");
  if (/复盘|回访/u.test(text)) kinds.push("followup");
  if (!kinds.length) kinds.push("clarify");
  check(kinds.length <= 3, 422, "too_many_roles", "请先选最要紧的一件事，每轮最多三项");
  return { kinds, message: "管家已接到你的事项" };
}

function inputFor(source) {
  const text = requiredText(source.text, "要办的话", 2_000);
  const accountIds = source.accountIds == null ? undefined : source.accountIds;
  check(accountIds === undefined || Array.isArray(accountIds) && accountIds.length <= 32 &&
    accountIds.every(opaque) && new Set(accountIds).size === accountIds.length,
    422, "invalid_harness_scope", "请重新选择可见账户");
  check(source.planId == null || opaque(source.planId), 422, "invalid_plan_ref", "请重新选择计划");
  const date = (value) => value == null ? undefined : businessDate(value);
  return { text, accountIds, planId: source.planId ?? undefined, from: date(source.from), to: date(source.to),
    startDate: date(source.startDate), purchaseDate: date(source.purchaseDate),
    plannedExpenseMinor: source.plannedExpenseMinor == null ? undefined : minorAmount(source.plannedExpenseMinor, "拟购买金额"),
    purchaseDescription: source.purchaseDescription == null ? undefined : requiredText(source.purchaseDescription, "拟购买事项"),
  };
}

export function createHarness({ store, finance, assistant, mandates, clock = () => new Date() }) {
  const namespace = "harness-tasks";
  function execute(actor, step, task) {
    const { input, date, candidate } = task;
    const accountIds = step.accountIds;
    if (step.scopeMissing) return { detail: "请先选择有授权的账户", next: "choose-account" };
    switch (step.kind) {
      case "draft":
        return { candidate, next: "confirm-draft", detail: "金额、日期和扣款账户由你另行核对" };
      case "balance":
        return finance.getBalances(actor, { accountIds });
      case "forecast": {
        const amount = input.plannedExpenseMinor;
        const expenses = amount && input.purchaseDate ?
          [{ date: input.purchaseDate, amountMinor: amount, description: input.purchaseDescription ?? "计划购买" }] : [];
        const result = finance.forecast(actor, { accountIds, startDate: input.startDate ?? date, days: 14, expenses });
        if (!expenses.length && (asksPurchase.test(input.text) || input.purchaseDate || amount)) {
          return { ...result, next: amount ? "choose-date" : "choose-amount", detail: amount ? "请选择预计购买日期" : "请补预计购买金额和日期" };
        }
        return result;
      }
      case "report":
        if (!input.from || !input.to) return { detail: "请选报告起止日", next: "choose-period" };
        return mandates.report(actor, { accountIds, from: input.from, to: input.to });
      case "followup":
        return input.planId ? finance.getPlan(actor, { planId: input.planId }) : { detail: "请选择要回访的计划", next: "choose-plan" };
      case "care":
        return { link: "/finance#care", detail: "可自行先处理，事后核实实际付款和报销" };
      default:
        return { detail: "请先说明是已经实付、只想查询，还是计划比较。", next: "clarify" };
    }
  }

  function read(actor, taskId) {
    const task = store.get(namespace, actor, taskId);
    check(task, 404, "task_not_found", "找不到当前人的任务");
    return task;
  }

  function refresh(actor, task) {
    const examined = task.steps.map(({ accountIds, scopeMissing, ...step }) => {
      try {
        const result = execute(actor, { ...step, accountIds, scopeMissing }, task);
        return { ...step, status: result?.next ? "needs_review" : "ready", result };
      } catch (error) {
        if (!error.status) throw error;
        return { ...step, status: "needs_review", reason: error.code,
          message: [403, 404].includes(error.status) ? "资料当前不可见" : error.message };
      }
    });
    const status = examined.every((step) => step.status === "ready") ? "complete" : "needs_review";
    const fresh = store.transaction(() => {
      const previous = read(actor, task.id);
      const updates = examined.filter((step, index) => {
        const mark = previous.events.findLast((event) => event.step === step.id);
        return !mark || mark.status !== step.status || mark.reason !== step.reason || previous.steps[index]?.kind !== step.kind;
      });
      if (!updates.length) return previous;
      const checkedAt = clock().toISOString();
      const events = updates.map((step, index) => ({
        cursor: "step-" + (previous.events.length + index), step: step.id, role: step.role, status: step.status,
        ...(step.reason ? { reason: step.reason } : {}), date: checkedAt,
      }));
      return store.put(namespace, actor, previous.id, { ...previous, version: previous.version + 1, status,
        events: [...previous.events, ...events] });
    });
    return { id: fresh.id, version: fresh.version, createdAt: fresh.createdAt, status, message: fresh.message, steps: examined };
  }

  return {
    submit(actor, input, key) {
      check(input.world === "real", 409, "world_mismatch", "请在真实工作台交办这项任务");
      const source = inputFor(input);
      const id = store.once(actor, "harness:" + key, source, () => {
        const createdAt = clock().toISOString();
        const extracted = extract(assistant, source.text, new Date(createdAt));
        const workload = planFor(extracted, source);
        const scopes = new Map();
        const steps = workload.kinds.map((kind, index) => {
          const { title, capability, purpose } = specs[kind];
          if (purpose && !source.accountIds && !scopes.has(purpose)) {
            try {
              const scope = finance.getBalances(actor, { purpose });
              scopes.set(purpose, scope.accounts.map(({ id }) => id));
            } catch (error) {
              if (![403, 404].includes(error.status)) throw error;
              scopes.set(purpose, []);
            }
          }
          const accountIds = source.accountIds ?? scopes.get(purpose);
          return { id: String(index + 1), kind, role: title, capability, version: 1, accountIds,
            scopeMissing: Boolean(purpose && accountIds?.length === 0) };
        });
        const task = { id: randomUUID(), version: 1, createdAt, date: localDay(new Date(createdAt)), status: "queued",
          input: source, candidate: extracted.candidate ?? null, message: workload.message, steps,
          events: [{ cursor: "received", date: createdAt, status: "queued" }] };
        store.put(namespace, actor, task.id, task);
        return task.id;
      });
      return refresh(actor, read(actor, id));
    },
    task(actor, id) { return refresh(actor, read(actor, id)); },
    events(actor, id, { after, limit = 30 } = {}) {
      refresh(actor, read(actor, id));
      const { events } = read(actor, id);
      const previous = after ? events.findIndex(({ cursor }) => cursor === after) : -1;
      check(!after || previous >= 0, 422, "invalid_task_cursor", "请从原任务取得最新游标");
      const items = events.slice(previous + 1, previous + 1 + limit);
      return { id, events: items, cursor: items.at(-1)?.cursor ?? after ?? null,
        hasMore: previous + 1 + items.length < events.length };
    },
  };
}
