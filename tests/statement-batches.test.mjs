import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createProduct } from "../src/product-server.mjs";

const clock = () => new Date("2026-12-31T14:00:00Z");
const date = (day) => "2026-12-" + String(day).padStart(2, "0");

async function product(t) {
  const { server, finance } = createProduct({ database: { finance: ":memory:", product: ":memory:" }, allowRegistration: true, clock });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie;
  async function call(path, { body, status = 200, key = randomUUID() } = {}) {
    const response = await fetch(base + path, { method: body == null ? "GET" : "POST",
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body == null ? {} : { "Content-Type": "application/json", "Idempotency-Key": key }) },
      ...(body == null ? {} : { body: JSON.stringify(body) }) });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";", 1)[0];
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result).slice(0, 1200));
    return result;
  }
  const { user } = await call("/v1/auth/register", { body: { name: "婴幼儿消费合成用例", adult: true,
    email: randomUUID() + "@example.test", password: "synthetic-statement-test-password" }, status: 201 });
  await call("/v1/households", { body: { householdName: "隔离夹具" }, status: 201 });
  const account = await call("/v1/accounts", { body: { name: "测试现金账户", openingMinor: 1_500_000, asOf: date(1) }, status: 201 });
  const preview = (transactions) => call("/v1/intakes", { body: { accountId: account.id, type: "statement", format: "auto",
    text: JSON.stringify({ schema: "chicken-egg-booked-json-v1", transactions }) }, status: 201 });
  const batch = (intake, ids, key, status = 201) => call(`/v1/intakes/${intake.id}/drafts`, { body: { ids }, key, status });
  const current = (intake) => call(`/v1/intakes/${intake.id}`);
  const confirm = ({ draft }, key) => call(`/v1/drafts/${draft.id}/confirm`, { body: { version: draft.version, confirmDigest: draft.confirmDigest }, key });
  return { call, preview, batch, current, confirm, finance, actor: user.id, account };
}

function expense(index, extra = {}) {
  const types = ["纸尿裤", "辅食", "出行"];
  const category = types[index % types.length];
  return { currency: "CNY", status: "settled", posted_on: date(Math.floor(index / 6) + 1),
    direction: "debit", kind: "expense", amount_minor: 1700 + index * 33, description: `${category}合成回执 ${index}`, category_id: category,
    receipt_id: "baby-expense-" + index, ...extra };
}

async function confirmAll(records, confirm, prefix) {
  const settled = [];
  for (let start = 0; start < records.length; start += 8) {
    settled.push(...await Promise.all(records.slice(start, start + 8).map((item, index) => confirm(item, prefix + (start + index)))));
  }
  return settled;
}

test("180 expenses and 12 linked refunds import in bounded chunks with stable batch replay and exact analysis", async (t) => {
  const { call, preview, batch, current, confirm } = await product(t);
  const expenses = Array.from({ length: 180 }, (_, index) => expense(index));
  const refunds = Array.from({ length: 12 }, (_, index) => {
    const original = expenses[index * 7];
    return { currency: "CNY", status: "settled", posted_on: date(19 + index),
      direction: "credit", kind: "refund", description: "合成原路退款 " + index, amount_minor: Math.floor(original.amount_minor / 4),
      original_receipt_id: original.receipt_id, receipt_id: "baby-refund-" + index };
  });
  const sheet = await preview([...expenses, ...refunds]);
  const payable = sheet.rows.filter(({ state }) => state === "ready").map(({ id }) => id);
  assert.equal(payable.length, 180);
  assert.equal(sheet.reconciliation.needsEdit, 12);
  assert.equal((await batch(sheet, payable, "invalid-over-100", 422)).code, "choose_statement_rows");
  assert.equal((await batch(sheet, [sheet.rows.at(-1).id], "unlinked-actual-refund", 422)).code, "row_not_ready");
  const firstIds = payable.slice(0, 100);
  const [first, replay] = await Promise.all([batch(sheet, firstIds, "baby-month-first"), batch(sheet, firstIds, "baby-month-first")]);
  assert.deepEqual(first.drafts.map(({ draft }) => draft.id), replay.drafts.map(({ draft }) => draft.id));
  assert.equal((await batch(sheet, [firstIds[0], payable[100]], "baby-month-first", 409)).code, "different_request");
  const second = await batch(sheet, payable.slice(100), "baby-month-second");
  assert.equal(second.drafts.length, 80);
  assert.deepEqual((await call("/v1/insights?period=month")).groups, []);
  const paid = await confirmAll([...first.drafts, ...second.drafts], confirm, "confirm-expense-");
  assert.equal(new Set(paid.map(({ receiptId }) => receiptId)).size, 180);
  const afterPosting = await batch(sheet, firstIds, "baby-month-first");
  assert.deepEqual(afterPosting.drafts.map(({ draft }) => draft.receiptId), paid.slice(0, 100).map(({ receiptId }) => receiptId));
  const view = await current(sheet);
  assert.equal(view.reconciliation.matched, 180);
  assert.equal(view.totals.ready, 12);
  assert.equal(view.draftBatches, undefined);
  assert.equal(view.draftByRow, undefined);
  const readyRefunds = view.rows.filter(({ state }) => state === "ready");
  assert.ok(readyRefunds.every(({ originalReceiptId }) => originalReceiptId));
  const refundDrafts = (await batch(sheet, readyRefunds.map(({ id }) => id), "baby-month-refunds")).drafts;
  const duplicateRefund = await Promise.all([confirm(refundDrafts[0], "confirm-refund-0"), confirm(refundDrafts[0], "confirm-refund-0")]);
  assert.equal(duplicateRefund[0].receiptId, duplicateRefund[1].receiptId);
  const paidRefunds = await confirmAll(refundDrafts, confirm, "confirm-refund-");
  assert.equal(new Set(paidRefunds.map(({ receiptId }) => receiptId)).size, 12);
  const expenseMinor = expenses.reduce((total, row) => total + row.amount_minor, 0);
  const refundMinor = refunds.reduce((total, row) => total + row.amount_minor, 0);
  const { groups: [group] } = await call("/v1/insights?period=month");
  assert.deepEqual([group.count, group.expenseMinor, group.refundMinor, group.netMinor], [192, expenseMinor, refundMinor, refundMinor - expenseMinor]);
  assert.deepEqual(new Set(group.categories.map(({ id }) => id)), new Set(["出行", "辅食", "纸尿裤"]));
  assert.ok(group.categories.every(({ count }) => count === 60));
  assert.equal((await call("/v1/balances")).totalAvailableMinor, 1_500_000 - expenseMinor + refundMinor);
  assert.equal((await current(sheet)).reconciliation.matched, 192);
});

test("partial batches preserve successful and legacy drafts while retrying the exact original row IDs", async (t) => {
  const { call, preview, batch, current, finance, actor, account } = await product(t);
  const original = expense(0);
  const sheet = await preview([original, expense(1, { posted_on: "2026-11-30" }), expense(2)]);
  const legacy = finance.createDraft(actor, { accountId: account.id, date: original.posted_on, amountMinor: original.amount_minor,
    kind: "expense", description: original.description, sourceKey: original.receipt_id, artifactId: sheet.id, reference: "账单第 1 行" });
  const { drafts } = await batch(sheet, ["line-1", "line-2", "line-3"], "partial-original-batch");
  assert.deepEqual(drafts.map(({ id }) => id), ["line-1", "line-2", "line-3"]);
  assert.equal(drafts[0].draft.id, legacy.id);
  assert.equal(drafts[1].error, "before_opening_balance");
  const refreshed = await current(sheet);
  assert.deepEqual(refreshed.rows.map(({ draftId }) => draftId), [legacy.id, undefined, drafts[2].draft.id]);
  const resumed = await batch(sheet, ["line-3", "line-2", "line-1"], "partial-original-batch");
  assert.equal(resumed.drafts[0].draft.id, drafts[2].draft.id);
  assert.equal(resumed.drafts[1].error, "before_opening_balance");
  assert.equal(resumed.drafts[2].draft.id, legacy.id);
  assert.equal((await call("/v1/drafts")).drafts.length, 2);
  assert.deepEqual((await call("/v1/insights?period=month")).groups, []);
});
