import assert from "node:assert/strict";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";
import { matchStatementLedger, statementPreview, supportedStatementFormats } from "../src/service/statements.mjs";

const DAY = "2026-12-01";
const JSON_FORMAT = "chicken-egg-booked-json-v1";
const actor = "owner";
const hasCode = (code) => (error) => error?.code === code;
function record(overrides = {}) {
  return { currency: "CNY", status: "settled", posted_on: DAY, posted_at: "2026-12-01T09:30:00+08:00",
    direction: "debit", amount_minor: 8650, description: "合成支出", receipt_id: "source-a", ...overrides };
}
function json(rows) { return JSON.stringify({ schema: JSON_FORMAT, transactions: rows }); }
function financeFixture(t) {
  const f = new FinanceService({ clock: () => new Date("2026-12-01T04:00:00Z") });
  t.after(() => f.close());
  f.bootstrap({ userId: actor });
  const account = f.createAccount(actor, {name:"合成日用账",openingMinor:100000});
  const createDraft = (row) => f.createDraft(actor, {
    accountId: account.id, amountMinor: row.amountMinor, date: row.date, occurredAt: row.occurredAt, kind: row.kind,
    sourceKey: row.sourceKey, originalReceiptId: row.originalReceiptId, description: row.description,
  });
  const confirm = (draft, key) => f.confirmDraft(actor, {draftId:draft.id,confirmDigest:draft.confirmDigest,version:draft.version,key});
  return { f, account, createDraft, confirm };
}

test("按 UTF-8 签名和版本选择 JSON / CSV / TSV，旧格式合计形状可继续读取", () => {
  assert.ok(supportedStatementFormats.includes(JSON_FORMAT));
  const parsed = statementPreview("\uFEFF " + json([record()]));
  assert.equal(parsed.format, JSON_FORMAT);
  assert.equal(parsed.rows[0].state, "ready");
  assert.equal(parsed.rows[0].amountMinor, 8650);
  assert.equal(parsed.rows[0].occurredAt,"2026-12-01T01:30:00.000Z");
  assert.equal(parsed.rows[0].evidence.path,"transactions[0]");
  const legacy = statementPreview('date,amount,kind,description,source_id\r\n2026-12-01,86.50,expense,"超市,A",source-a');
  assert.equal(legacy.format,"chicken-egg-csv-v1");
  assert.deepEqual(legacy.totals,{ready:1,duplicate:0,conflict:0,invalid:0,incomeMinor:0,expenseMinor:8650});
  assert.equal(statementPreview("日期\t金额\t类型\t说明\t凭证号\n2026-12-01\t86.50\t支出\t超市\tsource-a").format,"chicken-egg-tsv-cn-v1");
  assert.throws(()=>statementPreview(JSON.stringify({schema:"unspecified",transactions:[record()]})),hasCode("unexpected_statement_schema"));
  assert.throws(()=>statementPreview("# heading\nrandom,unverified"),hasCode("unknown_statement_format"));
});

test("JSON 仅有可确认的已结人民币流水；缺来源、待结、冲突和坏行逐项提示", () => {
  const payload = json([
    record(),
    record({description:"同源的银行显示不同"}),
    record({receipt_id:"conflict-a"}),
    record({receipt_id:"conflict-a",amount_minor:9000}),
    record({receipt_id:null}),
    record({receipt_id:"still waiting",status:"pending"}),
    record({receipt_id:"bad currency",currency:"USD"}),
    record({receipt_id:"impossible date",posted_on:"2026-11-31"}),
    record({receipt_id:"bad timestamp",posted_at:"2026-12-01T23:30:00-08:00"}),
    record({receipt_id:"bad signed direction",direction:"debit",kind:"refund"}),
    record({receipt_id:"bad precision",amount_minor:0.5}),
  ]);
  const preview = statementPreview(payload,JSON_FORMAT);
  assert.deepEqual(preview.rows.map(({state})=>state),[
    "ready","duplicate","conflict","conflict","needs-edit","needs-edit","invalid","invalid","invalid","invalid","invalid",
  ]);
  assert.equal(preview.totals.ready,1);
  assert.equal(preview.reconciliation.needsEdit,2);
  assert.equal(preview.reconciliation.documentAmountsComplete,false);
  assert.equal(preview.totals.expenseMinor,8650);
  assert.match(preview.rows[4].reason,/缺少机构流水编号/);
  assert.match(preview.rows[5].reason,/尚未结算/);
});

test("跨格式原机构编号只入账一次，匹配阶段只读，改金额时送去核对", (t) => {
  const { f, account, createDraft, confirm } = financeFixture(t);
  const legacy = statementPreview("date,amount,kind,description,source_id\n2026-12-01,86.50,expense,旧格式证据,source-a");
  const draft = createDraft(legacy.rows[0]);
  assert.equal(f.getBalances(actor).totalAvailableMinor,100000);
  const settled = confirm(draft,"settle-legacy");
  const intake = statementPreview(json([record(), record({receipt_id:"source-b"})]),JSON_FORMAT);
  const projection = f.listTransactions(actor,{accountId:account.id}).transactions;
  const matched = matchStatementLedger(intake,projection);
  assert.deepEqual(matched.rows.map(({state})=>state),["matched","ready"]);
  assert.equal(matched.rows[0].receiptId,settled.receiptId);
  assert.equal(matched.reconciliation.matched,1);
  assert.equal(f.listTransactions(actor).transactions.length,1);

  // Even if a concurrently generated draft was not annotated, authoritative confirmation deduplicates it.
  const concurrent = createDraft(intake.rows[0]);
  assert.equal(confirm(concurrent,"settle-json").receiptId,settled.receiptId);
  assert.equal(f.listTransactions(actor).transactions.length,1);
  assert.equal(f.getBalances(actor).totalAvailableMinor,91350);
  const altered = statementPreview(json([record({amount_minor:8651})]),JSON_FORMAT);
  assert.equal(matchStatementLedger(altered,projection).rows[0].state,"conflict");
});

test("只有已核对的同账原付款可以提供退款关联，预览不写账", (t) => {
  const {f,account,createDraft,confirm} = financeFixture(t);
  const input = statementPreview(json([record({ direction:"credit",kind:"refund",receipt_id:"r1",
    original_receipt_id:"purchase-p1",amount_minor:2000 })]),JSON_FORMAT);
  assert.equal(input.rows[0].state,"needs-edit");
  assert.equal(matchStatementLedger(input,[]).rows[0].state,"needs-edit");
  const purchase = statementPreview(json([record({receipt_id:"purchase-p1"})]),JSON_FORMAT);
  const original = confirm(createDraft(purchase.rows[0]),"paid-course");
  const matched = matchStatementLedger(input,f.listTransactions(actor,{accountId:account.id}).transactions);
  assert.equal(matched.rows[0].state,"ready");
  assert.equal(matched.rows[0].originalReceiptId,original.receiptId);
  assert.equal(f.listTransactions(actor).transactions.length,1);
  confirm(createDraft(matched.rows[0]),"confirm-refund");
  assert.equal(f.getBalances(actor).totalAvailableMinor,93350);
  assert.equal(matchStatementLedger(input,f.listTransactions(actor,{accountId:account.id}).transactions).rows[0].state,"matched");
});

test("拒绝无效文件、整体行数／字节边界及自相矛盾旧格式", () => {
  assert.throws(()=>statementPreview("{ invalid",JSON_FORMAT),hasCode("invalid_statement_json"));
  assert.throws(()=>statementPreview(json([]),JSON_FORMAT),hasCode("no_statement_rows"));
  assert.throws(()=>statementPreview(json(Array.from({length:2501},()=>record())),JSON_FORMAT),hasCode("too_many_rows"));
  assert.throws(()=>statementPreview("x".repeat(25_000_001),JSON_FORMAT),hasCode("statement_too_large"));
  const old = statementPreview("date,amount,kind,description,source_id\n2026-12-01,86.50,expense,第一列,ref\n2026-12-01,1,expense,不同金额,ref");
  assert.deepEqual(old.rows.map(({state})=>state),["conflict","conflict"]);
  assert.equal(old.totals.ready,0);
});
