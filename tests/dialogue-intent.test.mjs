import assert from "node:assert/strict";
import test from "node:test";
import { interpretDialogue, interpretDialogueField } from "../src/service/dialogue.mjs";

const date = "2026-12-02";
const accessibleAccounts = [
  { id: "wx", name: "微信零钱" },
  { id: "ali", name: "支付宝" },
  { id: "fund", name: "家庭投资账户" },
];
const route = (text, accounts = accessibleAccounts) => interpretDialogue(text, { date, accounts });
const reply = (text, field, options) => interpretDialogueField(text, { field, date, options });

test("a balance question and a known purchase forecast retain two assigned intents in order", () => {
  const routed = route("现在余额多少？再算12月9日买1500元咖啡机够不够");
  assert.deepEqual(routed.intents.map(({ action, employee }) => [action, employee.id]), [["balance", "ledger"], ["forecast", "cash-planning"]]);
  assert.deepEqual(routed.intents[1].fields, { startDate: date, days: "14", purchaseDate: "2026-12-09", amount: "1500", purchaseDescription: "咖啡机" });
  assert.equal(routed.dispatch.readBalance, true);
  assert.equal(routed.dispatch.plannedExpenseMinor, 150_000);
  assert.equal(routed.dispatch.purchaseDate, "2026-12-09");
  assert.equal(routed.dispatch.purchaseDescription, "咖啡机");
  assert.deepEqual(routed.intents[1].needs, []);
});

test("a spoken-style conjunction and spaces in Chinese dates still produce both balance and forecast intents", () => {
  const routed = route("查现在可用多少钱，并算 12 月 9 日买 1500 元家电还够不够");
  assert.deepEqual(routed.intents.map(({ action }) => action), ["balance", "forecast"]);
  assert.equal(routed.dispatch.readBalance, true);
  assert.equal(routed.dispatch.purchaseDate, "2026-12-09");
  assert.equal(routed.dispatch.plannedExpenseMinor, 150_000);
  assert.equal(routed.intents[1].fields.purchaseDescription, "家电");
  assert.deepEqual(routed.intents[1].needs, []);
  assert.equal(route("还可用多少钱？").action, "balance");
});

test("a compound transaction draft cannot supply the amount for a separate future purchase", () => {
  const routed = route("补记昨晚260宠物医院，再看9日能不能买家电");
  const [draft, forecast] = routed.intents;
  assert.deepEqual([draft.action, draft.fields.kind, draft.fields.amount, draft.fields.date, draft.needs], ["draft", "expense", "260", "2026-12-01", ["accountId"]]);
  assert.deepEqual([forecast.action, forecast.fields.purchaseDate, forecast.fields.purchaseDescription, forecast.needs], ["forecast", "2026-12-09", "家电", ["amount"]]);
  assert.equal(routed.dispatch.plannedExpenseMinor, undefined);
  assert.equal(routed.dispatch.purchaseDate, "2026-12-09");
  assert.equal(route("9日能不能买 iPhone 16").fields.amount, undefined);
  assert.equal(route("昨天用支付宝买了 iPhone 16").fields.amount, undefined);
});

test("the opening account keeps the current balance, expected salary and bill on separate dates", () => {
  const routed = route("我手上有6000，12月7日发工资8000，12月5日房租2400", []);
  assert.equal(routed.action, "start-account");
  assert.deepEqual(routed.fields, { opening: "6000", income: "8000", incomeDate: "2026-12-07", name: "日用现金", accountKind: "cash", asOf: date,
    due: "2400", dueDate: "2026-12-05", dueTitle: "房租" });
  assert.deepEqual(routed.needs, []);
  assert.equal(route("只试算，我手上有6000，12月7日发工资8000，12月5日房租2400", []).action, "temporary-forecast");
});

test("balance, dated transaction lists, business reports and investment return requests select different employees and actions", () => {
  assert.deepEqual(route("查微信零钱余额").fields, { accountIds: ["wx"] });
  assert.equal(route("现在还有多少钱？").action, "balance");
  const records = route("查一下11月20日到11月30日的支付宝流水");
  assert.equal(records.action, "transactions");
  assert.deepEqual(records.fields, { from: "2026-11-20", to: "2026-11-30", accountIds: ["ali"] });
  assert.deepEqual(route("查 11 月 20 日到2026-11-30的流水").fields, { from: "2026-11-20", to: "2026-11-30" });
  assert.equal(records.dispatch.readBalance, undefined);
  assert.deepEqual(route("上个月花了多少").fields, { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(route("查最近七天的流水").fields.from, "2026-11-26");
  const returns = route("查看上个月家庭投资账户的投资收益率报告");
  assert.equal(returns.action, "investment-return");
  assert.equal(returns.employee.id, "reporting");
  assert.deepEqual(returns.fields, { from: "2026-11-01", to: "2026-11-30", accountIds: ["fund"] });
  assert.equal(route("上个月收支报告").action, "report");
});

test("transaction evidence identifiers cannot be mistaken for money or a transaction date", () => {
  const first = route("昨晚用微信零钱在超市付了 86.50 元，凭证号：2026-12-25，凭证说明：收银小票");
  const second = route("昨晚用微信零钱付了86.50元，交易号2026-12-25");
  assert.deepEqual(first.fields, { kind: "expense", description: "昨晚用微信零钱在超市付了 86.50 元，凭证号:2026-12-25，凭证说明:收银小票",
    accountId: "wx", date: "2026-12-01", amount: "86.50", sourceKey: "2026-12-25", reference: "收银小票" });
  assert.equal(second.fields.sourceKey, first.fields.sourceKey);
  assert.equal(second.fields.date, first.fields.date);
  assert.equal(route("已经用微信零钱付款，流水号 12345678").fields.amount, undefined);
  assert.equal(route("已经用微信零钱付了 50 元，流水号 2026-12-25").fields.date, undefined);
});

test("an explicitly marked category is separate from the expense label, amount, date and other intents", () => {
  const description = "昨晚买纸尿裤付了 86.50 元";
  const labeled = route(description + "，分类：喂养耗材 9日 12元，再查余额");
  assert.deepEqual(labeled.intents.map(({ action }) => action), ["draft", "balance"]);
  assert.deepEqual(labeled.fields, { kind: "expense", description, date: "2026-12-01", amount: "86.50", categoryId: "喂养耗材 9日 12元" });
  assert.deepEqual(route(description + "。\n分类: 喂养耗材").fields, { ...labeled.fields, description: description + "。", categoryId: "喂养耗材" });
  const plain = route(description);
  assert.equal(plain.fields.categoryId, undefined);
  assert.equal(plain.fields.description, description);
  assert.equal(route(description + "，分类：喂养耗材，分类：衣物").action, "clarify");
  assert.equal(route(description + "，分类：" + "字".repeat(81)).action, "clarify");
  assert.equal(route("演练里昨晚付了86元，分类：喂养耗材").action, "clarify");
  assert.equal(reply("分类：清洁用品。", "categoryId").value, "清洁用品");
  assert.equal(reply("未分类", "categoryId").value, "");
  assert.equal(reply("不是喂养耗材", "categoryId").value, null);
});

test("refunds and reimbursements require a completed receipt and retain the original transaction reference", () => {
  for (const text of ["补记报销260元，还没到账", "补记昨晚报销260元", "昨天申请退回300元", "昨天没有退款260元", "昨天付了30元吗？"]) {
    assert.notEqual(route(text).action, "draft", text);
  }
  const refund = route("昨天支付宝的退款28元已经到账，原交易回执: original-123，凭证号：receipt-29");
  assert.deepEqual([refund.action, refund.fields.kind, refund.fields.amount, refund.fields.originalReceiptId, refund.fields.sourceKey],
    ["draft", "refund", "28", "original-123", "receipt-29"]);
  assert.deepEqual(refund.needs, []);
  assert.ok(route("昨天支付宝收到30元报销").needs.includes("originalReceiptId"));
  const noDetails = route("这笔实际报销已到账");
  assert.equal(noDetails.fields.kind, "refund");
  assert.deepEqual(noDetails.needs, ["accountId", "date", "amount", "originalReceiptId"]);
  assert.equal(route("昨天从微信零钱转了 30 元到支付宝").fields.targetAccountId, "ali");
});

test("counterfactual, uncertain, game and non-RMB facts cannot become ledger drafts", () => {
  for (const text of ["我没付款100元", "昨晚还没有实际支付30元", "计划花160元", "如果昨晚已经花了150元会不会不够", "我昨天已经付了100元吗？",
    "演练里昨晚付了100元", "昨晚付了150人民币和20USD", "昨晚付了20EUR", "昨天付了50美刀", "昨晚付了86元；昨天付了二十元"]) {
    assert.notEqual(route(text).action, "draft", text);
  }
  assert.equal(route("昨天不买衣服，也没付钱").dispatch, undefined);
  assert.equal(route("现在余额多少，再算9日买USD15的咖啡机").action, "clarify");
});

test("urgent care bypasses planning before payment and allows later proven expense review", () => {
  const emergency = route("我还要带孩子去急诊，最近还剩多少？");
  assert.equal(emergency.action, "care");
  assert.equal(emergency.employee.id, "risk-review");
  assert.equal(emergency.intents, undefined);
  const paid = route("孩子昨晚在急诊用支付宝付了250元");
  assert.equal(paid.action, "draft");
  assert.deepEqual([paid.fields.amount, paid.fields.date], ["250", "2026-12-01"]);
});

test("one turn can supply one amount with exact cents without accepting currency or precision ambiguity", () => {
  for (const [text, expected] of [["￥１，５００．３０", "1500.30"], ["人民币三千", "3000"], ["两百六十", "260"], ["一元五角六分", "1.56"],
    ["金额是86.50元", "86.50"], ["1,000,000,000", "1000000000"]]) assert.equal(reply(text, "amount").value, expected, text);
  for (const text of ["-1", "1,50", "¥86.505元", "1,000,000,000.01", "30美元", "¥30 或 35元", "一百五", "不是260", "25%", "12月9日"]) {
    assert.equal(reply(text, "amount").value, null, text);
  }
  assert.equal(reply("-20.50", "opening").value, "-20.50");
});

test("clarifying date and account fields respects household choices and rejects a disputed value", () => {
  assert.equal(reply("九日", "purchaseDate").value, "2026-12-09");
  assert.equal(reply("周五", "purchaseDate").value, "2026-12-04");
  assert.equal(reply("下个月一号", "purchaseDate").value, "2027-01-01");
  for (const text of ["32日", "二月二十九日", "2026-02-29", "昨晚二十六号", "不是昨天"]) assert.equal(reply(text, "date").value, null, text);
  assert.equal(reply("2028-02-29", "date").value, "2028-02-29");
  const options = [{ value: "wx", label: "微信零钱" }, { value: "ali", label: "支付宝" }];
  assert.equal(reply("支付宝就行", "accountId", options).value, "ali");
  assert.equal(reply("不是支付宝", "accountId", options).value, null);
  assert.equal(reply("微信零钱或者支付宝", "accountId", options).ambiguous, true);
  assert.equal(reply("不存在的账户", "accountId", options).value, null);
  assert.equal(reply("回执号 original-123", "originalReceiptId").value, "original-123");
  const ambiguity = route("昨天用微信零钱花了260元", [...accessibleAccounts, { id: "wx-private", name: "微信零钱" }]);
  assert.deepEqual(ambiguity.ambiguities[0].options.map(({ id }) => id), ["wx", "wx-private"]);
  assert.ok(ambiguity.needs.includes("accountId"));
});

test("empty and oversized messages or credentials stay in clarification", () => {
  for (const text of ["", "\n ", "密码：do-not-store", "验证码 123456", null, "问".repeat(2001)]) {
    const routed = route(text);
    assert.equal(routed.action, "clarify");
    assert.equal(routed.dispatch, undefined);
  }
  assert.equal(reply("stored-secret", "password").value, null);
  assert.equal(reply("我的密码是example", "description").value, null);
});
