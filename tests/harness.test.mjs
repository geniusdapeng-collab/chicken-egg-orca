import assert from "node:assert/strict";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { createAssistant } from "../src/service/assistant.mjs";
import { createHarness } from "../src/service/harness.mjs";
import { Store } from "../src/service/store.mjs";

const owner = "household-owner";
const member = "adult-member";
const submission = { world: "real" };
const compound = "今天买菜付了86.50元，帮我看看余额；如果周末买电饭锅，试算哪天最紧";
const stepOf = (task, kind) => task.steps.find((step) => step.kind === kind);

function fixture(t, initial = "2026-12-01T02:00:00.000Z") {
  let current = initial;
  const clock = () => new Date(current);
  const store = new Store(":memory:");
  const finance = new FinanceService({ clock });
  const assistant = createAssistant(store, { clock });
  const calls = { balance: 0, forecast: 0 };
  const harness = createHarness({
    store, assistant, clock,
    finance: {
      getBalances(...args) {
        calls.balance += 1;
        return finance.getBalances(...args);
      },
      forecast(...args) {
        calls.forecast += 1;
        return finance.forecast(...args);
      },
    },
  });
  t.after(() => {
    finance.close();
    store.close();
  });
  finance.bootstrap({ userId: owner, householdName: "测试家庭" });
  finance.addMember(owner, { userId: member, name: "成年成员" });
  const account = finance.createAccount(owner, { name: "个人日用", openingMinor: 420000, asOf: "2026-12-01" });
  return { harness, finance, account, calls, at: (instant) => { current = instant; } };
}

test("组合交办分开实付草稿、余额和待补金额的试算，提交只执行每个读取岗位一次", (t) => {
  const { harness, finance, account, calls } = fixture(t);
  const input = { ...submission, text: compound, accountIds: [account.id] };
  const result = harness.submit(owner, input, "compound-open-1");
  assert.equal(result.status, "needs_review");
  assert.equal(result.steps.length, 3);
  const draft = stepOf(result, "draft");
  const balance = stepOf(result, "balance");
  const forecast = stepOf(result, "forecast");
  assert.equal(draft.status, "needs_review");
  assert.equal(draft.result.next, "confirm-draft");
  assert.equal(draft.result.candidate.kind, "expense");
  assert.equal(draft.result.candidate.amountMinor, 8650);
  assert.equal(draft.result.candidate.date, "2026-12-01");
  assert.match(draft.result.candidate.description, /买菜/);
  assert.doesNotMatch(draft.result.candidate.description, /电饭锅/);
  assert.equal(balance.status, "ready");
  assert.equal(balance.result.totalAvailableMinor, 420000);
  assert.equal(forecast.status, "needs_review");
  assert.equal(forecast.result.next, "choose-amount");
  assert.equal(forecast.result.baseline.days[0].closingMinor, 420000);
  assert.deepEqual(calls, { balance: 1, forecast: 1 });
  assert.equal(finance.listDrafts(owner).drafts.length, 0);
  assert.equal(finance.listTransactions(owner).transactions.length, 0);
  assert.equal(finance.listPlans(owner).plans.length, 0);
});

test("PRD §9.3 原话拆成 260 元实付候选与购家电试算，已经反映的付款不重复扣除", (t) => {
  const { harness, finance } = fixture(t);
  const account = finance.createAccount(owner, { name: "已对账账户", openingMinor: 446000, asOf: "2026-11-30" });
  const paid = finance.createDraft(owner, { accountId: account.id, date: "2026-11-30", amountMinor: 26000,
    kind: "expense", description: "宠物医院", sourceKey: "prior-vet" });
  const receipt = finance.confirmDraft(owner, { draftId: paid.id, version: paid.version, confirmDigest: paid.confirmDigest, key: "prior-vet" });
  const input = { ...submission, text: "补记昨晚 260 元的宠物医院开销，再看 9 日能不能买家电", accountIds: [account.id] };
  const result = harness.submit(owner, input, "prd-9-3-compound");
  assert.deepEqual(result.steps.map(({ kind }) => kind), ["draft", "forecast"]);
  assert.deepEqual(stepOf(result, "draft").result.candidate, {
    amountMinor: 26000, kind: "expense", date: "2026-11-30",
    description: "补记昨晚 260 元的宠物医院开销", evidence: "本人文字，待核对",
  });
  const forecast = stepOf(result, "forecast");
  assert.equal(forecast.status, "needs_review");
  assert.equal(forecast.result.next, "choose-amount");
  assert.equal(forecast.result.baseline.days[0].closingMinor, 420000);
  assert.equal(forecast.result.scenario.days[0].closingMinor, 420000);
  assert.deepEqual(finance.listTransactions(owner, { accountIds: [account.id] }).transactions.map(({ id }) => id), [receipt.receiptId]);
});

test("补充独立预算后按所选日期试算，候选草稿和假设支出保持不同金额", (t) => {
  const { harness, finance, account } = fixture(t);
  const input = {
    ...submission, text: compound, accountIds: [account.id], plannedExpenseMinor: 20000,
    purchaseDate: "2026-12-03", purchaseDescription: "电饭锅",
  };
  const result = harness.submit(owner, input, "compound-amount-1");
  assert.equal(result.status, "needs_review");
  assert.equal(stepOf(result, "draft").result.candidate.amountMinor, 8650);
  const forecast = stepOf(result, "forecast");
  assert.equal(forecast.status, "ready");
  const { baseline, scenario } = forecast.result;
  assert.equal(baseline.days.find(({ date }) => date === "2026-12-03").closingMinor, 420000);
  assert.equal(scenario.days.find(({ date }) => date === "2026-12-02").closingMinor, 420000);
  assert.equal(scenario.days.find(({ date }) => date === "2026-12-03").closingMinor, 400000);
  assert.equal(finance.listTransactions(owner).transactions.length, 0);
  assert.equal(finance.listPlans(owner).plans.length, 0);
  assert.equal(harness.submit(owner, input, "compound-amount-1").id, result.id);
  assert.throws(() => harness.submit(owner, { ...input, plannedExpenseMinor: 21000 }, "compound-amount-1"),
    { status: 409, code: "different_request" });
});

test("支持本地付款短句，否定付款、外币及演练内容须澄清，多笔付款不擅自取首笔", (t) => {
  const { harness, account } = fixture(t);
  const submit = (text, id) => harness.submit(owner, { ...submission, text, accountIds: [account.id] }, id);
  const local = submit("昨晚菜场 86.50，我付，家用", "implicit-cny-1");
  assert.equal(stepOf(local, "draft").result.candidate.amountMinor, 8650);
  assert.equal(stepOf(local, "draft").result.candidate.date, "2026-11-30");
  const decimal = submit("今天已付 ￥86.50，再看 9 日能不能买家电", "rmb-sign-1");
  assert.equal(stepOf(decimal, "draft").result.candidate.amountMinor, 8650);
  for (const [text, id] of [
    ["昨天没有付260元，看看余额", "negated-pay-1"],
    ["昨天没有实际支付260元", "negated-pay-2"],
    ["如果我付了260元，现金余额会不会不够", "conditional-pay-1"],
    ["如果昨天付了200元，今天又付了300元就好了", "conditional-pay-2"],
    ["昨天付不起260元", "unable-pay-1"],
    ["昨天支付了260美元，再看看能不能买空调", "foreign-pay-1"],
    ["模拟里昨天付了260元，查看余额", "simulation-text-1"],
    ["昨天支付了200元，今天支付了100元，再试算下一笔", "ambiguous-pay-1"],
    ["昨天付了200元又付了300元，再试算下周", "ambiguous-pay-2"],
    ["昨天菜场的参考价200元。我付", "unlinked-pay-1"],
    ["昨天菜场的参考价200元. 我付", "unlinked-pay-2"],
  ]) assert.equal(stepOf(submit(text, id), "draft"), undefined, text);
  assert.equal(submit("昨天支付了200元，今天支付了100元", "choose-payment-1").status, "needs_review");
  assert.equal(stepOf(submit("昨天付了200元又付了300元", "choose-payment-2"), "clarify").status, "needs_review");
});

test("意图不明停在澄清，演练来源无法在真实工作台交办", (t) => {
  const { harness, calls } = fixture(t);
  const result = harness.submit(owner, { ...submission, text: "今天的天气还不错" }, "unclear-1");
  assert.equal(result.status, "needs_review");
  assert.deepEqual(result.steps.map(({ kind, status }) => [kind, status]), [["clarify", "needs_review"]]);
  assert.deepEqual(calls, { balance: 0, forecast: 0 });
  assert.throws(() => harness.submit(owner, { world: "simulation", text: compound }, "wrong-world-1"),
    { status: 409, code: "world_mismatch" });
});

test("跨越上海零点后任务仍保留最初的“今天”和默认试算起点", (t) => {
  const { harness, account, at } = fixture(t, "2026-12-01T15:59:50.000Z");
  const input = { ...submission, text: compound, accountIds: [account.id] };
  const result = harness.submit(owner, input, "midnight-1");
  assert.equal(stepOf(result, "draft").result.candidate.date, "2026-12-01");
  assert.equal(stepOf(result, "forecast").result.startDate, "2026-12-01");
  at("2026-12-01T16:00:15.000Z");
  const retried = harness.submit(owner, input, "midnight-1");
  const read = harness.task(owner, result.id);
  assert.equal(retried.id, result.id);
  for (const item of [retried, read]) {
    assert.equal(stepOf(item, "draft").result.candidate.date, "2026-12-01");
    assert.equal(stepOf(item, "forecast").result.startDate, "2026-12-01");
  }
});

test("撤销共享后旧任务重读隐藏结果，且另一个人无法读取任务或进度", (t) => {
  const { harness, finance, account, at } = fixture(t);
  const grant = finance.grantAccount(owner, { accountId: account.id, userId: member, permissions: ["view"] });
  const input = { ...submission, text: "日用账户还剩多少余额", accountIds: [account.id] };
  const result = harness.submit(member, input, "member-balance-1");
  assert.equal(result.status, "complete");
  assert.equal(stepOf(result, "balance").result.totalAvailableMinor, 420000);
  const firstPage = harness.events(member, result.id, { limit: 1 });
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.events[0].status, "queued");
  const secondPage = harness.events(member, result.id, { after: firstPage.cursor, limit: 1 });
  assert.equal(secondPage.hasMore, false);
  assert.equal(secondPage.events[0].status, "ready");
  assert.throws(() => harness.task(owner, result.id), { status: 404, code: "task_not_found" });
  assert.throws(() => harness.events(owner, result.id), { status: 404, code: "task_not_found" });
  at("2026-12-01T02:02:00.000Z");
  finance.revokeAccount(owner, { grantId: grant.id, version: grant.version });
  const delta = harness.events(member, result.id, { after: secondPage.cursor });
  assert.deepEqual(delta.events.map(({ status }) => status), ["needs_review"]);
  assert.equal(delta.events[0].date, "2026-12-01T02:02:00.000Z");
  assert.equal(delta.hasMore, false);
  assert.doesNotMatch(JSON.stringify(delta), /420000|个人日用/);
  assert.deepEqual(harness.events(member, result.id, { after: delta.cursor }), {
    id: result.id, events: [], cursor: delta.cursor, hasMore: false,
  });
  assert.throws(() => harness.events(member, result.id, { after: "invalid" }), { status: 422, code: "invalid_task_cursor" });
  const read = harness.task(member, result.id);
  assert.equal(read.status, "needs_review");
  assert.equal(stepOf(read, "balance").status, "needs_review");
  assert.equal(stepOf(read, "balance").result, undefined);
  assert.doesNotMatch(JSON.stringify(read), /420000|个人日用/);
});
