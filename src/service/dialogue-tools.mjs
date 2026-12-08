import { check, minorAmount } from "./error.mjs";

const staff = {
  ledger: "账本查询员",
  cash: "现金规划员",
  intake: "记账与对账员",
  report: "理财记账与报表员",
  care: "风险巡检员",
};

export function dialogueMoney(amount, currency = "CNY") {
  return amount == null ? "待核对" : new Intl.NumberFormat("zh-CN", { style: "currency", currency }).format(amount / 100);
}

export function dialogueMinor(value) {
  check(typeof value === "string" && /^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(value),
    422, "invalid_dialogue_amount", "请按实际金额输入，最多保留两位小数。");
  const [whole, fraction = ""] = value.split(".");
  return minorAmount(Number(whole) * 100 + Number(fraction.padEnd(2, "0")), "金额");
}

const row = (label, value) => ({ label, value: String(value) });
const moneyRow = (label, amount, currency) => row(label, dialogueMoney(amount, currency));
const asOf = (value) => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
}).format(new Date(value));
const include = (values) => (values?.length ? { accountIds: values } : {});
const accountNames = (ids, workspace) => ids.map((id) => workspace.accounts.find((account) => account.id === id)?.name)
  .filter(Boolean).join("、") || "暂无可用账户";
const duration = (from, to) => from && to ? from + " 至 " + to : "当前可见范围";
const card = (kind, title, text, rows = [], extra = {}) => ({ kind, title, text, rows, ...extra });

function balance({ finance, actor, workspace, fields }) {
  const result = finance.getBalances(actor, include(fields.accountIds));
  const ids = result.accounts.map(({ id }) => id);
  return {
    scope: ids,
    card: card("balance", "当前可用余额", "按当前可见的已核对账户计算。", [
      moneyRow("可用", result.totalAvailableMinor),
      ...(result.totalAvailableMinor == null && result.knownAvailableMinor != null ? [moneyRow("已知部分", result.knownAvailableMinor)] : []),
      row("账户", accountNames(ids, workspace)),
      row("截至", asOf(result.asOf)),
    ], { link: { href: "/finance#ledger", label: "查看账本" } }),
  };
}

function transactions({ finance, actor, workspace, fields }) {
  const options = { ...include(fields.accountIds), from: fields.from, to: fields.to, limit: 100 };
  const result = finance.listTransactions(actor, options);
  const terms = fields.query?.replace(/\s+/g, "");
  const matches = terms ? result.transactions.filter(({ description }) => description.replace(/\s+/g, "").includes(terms)) : result.transactions;
  const ids = result.coverage.accountIds;
  return {
    scope: ids, auth: "transactions",
    card: card("transactions", fields.query ? "账本里匹配的记录" : "账本流水", duration(fields.from, fields.to), [
      ...matches.slice(0, 12).map((item) => moneyRow(item.date + " · " + item.description, item.amountMinor, item.currency)),
      ...(!matches.length ? [row("查找结果", result.nextCursor
        ? "最近一页未找到匹配记录，可在账本中缩小日期范围。" : "所选范围暂无符合条件的已核实流水。")] : []),
      row("账户", accountNames(ids, workspace)), row("截至", asOf(result.asOf)),
    ], { link: { href: "/finance#ledger", label: "打开原账本" } }),
  };
}

function forecast({ finance, actor, workspace, fields, draft, compareDraft = true }) {
  const purchase = fields.amount && fields.purchaseDate ? {
    date: fields.purchaseDate, amountMinor: dialogueMinor(fields.amount), description: fields.purchaseDescription || "计划购买",
    ...(fields.accountId ? { accountId: fields.accountId } : {}),
  } : null;
  const selectedDate = purchase?.date ?? fields.delayedDate;
  let days = Number(fields.days ?? 14);
  if (selectedDate && fields.startDate) {
    const distance = Math.round((Date.parse(selectedDate) - Date.parse(fields.startDate)) / 86_400_000);
    check(distance >= 0 && distance < 90, 422, "forecast_date_outside_window", "这次试算覆盖从起算日开始的 90 天。请确认要比较的日期。");
    days = Math.max(days, distance + 1);
  }
  const options = {
    ...include(fields.accountId ? [fields.accountId] : fields.accountIds), startDate: fields.startDate,
    days, expenses: purchase ? [purchase] : [],
    ...(fields.planId && fields.delayedDate ? { changes: [{ action: "move", planId: fields.planId, date: fields.delayedDate }] } : {}),
  };
  const result = finance.forecast(actor, options);
  const ids = result.accountLines.map(({ accountId }) => accountId);
  const purchaseDay = result.scenario.days.find(({ date }) => date === fields.purchaseDate);
  const rows = [
    ...(purchase ? [moneyRow("拟购 · " + purchase.date, purchase.amountMinor)] : []),
    moneyRow("原计划最低余额", result.baseline.minimumMinor),
    moneyRow("试算最低余额", result.scenario.minimumMinor),
    ...(purchaseDay ? [moneyRow("拟购日的日末余额", purchaseDay.closingMinor)] : []),
    ...(result.scenario.minimumOn ? [row("最紧日期", result.scenario.minimumOn)] : []),
  ];
  if (draft && !draft.receiptId && compareDraft && draft.fields.kind === "expense" && ids.includes(draft.fields.accountId)) {
    const extra = { date: result.startDate, description: "假设待核付款尚未反映", amountMinor: draft.fields.amountMinor,
      accountId: draft.fields.accountId };
    const hypothetical = finance.forecast(actor, { ...options, expenses: [...options.expenses, extra] });
    rows.push(moneyRow("若待确认付款尚未反映，试算最低余额", hypothetical.scenario.minimumMinor));
  }
  rows.push(row("账户", accountNames(ids, workspace)), row("数据", result.coverage.complete ? "已按当前已核资料计算" : "覆盖不完整"),
    row("截至", asOf(result.asOf)));
  return {
    scope: ids, auth: "forecast", calls: draft && !draft.receiptId && rows.some(({ label }) => label.startsWith("若待确认")) ? 2 : 1,
    card: card("forecast", draft?.receiptId ? "按已入账余额重新试算" : "现金日历试算",
      "起算 " + result.startDate + "，共 " + result.days + " 天。试算仅供比较。", rows,
      { link: { href: "/finance#calendar", label: "展开现金日历" } }),
  };
}

function draftFields(fields) {
  const isYield = ["interest", "dividend"].includes(fields.kind);
  return {
    accountId: fields.accountId, date: fields.date, description: fields.description, amountMinor: dialogueMinor(fields.amount),
    kind: isYield ? "yield" : fields.kind, ...(isYield ? { yieldComponent: fields.kind } : {}),
    ...(Object.hasOwn(fields, "categoryId") && { categoryId: fields.categoryId || null }),
    sourceKey: fields.sourceKey, reference: fields.reference, planId: fields.planId,
    originalReceiptId: fields.originalReceiptId, targetAccountId: fields.targetAccountId,
  };
}

function showDraft({ finance, actor, workspace, fields, previous, key }) {
  const values = draftFields(fields);
  const result = previous
    ? finance.updateDraft(actor, { draftId: previous.id, version: previous.version, changes: values, key })
    : finance.createDraft(actor, { ...values, key });
  return { draft: { id: result.id, version: result.version }, ...readDraft({ finance, actor, workspace, id: result.id }) };
}

export function readDraft({ finance, actor, workspace, id }) {
  const result = finance.getDraft(actor, { draftId: id });
  const { fields } = result;
  const ids = [fields.accountId, fields.targetAccountId].filter(Boolean);
  const rows = [moneyRow("金额", fields.amountMinor), row("日期", fields.date), row("账户", accountNames(ids, workspace))];
  if (fields.categoryId) rows.push(row("分类", fields.categoryId));
  if (fields.sourceKey) rows.push(row("凭证来源", fields.sourceKey));
  if (result.receiptId) {
    const receipt = finance.getTransaction(actor, { receiptId: result.receiptId });
    return { scope: ids, auth: "draft", draftId: id, result, card: card("receipt", "已核实入账", fields.description,
      [...rows, row("原账回执", receipt.id)], { link: { href: "/finance#ledger", label: "查看原账本" } }) };
  }
  if (result.status === "prepared") {
    return { scope: ids, auth: "draft", draftId: id, result, card: card("receipt", "已确认，正在等原账回执", fields.description, rows,
      { options: [{ value: "refresh", label: "查看最新状态" }] }) };
  }
  return { scope: ids, auth: "draft", draftId: id, result,
    card: card("confirmation", "请核对后确认入账", fields.description, rows, {
      confirm: { draftId: id, version: result.version, digest: result.confirmDigest },
      options: [{ value: "edit:amount", label: "改金额" }, { value: "edit:date", label: "改日期" },
        { value: "edit:accountId", label: "换账户" },
        ...(fields.kind === "expense" || fields.categoryId ? [{ value: "edit:categoryId", label: "改分类" }] : [])],
    }) };
}

function investment({ finance, actor, workspace, fields }) {
  const ids = fields.accountIds?.length ? fields.accountIds : workspace.accounts.filter(({ kind }) => kind === "investment").map(({ id }) => id);
  if (!ids.length) return { scope: [], card: card("message", "还没有可读取的投资账户", "有估值或月结单后，可以登记账户或补上估值。",
    [], { link: { href: "/finance#returns", label: "查看投资收益" } }) };
  const specific = ids.length === 1;
  const options = { from: fields.from, to: fields.to };
  const result = specific ? finance.getReturns(actor, { ...options, accountId: ids[0] })
    : finance.getPortfolioPerformance(actor, { ...options, accountIds: ids });
  const rows = [
    moneyRow("净收益", result.netReturnMinor, result.currency),
    moneyRow("期初估值", result.openingMinor, result.currency),
    moneyRow("期末估值", result.closingMinor, result.currency),
    moneyRow("净转入", result.externalNetMinor, result.currency),
    ...(specific ? [moneyRow("已到账净收益", result.collectedNetYieldMinor, result.currency),
      moneyRow("已记录费用", result.feesMinor, result.currency)] : []),
    row("账户", accountNames(ids, workspace)), row("截至", asOf(result.asOf)),
  ];
  if (result.sourceValuationIds?.length) rows.push(row("估值来源", result.sourceValuationIds.join("、")));
  return {
    scope: ids, auth: "transactions",
    card: card("investment", "区间收益", duration(fields.from, fields.to) + (result.netReturnMinor == null ? "。估值或资金来源仍待核对。" : "。"), rows,
      { link: { href: "/finance#returns", label: "查看投资收益" } }),
  };
}

function report({ mandates, actor, workspace, fields }) {
  const ids = fields.accountIds?.length ? fields.accountIds : workspace.accounts.filter(({ isOwner }) => isOwner).map(({ id }) => id);
  if (!ids.length) return { scope: [], card: card("message", "没有可用的报告账户", "待账户或授权准备好后可以生成报告。") };
  const result = mandates.report(actor, { accountIds: ids, from: fields.from, to: fields.to });
  const rows = [row("账户", accountNames(result.visibleAccounts, workspace)), row("生成时点", asOf(workspace.asOf)),
    moneyRow("已核实收入", result.incoming), moneyRow("已核实支出", result.outgoing),
    row("纳入记录", result.records), row("覆盖", result.coverage)];
  return { scope: result.visibleAccounts, auth: "report", card: card("report", "家庭财务报告", duration(fields.from, fields.to), rows,
    { link: { href: "/finance#reports", label: "查看报告明细" } }) };
}

function care() {
  return { scope: [], card: card("care", "先处理照护", "现在就可以去处理。有空了再记实付或核对报销到账。",
    [], { link: { href: "/finance#care", label: "打开照护优先" } }) };
}

export const householdTools = Object.freeze({
  balance: { run: balance, name: "账本可用余额", employee: staff.ledger, version: 1 },
  transactions: { run: transactions, name: "按范围查流水", employee: staff.ledger, version: 1 },
  forecast: { run: forecast, name: "确定性现金试算", employee: staff.cash, version: 1 },
  draft: { run: showDraft, name: "整理待本人确认的草稿", employee: staff.intake, version: 1 },
  "investment-return": { run: investment, name: "核对资金流和估值", employee: staff.report, version: 1 },
  "portfolio-performance": { run: investment, name: "核对资金流和估值", employee: staff.report, version: 1 },
  report: { run: report, name: "生成授权范围内的报表", employee: staff.report, version: 1 },
  care: { run: care, name: "照护直达", employee: staff.care, version: 1 },
});
