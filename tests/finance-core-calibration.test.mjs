import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";

const date = "2026-12-01";
const has = (code) => (error) => error.code === code;
function fixture(t, options = {}) {
  let now = new Date("2026-12-01T04:00:00.000Z");
  const open = (overrides = {}) => new FinanceService({ clock: () => now, ...options, ...overrides });
  const f = open();
  t.after(() => f.close());
  f.bootstrap({ userId: "holder" });
  const account = f.createAccount("holder", {name:"开发合成账",openingMinor:100_000,asOf:"2026-11-27",key:"initial"});
  const setTime = (value) => { now = new Date(value); };
  const entry = (amountMinor, sourceKey, options = {}) => {
    const draft = f.createDraft("holder", { kind: "expense", date, accountId: account.id, amountMinor, sourceKey, description: "验证支出", ...options });
    return f.confirmDraft("holder", { draftId: draft.id, key: sourceKey }).transaction;
  };
  const view = (actor = "holder", on) => f.getBalances(actor, {accountId: account.id, on}).accounts[0];
  return { f, account, setTime, entry, view, open };
}

test("余额校准是独立依据，保留真实流水，预测从水位后只加尚未反映的发生", (t) => {
  const { f, account, entry, setTime, view } = fixture(t);
  const covered = entry(10_000,"morning", {occurredAt:"2026-12-01T10:00:00+08:00"});
  const untimedKnown = entry(2_000,"cash receipt");
  const calibration = f.calibrateBalance("holder", {
    accountId: account.id, balanceMinor: 70_000, version: view().version, key:"calibration", frozenMinor: 5_000,
  });
  assert.equal(calibration.account.balanceMinor,70_000);
  assert.equal(calibration.account.availableMinor,65_000);
  assert.ok(calibration.calibration.coveredReceiptIds.includes(untimedKnown.id));

  setTime("2026-12-01T11:00:00Z");
  const lateCovered = entry(800,"late morning", {occurredAt:"2026-12-01T11:30:00+08:00"});
  const later = entry(4_000,"new purchase", {occurredAt:"2026-12-01T13:45:00+08:00"});
  assert.deepEqual([view().balanceMinor,view().availableMinor],[66_000,61_000]);
  assert.equal(f.listTransactions("holder").transactions.length,4);
  assert.ok(f.listTransactions("holder").transactions.some((tx) => tx.id === covered.id));

  const forecast = f.forecast("holder", {startDate:date,days:2});
  const actual = forecast.baseline.days[0].events.filter((event) => event.source==="fact");
  assert.deepEqual(actual.map((event) => event.id),[later.id]);
  assert.doesNotMatch(JSON.stringify(actual),new RegExp(lateCovered.id));
  assert.equal(forecast.baseline.days[0].openingMinor,65_000);
  assert.equal(forecast.baseline.days[0].closingMinor,61_000);
  assert.equal(forecast.baseline.days[0].calibrationApplied,true);
  assert.equal(view("holder","2026-11-30").balanceMinor,100_000);
});

test("同一天无时刻的晚到流水待核，下一次明示水位覆盖后恢复已知；零值与未知有区别", (t) => {
  const { f, account, entry, setTime, view } = fixture(t);
  const first = f.calibrateBalance("holder", {
    accountId:account.id,balanceMinor:70_000,version:1,key:"snapshot",source:"sure",sourceWatermark:"bank-10",
    coveredSourceKeys:["upstream-later-import"],
  });
  setTime("2026-12-01T11:00:00Z");
  entry(8_000,"upstream-later-import");
  assert.equal(view().balanceMinor,70_000);

  const ambiguous = entry(5_000,"unknown accounting time");
  assert.equal(view().balanceStatus,"needs-reconciliation");
  assert.equal(view().balanceMinor,null);
  assert.equal(view().knownBalanceMinor,70_000);
  assert.deepEqual(view().pendingReceiptIds,[ambiguous.id]);
  const forecast = f.forecast("holder",{startDate:date,days:1});
  assert.equal(forecast.baseline.days[0].closingMinor,null);
  assert.equal(forecast.coverage.complete,false);
  assert.deepEqual(forecast.coverage.unsettled,[{accountId:account.id,on:date}]);
  assert.throws(()=>f.calibrateBalance("holder",{
    accountId:account.id,balanceMinor:40_000,version:1,key:"stale",
  }),has("stale_version"));

  const next = f.calibrateBalance("holder", {
    accountId:account.id,balanceMinor:0,version:view().version,source:"statement",sourceKey:"closing ledger",
    coveredReceiptIds:[ambiguous.id],key:"corrected",
  });
  assert.notEqual(next.calibration.id,first.calibration.id);
  assert.deepEqual([view().balanceMinor,view().balanceStatus],[0,"known"]);
  assert.equal(f.getBalances("holder",{accountId:account.id}).totalAvailableMinor,0);
  f.calibrateBalance("holder",{accountId:account.id,balanceMinor:null,version:view().version,key:"unknown"});
  assert.deepEqual([view().balanceMinor,view().balanceStatus],[null,"unknown"]);
});

test("相同机构依据和请求键幂等，旧时点回补和并列时刻依水位顺序可重复，重启保留", (t) => {
  const folder = mkdtempSync(join(tmpdir(),"ce-balance-test-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const {f,account,view,open} = fixture(t,{filename:join(folder,"ledger.sqlite")});
  const request = {accountId:account.id,balanceMinor:50_000,asOf:date,effectiveAt:"2026-12-01T11:00:00+08:00",
    version:1,source:"statement",sourceKey:"s1",sourceWatermark:"batch close",key:"stable"};
  const first = f.calibrateBalance("holder",request);
  assert.equal(f.calibrateBalance("holder",request).calibration.id,first.calibration.id);
  assert.equal(f.calibrateBalance("holder",{...request,key:"new transport attempt",version:2}).calibration.id,first.calibration.id);
  assert.throws(()=>f.calibrateBalance("holder",{...request,balanceMinor:40_000}),has("idempotency_conflict"));
  assert.throws(()=>f.calibrateBalance("holder",{...request,balanceMinor:40_000,key:"distinct"}),has("calibration_source_conflict"));
  const correction = f.calibrateBalance("holder",{...request,balanceMinor:49_000,version:view().version,key:"same instant",sourceKey:"s1-revised"});
  f.calibrateBalance("holder",{...request,balanceMinor:51_000,effectiveAt:"2026-12-01T10:00:00+08:00",version:view().version,key:"backfill",sourceKey:"earlier"});
  assert.equal(view().balanceMinor,49_000);
  assert.equal(view().calibration.id,correction.calibration.id);
  const reopened = open();
  t.after(()=>reopened.close());
  assert.equal(reopened.getBalances("holder",{accountId:account.id}).totalAvailableMinor,49_000);
  assert.deepEqual(reopened.listCalibrations("holder",{accountId:account.id}).calibrations.map(({balanceMinor})=>balanceMinor),[49_000,50_000,51_000]);
});

test("校准不透露其他人的凭证，拒绝错误日期/时间和不在该账户的覆盖项", (t) => {
  const { f, account, entry, view } = fixture(t);
  f.addMember("holder",{userId:"guest"});
  const other = f.createAccount("guest",{name:"另一个账户",openingMinor:10_000});
  const foreign = f.createDraft("guest",{accountId:other.id,kind:"income",amountMinor:100,description:"验证",date});
  const foreignReceipt = f.confirmDraft("guest",{draftId:foreign.id,key:"in"});
  f.grantAccount("holder",{accountId:account.id,userId:"guest",permissions:["write"]});
  const loanInput = {accountId:account.id,balanceMinor:21_000,version:view().version};
  assert.throws(()=>f.calibrateBalance("guest",{...loanInput,key:"forbidden"}),has("forbidden"));
  assert.throws(()=>f.calibrateBalance("holder",{...loanInput,key:"wrong-source",coveredReceiptIds:[foreignReceipt.id]}),has("not_found"));
  assert.throws(()=>f.calibrateBalance("holder",{...loanInput,key:"wrong-date",asOf:"2026-12-02"}),has("invalid_calibration_date"));
  assert.throws(()=>f.calibrateBalance("holder",{...loanInput,key:"wrong-instant",asOf:date,effectiveAt:"2026-11-30T08:00:00+08:00"}),has("invalid_calibration_instant"));
  const receipt = entry(200,"sensitive-receipt",{occurredAt:"2026-12-01T11:55:00+08:00"});
  assert.throws(()=>f.calibrateBalance("holder",{...loanInput,version:view().version,key:"impossible",effectiveAt:"2026-12-01T11:54:00+08:00",coveredReceiptIds:[receipt.id]}),has("invalid_coverage"));
  const result=f.calibrateBalance("holder",{...loanInput,version:view().version,source:"sure",sourceWatermark:"secret-stable-shape",key:"valid"});
  assert.equal(view("guest").calibration.id,result.calibration.id);
  assert.doesNotMatch(JSON.stringify(view("guest")),/secret-stable-shape/);
  assert.equal(f.listCalibrations("guest",{accountId:account.id}).calibrations[0].coveredReceiptIds,undefined);
});

test("跨日预测在已观测的日期重算账户日历，不重放已被覆盖的内部转账", (t) => {
  const { f, account, entry, setTime, view } = fixture(t);
  const other = f.createAccount("holder",{name:"其它",asOf:"2026-11-27",openingMinor:50_000});
  const payment = entry(10_000,"earlier transfer",{
    date:"2026-11-30",kind:"transfer",targetAccountId:other.id,occurredAt:"2026-11-30T09:00:00+08:00",
  });
  f.calibrateBalance("holder",{accountId:account.id,balanceMinor:85_000,version:view().version,key:"today anchor"});
  setTime("2026-12-02T04:00:00Z");
  f.calibrateBalance("holder",{accountId:other.id,balanceMinor:65_000,version:f.getBalances("holder",{accountId:other.id}).accounts[0].version,key:"day 2 anchor"});
  const result=f.forecast("holder",{startDate:"2026-11-30",days:3});
  assert.deepEqual(result.baseline.days.map(({closingMinor})=>closingMinor),[150_000,145_000,150_000]);
  assert.equal(result.baseline.days[0].events.find((row)=>row.id===payment.id)?.signedMinor,0);
  assert.equal(result.baseline.days[1].calibrationApplied,true);
  assert.equal(result.baseline.days[2].calibrationApplied,true);
});
