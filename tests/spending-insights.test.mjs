import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { spendingInsights } from "../src/finance-core/spending-insights.mjs";
import { createProduct } from "../src/product-server.mjs";

const owner = "insight-owner";
const date = "2026-12-21";
const clock = () => new Date("2026-12-20T16:30:00.000Z");
const byCode = (code) => (error) => error.code === code;

function service(t) {
  const finance = new FinanceService({ clock });
  t.after(() => finance.close());
  finance.bootstrap({ userId: owner });
  return finance;
}

function account(finance, name, { actor = owner, ...fields } = {}) {
  return finance.createAccount(actor, { name, openingMinor: 1_000_000, asOf: "2026-09-01", ...fields });
}

function post(finance, accountId, kind, amountMinor, fields = {}, actor = owner) {
  const key = randomUUID();
  const draft = finance.createDraft(actor, { accountId, kind, amountMinor, date, description: kind, sourceKey: key, ...fields });
  return finance.confirmDraft(actor, { draftId: draft.id, version: draft.version, confirmDigest: draft.confirmDigest, key }).transaction;
}

test("spending totals count confirmed economic movements and classify reversals using the original receipt", (t) => {
  const finance = service(t);
  const cash = account(finance, "家用现金");
  const wallet = account(finance, "另一个钱包");
  const card = account(finance, "信用卡", { kind: "credit" });
  const investment = account(finance, "普通投资", { kind: "investment" });
  const pay = post(finance, cash.id, "expense", 8651, { date: "2026-12-03", categoryId: "groceries" });
  const income = post(finance, cash.id, "income", 123456, { date: "2026-12-07", categoryId: "工资" });
  post(finance, cash.id, "reversal", 1000, { originalReceiptId: income.id, date: "2026-12-15" });
  post(finance, cash.id, "reversal", 2000, { originalReceiptId: pay.id, categoryId: "unrelated", date: "2026-12-15" });
  post(finance, cash.id, "refund", 1651, { originalReceiptId: pay.id, date: "2026-12-15" });
  post(finance, cash.id, "expense", 1000, { date: "2026-12-08" });
  post(finance, investment.id, "fee", 300, { categoryId: "verified-fee", date: "2026-12-08" });
  post(finance, investment.id, "yield", 250, { reference: "本地夹具的实际结息回执" });
  post(finance, cash.id, "transfer", 700, { targetAccountId: wallet.id });
  post(finance, cash.id, "repayment", 800, { targetAccountId: card.id });
  post(finance, cash.id, "reinvest", 900, { targetAccountId: investment.id });
  post(finance, investment.id, "external-out", 1000);
  finance.createDraft(owner, { accountId: wallet.id, amountMinor: 70_000, date, description: "未确认", kind: "expense" });
  const stableVersion = finance.dashboard(owner).dataVersion;

  const result = finance.getSpendingInsights(owner);
  assert.deepEqual([result.period, result.from, result.to, result.asOf, result.dataVersion],
    ["month", "2026-12-01", date, clock().toISOString(), stableVersion]);
  assert.equal(finance.dashboard(owner).dataVersion, stableVersion);
  assert.deepEqual(result.accounts[0], { id: cash.id, name: "家用现金", currency: "CNY", balanceSource: "self-reported", balanceAsOf: "2026-09-01" });
  assert.equal(result.groups.length, 1);
  const [group] = result.groups;
  assert.deepEqual([group.currency, group.incomeMinor, group.expenseMinor, group.refundMinor, group.netMinor, group.count], ["CNY", 122706, 7951, 1651, 116406, 8]);
  assert.deepEqual(group.categories, [
    { id: "groceries", label: "groceries", expenseMinor: 6651, count: 2 },
    { id: null, label: "未分类", expenseMinor: 1000, count: 1 },
    { id: "verified-fee", label: "verified-fee", expenseMinor: 300, count: 1 },
  ]);
  assert.deepEqual(group.incomeCategories, [
    { id: "工资", label: "工资", incomeMinor: 122456, count: 2 },
    { id: null, label: "未分类", incomeMinor: 250, count: 1 },
  ]);
  assert.deepEqual(group.trend.map(({ from, to, incomeMinor, expenseMinor, refundMinor }) => [from, to, incomeMinor, expenseMinor, refundMinor]), [
    ["2026-12-01", "2026-12-07", 123456, 8651, 0],
    ["2026-12-08", "2026-12-14", 0, 1300, 0],
    ["2026-12-15", "2026-12-21", -750, -2000, 1651],
  ]);
  const correction = group.recent.find(({ correctionOfKind }) => correctionOfKind === "expense");
  assert.equal(correction.categoryId, "groceries");
  assert.equal(correction.amountMinor, 2000);
  const selectedDetails = finance.listSpendingInsightTransactions(owner, {
    currency: "CNY", flow: "expense", categoryId: "groceries", from: "2026-12-09", to: "2026-12-15",
  });
  assert.deepEqual(selectedDetails.transactions.map(({ kind, correctionOfKind }) => [kind, correctionOfKind]), [["reversal", "expense"]]);
  assert.ok(group.recent.every(({ kind }) => !["repayment", "transfer", "external-out", "reinvest"].includes(kind)));
  assert.deepEqual(finance.getSpendingInsights(owner, { accountIds: [wallet.id] }).groups, []);
});

test("month, previous month and a 90-day inclusive range produce complete clipped Shanghai buckets", (t) => {
  const finance = service(t);
  const cash = account(finance, "日用");
  const original = post(finance, cash.id, "expense", 500, { date: "2026-09-22", categoryId: "actual" });
  post(finance, cash.id, "expense", 70, { date: "2026-09-23" });
  post(finance, cash.id, "income", 800, { date: "2026-10-01" });
  post(finance, cash.id, "expense", 370, { date: "2026-11-30" });
  post(finance, cash.id, "reversal", 500, { date, originalReceiptId: original.id });

  const lastMonth = finance.getSpendingInsights(owner, { period: "previous-month" });
  assert.deepEqual([lastMonth.from, lastMonth.to, lastMonth.groups[0].expenseMinor], ["2026-11-01", "2026-11-30", 370]);
  assert.deepEqual(lastMonth.groups[0].trend.at(-1), { label: "11-29–11-30", from: "2026-11-29", to: "2026-11-30", incomeMinor: 0, expenseMinor: 370, refundMinor: 0 });
  const recent = finance.getSpendingInsights(owner, { period: "days-90" });
  assert.deepEqual([recent.from, recent.to], ["2026-09-23", date]);
  assert.deepEqual(recent.groups[0].trend.map(({ label, from, to }) => [label, from, to]), [
    ["2026-09", "2026-09-23", "2026-09-30"], ["2026-10", "2026-10-01", "2026-10-31"],
    ["2026-11", "2026-11-01", "2026-11-30"], ["2026-12", "2026-12-01", date],
  ]);
  assert.deepEqual([recent.groups[0].expenseMinor, recent.groups[0].incomeMinor, recent.groups[0].count], [-60, 800, 4]);
  assert.equal(recent.groups[0].categories.find(({ id }) => id === "actual").expenseMinor, -500);
  assert.throws(() => finance.getSpendingInsights(owner, { period: "everything" }), byCode("invalid_insight_period"));
});

test("default and explicit account scopes require both report permission and readable transactions", (t) => {
  const finance = service(t);
  const invitation = finance.createInvitation(owner, { userId: "insight-guest" });
  finance.acceptInvitation("insight-guest", { token: invitation.token });
  const hidden = account(finance, "不可供报告的账户");
  const authorized = account(finance, "获准纳入报告");
  const viewOnly = account(finance, "只有余额授权");
  const foreign = account(finance, "外币原值", { currency: "USD", kind: "investment", analysisOnly: true });
  const guest = account(finance, "访客私账", { actor: "insight-guest" });
  const original = post(finance, authorized.id, "expense", 621, { categoryId: "shared", description: "共享范围事项" });
  post(finance, authorized.id, "reversal", 121, { originalReceiptId: original.id });
  post(finance, hidden.id, "expense", 1900, { description: "不能泄露的说明" });
  post(finance, viewOnly.id, "expense", 999);
  post(finance, guest.id, "income", 23, {}, "insight-guest");
  finance.grantAccount(owner, { accountId: hidden.id, userId: "insight-guest", permissions: ["read"], purposes: ["finance"] });
  finance.grantAccount(owner, { accountId: viewOnly.id, userId: "insight-guest", permissions: ["view"], purposes: ["report"] });
  const grant = finance.grantAccount(owner, { accountId: authorized.id, userId: "insight-guest", permissions: ["read"], purposes: ["report"] });

  const received = finance.getSpendingInsights("insight-guest");
  assert.deepEqual(received.accounts.map(({ id }) => id), [authorized.id, guest.id]);
  assert.deepEqual([received.groups[0].incomeMinor, received.groups[0].expenseMinor], [23, 500]);
  assert.doesNotMatch(JSON.stringify(received), /不能泄露的说明|不可供报告的账户|只有余额授权/u);
  assert.throws(() => finance.getSpendingInsights(owner, { accountId: guest.id }), byCode("not_found"));
  assert.throws(() => finance.getSpendingInsights("insight-guest", { accountId: hidden.id }), byCode("not_found"));
  assert.throws(() => finance.getSpendingInsights("insight-guest", { accountId: viewOnly.id }), byCode("forbidden"));
  const reportFilter = { currency: "CNY", accountId: authorized.id, flow: "expense" };
  assert.equal(finance.listSpendingInsightTransactions("insight-guest", reportFilter).count, 2);
  assert.throws(() => finance.listSpendingInsightTransactions("insight-guest", { ...reportFilter, accountId: viewOnly.id }), byCode("forbidden"));
  assert.deepEqual(finance.getSpendingInsights(owner, { accountId: foreign.id }).accounts, []);
  assert.deepEqual(finance.getSpendingInsights("insight-guest", { accountId: authorized.id })
    .availableAccounts.map(({ id }) => id), [authorized.id, guest.id]);
  finance.revokeAccount(owner, { grantId: grant.id, version: grant.version });
  assert.throws(() => finance.getSpendingInsights("insight-guest", { accountId: authorized.id }), byCode("not_found"));
  assert.throws(() => finance.listSpendingInsightTransactions("insight-guest", reportFilter), byCode("not_found"));
  const updated = finance.getSpendingInsights("insight-guest", { accountId: guest.id });
  assert.deepEqual(updated.availableAccounts.map(({ id }) => id), [guest.id]);
  assert.equal(updated.groups[0].expenseMinor, 0);
});

test("even a mixed-currency imported snapshot preserves separate currency groups with no combined total", () => {
  const owners = { ownerId: owner, kind: "cash", asOf: "2026-11-30", source: "statement" };
  const accounts = [{ ...owners, id: "cash-cny", name: "人民币", currency: "CNY" }, { ...owners, id: "cash-usd", name: "美元", currency: "USD" }];
  const transactions = accounts.map(({ id: accountId, currency }, index) => ({
    kind: "expense", id: "paid-" + index, accountId, currency, amountMinor: index ? 301 : 1001, date,
    categoryId: "common", description: "原币消费", recordedAt: clock().toISOString(), ownerId: owner,
    legs: [{ accountId, signedMinor: index ? -301 : -1001 }],
  }));
  const result = spendingInsights({ version: 1, accounts, grants: [], transactions }, owner, {}, clock().toISOString(), date);
  assert.deepEqual(result.groups.map(({ currency, expenseMinor, netMinor }) => [currency, expenseMinor, netMinor]), [["CNY", 1001, -1001], ["USD", 301, -301]]);
  assert.equal(result.expenseMinor, undefined);
});

test("all confirmed rows contribute beyond 100 and the recent list is bounded", (t) => {
  const finance = service(t);
  const cash = account(finance, "多页流水");
  for (let index = 0; index < 105; index += 1) post(finance, cash.id, "expense", index + 1, { categoryId: "known" });
  const page = finance.listTransactions(owner, { limit: 100 });
  assert.equal(page.transactions.length, 100);
  assert.ok(page.nextCursor);
  const { groups: [group] } = finance.getSpendingInsights(owner, { accountId: cash.id });
  assert.equal(group.count, 105);
  assert.equal(group.expenseMinor, 5565);
  assert.equal(group.categories[0].count, 105);
  assert.equal(group.recent.length, 8);
  const filters = { accountId: cash.id, currency: "CNY", flow: "expense", categoryId: "known" };
  const ids = new Set();
  let slice = finance.listSpendingInsightTransactions(owner, filters);
  const sizes = [];
  while (true) {
    assert.equal(slice.count, 105);
    sizes.push(slice.transactions.length);
    for (const row of slice.transactions) ids.add(row.id);
    if (!slice.nextCursor) break;
    assert.throws(() => finance.listSpendingInsightTransactions(owner, { ...filters, flow: "income", cursor: slice.nextCursor }), byCode("stale_cursor"));
    slice = finance.listSpendingInsightTransactions(owner, { ...filters, cursor: slice.nextCursor });
  }
  assert.deepEqual(sizes, [20, 20, 20, 20, 20, 5]);
  assert.equal(ids.size, 105);
});

test("the HTTP GET authenticates and supports actual account selectors, invalid period and an empty valid period", async (t) => {
  const { server, finance } = createProduct({ allowRegistration: true, clock });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(base + "/v1/insights")).status, 401);
  assert.equal((await fetch(base + "/v1/insights/transactions?currency=CNY")).status, 401);
  const registered = await fetch(base + "/v1/auth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "分析夹具", email: randomUUID() + "@example.test", password: "fixture-password-2026", adult: true }),
  });
  assert.equal(registered.status, 201);
  const Cookie = registered.headers.get("set-cookie").split(";", 1)[0];
  const { user: { id: actor } } = await registered.json();
  finance.bootstrap({ userId: actor });
  const first = account(finance, "分类一", { actor });
  const second = account(finance, "分类二", { actor });
  post(finance, first.id, "expense", 356, {}, actor);
  post(finance, second.id, "income", 123, {}, actor);
  const request = (path) => fetch(base + path, { headers: { Cookie } });
  const selected = await request(`/v1/insights?period=month&accountId=${first.id}&accountId=${second.id}`);
  assert.equal(selected.status, 200);
  const result = await selected.json();
  assert.deepEqual(result.accounts.map(({ id }) => id), [first.id, second.id]);
  assert.equal(result.groups[0].netMinor, -233);
  const detail = await request(`/v1/insights/transactions?currency=CNY&flow=expense&categoryId=&accountId=${first.id}`);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.deepEqual(detailBody.transactions.map(({ amountMinor }) => amountMinor), [356]);
  assert.equal(detailBody.nextCursor, null);
  assert.equal((await request("/v1/insights/transactions?currency=CNY&from=2026-11-30")).status, 422);
  const unknown = await request("/v1/insights?accountId=missing-account");
  assert.equal(unknown.status, 404);
  assert.equal((await request("/v1/insights?period=BROKEN")).status, 422);
  const empty = await request(`/v1/insights?period=previous-month&accountId=${first.id}`);
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).groups, []);
});
