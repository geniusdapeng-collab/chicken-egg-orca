import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { FinanceService } from "../src/finance-core/index.mjs";

const owner = "a";
const day = "2026-12-01";
const clock = () => new Date("2026-12-01T01:00:00Z");
function service(t, filename) {
  const value = new FinanceService({ clock, filename });
  t.after(() => value.close());
  value.bootstrap({ userId: owner, name: "户主", householdName: "家庭" });
  return value;
}
const has = (code) => (error) => error.code === code;
const account = (f, name = "家用", openingMinor = 420000, options) => f.createAccount(owner, { name, openingMinor, ...options });
function post(f, accountId, amountMinor, kind, key, options) {
  const draft = f.createDraft(owner, { accountId, date: day, amountMinor, kind, description: "账务样例", sourceKey: key, ...options });
  return f.confirmDraft(owner, { draftId: draft.id, version: draft.version, confirmDigest: draft.confirmDigest, key }).transaction;
}

test("T19：预览、待办、实付分别落账；原移交意图与同源凭证各只处理一次", (t) => {
  const f = service(t);
  const cash = account(f);
  const fields = { transferIntentId: "F01-class-1", item: "先上 1 节课", amountMinor: 10000, dueOn: day, accountId: cash.id };
  const preview = f.createBridgePreview(owner, fields);
  assert.equal(f.createBridgePreview(owner, fields).id, preview.id);
  assert.equal(preview.facts.availableMinor, 420000);
  assert.equal(f.listPlans(owner).plans.length, 0);
  const input = { previewId: preview.id, version: preview.version, key: "confirm", confirmDigest: preview.confirmDigest, realSnapshotVersion: preview.realSnapshotVersion };
  const first = f.confirmBridgePreview(owner, input);
  const retry = f.confirmBridgePreview(owner, { ...input, key: "confirm from second tab" });
  assert.equal(first.planId, retry.planId);
  assert.equal(f.dashboard(owner).totalAvailableMinor, 420000);
  assert.equal(f.listPlans(owner).plans.length, 1);
  const tx = post(f, cash.id, 10000, "expense", "receipt-1", { planId: first.planId });
  const duplicate = f.createDraft(owner, { accountId: cash.id, date: day, amountMinor: 10000, kind: "expense", description: "银行记录", sourceKey: "receipt-1" });
  assert.equal(f.confirmDraft(owner, { draftId: duplicate.id, version: 1, key:"same bank receipt" }).receiptId, tx.id);
  assert.equal(f.dashboard(owner).totalAvailableMinor, 410000);
  assert.equal(f.getPlan(owner, { planId: first.planId }).remainingMinor, 0);
  assert.equal(f.listTransactions(owner).transactions.length, 1);
  assert.equal(f.getTransaction(owner, { receiptId: tx.id }).evidence.length, 1);
  const independent = f.createBridgePreview(owner, { ...fields, transferIntentId: "F01-class-2" });
  assert.notEqual(f.confirmBridgePreview(owner, { previewId: independent.id, key: "second payment" }).planId, first.planId);
});

test("T03：含凭证的草稿版本失效、主动冻结、重试键冲突和原来源冲突", (t) => {
  const f = service(t);
  const cash = account(f);
  const fields = { accountId: cash.id, date: day, amountMinor: 8650, kind: "expense", description: "菜场", sourceKey: "fresh" };
  const draft = f.createDraft(owner, fields);
  const updated = f.updateDraft(owner, { draftId: draft.id, version: 1, changes: { amountMinor: 9600 } });
  assert.throws(() => f.confirmDraft(owner, { draftId: draft.id, version: 1, key: "stale" }), has("stale_version"));
  assert.throws(() => f.prepareConfirmation(owner, { draftId: draft.id, version: 2, key: "bad", confirmDigest: draft.confirmDigest }), has("stale_draft_digest"));
  const frozen = f.prepareConfirmation(owner, { draftId: draft.id, version: 2, key: "external" });
  assert.equal(frozen.fields.amountMinor, 9600);
  assert.equal(frozen.sourceKey, "fresh");
  assert.throws(() => f.updateDraft(owner, { draftId: draft.id, version: 2, changes: { amountMinor: 9700 } }), has("draft_frozen"));
  const receipt = f.confirmDraft(owner, { draftId: draft.id, version: 2, key: "external", confirmDigest: updated.confirmDigest, remoteReceipt: { id: "sure-1", entryId: "e" } });
  assert.equal(receipt.transaction.remoteReceipt.id, "sure-1");
  assert.equal(f.confirmDraft(owner, { draftId: draft.id, version: 2, key: "external" }).receiptId, receipt.receiptId);
  const sameAmountNewSource = f.createDraft(owner, { ...fields, amountMinor: 9600, sourceKey: "independent" });
  assert.throws(() => f.confirmDraft(owner, { draftId: sameAmountNewSource.id, key: "external" }), has("idempotency_conflict"));
  f.confirmDraft(owner, { draftId: sameAmountNewSource.id, key: "independent" });
  const incorrect = f.createDraft(owner, fields);
  assert.throws(() => f.confirmDraft(owner, { draftId: incorrect.id, key: "incorrect bank source" }), has("source_conflict"));
  assert.equal(f.listTransactions(owner).transactions.length, 2);
});

test("T06：成员本人接受，管理员不能读私账，撤权后禁用旧游标、旧预览与待确认", (t) => {
  const f = service(t);
  f.bootstrap({ userId: "outside" });
  const invitation = f.createInvitation(owner, { userId: "guest" });
  assert.throws(() => f.getInvitation("outsider", { token: invitation.token }), has("not_found"));
  assert.deepEqual(f.getInvitation("guest", { token: invitation.token }).sharedAccounts, []);
  assert.equal(f.acceptInvitation("guest", { token: invitation.token }).member.id, "guest");
  assert.equal(f.acceptInvitation("guest", { token: invitation.token }).member.id, "guest");
  const ownAccount = account(f);
  const guestAccount = f.createAccount("guest", { name: "私人家账", openingMinor: 200000 });
  const first = post(f, ownAccount.id, 100, "expense", "A");
  post(f, ownAccount.id, 200, "expense", "B");
  assert.throws(() => f.getBalances(owner, { accountId: guestAccount.id }), has("not_found"));
  assert.throws(() => f.getBalances("outside", { accountId: ownAccount.id }), has("not_found"));
  const grant = f.grantAccount(owner, { accountId: ownAccount.id, userId: "guest", permissions: ["write"] });
  assert.equal(f.getTransaction("guest", { receiptId: first.id }).sourceKey, null);
  assert.deepEqual(f.exportFinance("guest").balances.accounts.map(({id}) => id), [guestAccount.id]);
  const page = f.listTransactions("guest", { accountId: ownAccount.id, limit: 1 });
  const draft = f.createDraft("guest", { accountId: ownAccount.id, date: day, amountMinor: 60, kind: "expense", description: "准备核对" });
  assert.equal(f.listDrafts(owner).drafts.length, 2);
  const preview = f.createBridgePreview("guest", { transferIntentId: "open", item: "计划", dueOn: day, accountId: ownAccount.id });
  f.revokeAccount(owner, { grantId: grant.id, version: grant.version });
  assert.throws(() => f.listTransactions("guest", { cursor: page.nextCursor }), has("stale_cursor"));
  assert.throws(() => f.confirmDraft("guest", { draftId: draft.id, key: "revoked" }), has("not_found"));
  assert.throws(() => f.confirmBridgePreview("guest", { previewId: preview.id, key: "revoked" }), has("not_found"));
  f.removeMember(owner, { userId: "guest" });
  assert.deepEqual(f.dashboard("guest").accounts.map(({id}) => id), [guestAccount.id]);
  assert.equal(f.listMembers("guest").members.length, 1);
  assert.equal(f.bootstrap({userId:"guest"}).household.name,"我的个人账本");
});

test("T05：未知与零分开；双日内顺序、账户缺口与工资延后仍可试算", (t) => {
  const f = service(t);
  const cash = account(f, "起始现金", 10000);
  const richer = account(f, "另一个支付账户", 40000);
  f.createPlan(owner, { accountId: cash.id, key: "工资", description: "预期收入", kind: "income", amountMinor: 50000, date: day });
  const out = f.createPlan(owner, { accountId: cash.id, key: "义务", description: "当日必付", kind: "expense", amountMinor: 30000, date: day, mandatory: true });
  let snapshot = f.forecast(owner, { startDate: day, days: 14, floorMinor: 10000, changes: [{action: "move", planId: out.id, date: "2026-12-02"}] });
  assert.equal(snapshot.baseline.days[0].closingMinor, 70000);
  assert.equal(snapshot.accountLines.find(({accountId}) => accountId === cash.id).baseline.minimumMinor, -20000);
  assert.equal(snapshot.accountLines.find(({accountId}) => accountId === cash.id).baseline.days[0].bestOrderMinimumMinor, 10000);
  assert.equal(snapshot.accountLines.find(({accountId}) => accountId === richer.id).baseline.minimumMinor, 40000);
  assert.equal(snapshot.baseline.days[0].orderUnknown, true);
  assert.equal(snapshot.scenario.days[0].closingMinor, 100000);
  assert.equal(snapshot.baseline.days.length, 14);
  assert.equal(f.getBalances(owner, { accountId: cash.id }).totalAvailableMinor, 10000);
  const unknown = account(f, "余额未补齐", null);
  assert.equal(f.getBalances(owner, { accountId: unknown.id }).totalAvailableMinor, null);
  assert.equal(f.forecast(owner, { accountId: unknown.id }).baseline.minimumMinor, null);
  assert.deepEqual(f.forecast(owner, { accountId: unknown.id }).coverage.unknownAccountIds, [unknown.id]);
  snapshot = f.forecast(owner, { accountId: unknown.id, openingMinor: 0 });
  assert.equal(snapshot.baseline.minimumMinor, 0);
  assert.equal(f.listTransactions(owner).transactions.length, 0);
});

test("T13/T14：同账户留存、同源移动和依净收益孵化，回故障不重复增长", (t) => {
  const f = service(t);
  const cash = account(f, "备用", 100000);
  const savings = account(f, "另一日用", 0);
  const investment = account(f, "投资", 0, { kind: "investment" });
  const goal = f.createGoal(owner, { name: "👨‍👧旅行 ＜目标＞", targetMinor: 120000, key: "goal" });
  const first = f.allocateGoal(owner, { goalId: goal.id, accountId: cash.id, amountMinor: 2000, confirmed: true, key: "retain" });
  const move = post(f, cash.id, 2000, "transfer", "move", { targetAccountId: savings.id });
  const moved = f.moveAllocation(owner, { goalId: goal.id, allocationId: first.movement.allocationId, accountId: savings.id, amountMinor: 2000, sourceRef: move.id, key: "principal move" });
  assert.equal(moved.goal.principalMinor, 2000);
  assert.throws(() => f.allocateGoal(owner, { goalId: goal.id, accountId: savings.id, amountMinor: 1, sourceRef: move.id, key: "duplicate move" }), has("allocation_exceeded"));
  const yieldReceipt = post(f, cash.id, 200, "yield", "interest", { reference: "测试银行净收益", yieldComponent: "interest" });
  const egg = f.listEggs(owner).eggs[0];
  assert.equal(f.collectEgg(owner, { eggId: egg.id }).availableMinor, 200);
  assert.equal(f.collectEgg(owner, { eggId: egg.id }).collected, true);
  const proof = post(f, cash.id, 200, "reinvest", "reinvest", { targetAccountId: investment.id });
  const partial = f.hatchEgg(owner, { eggId: egg.id, goalId: goal.id, amountMinor: 60, reinvestmentReceiptId: proof.id, key: "hatch-60" });
  assert.equal(partial.egg.availableMinor, 140);
  assert.equal(f.hatchEgg(owner, { eggId: egg.id, goalId: goal.id, amountMinor: 60, reinvestmentReceiptId: proof.id, key: "hatch-60" }).hatch.id, partial.hatch.id);
  f.hatchEgg(owner, { eggId: egg.id, goalId: goal.id, amountMinor: 140, reinvestmentReceiptId: proof.id, key: "hatch-140" });
  assert.equal(f.getGoal(owner, { goalId: goal.id }).reinvestedMinor, 200);
  post(f, cash.id, 200, "reversal", "return interest", { originalReceiptId: yieldReceipt.id });
  assert.equal(f.getGoal(owner, { goalId: goal.id }).reinvestedMinor, 0);
  assert.equal(f.listEggs(owner).eggs[0].pendingReclassificationMinor, 200);
  assert.equal(f.getTransaction(owner, { receiptId: proof.id }).legs[0].signedMinor, -200);
});

test("T08：期初期末估值与范围外流量只扣一次，估值缺口仍空", (t) => {
  const f = service(t);
  const investment = account(f, "投资", 2_000_000, { asOf: "2026-11-01", kind: "investment" });
  for (const [date, valueMinor] of [["2026-11-01", 2_000_000], ["2026-11-30", 2_560_000]]) {
    f.recordValuation(owner, { accountId: investment.id, date, valueMinor, complete: true, sourceKey: date, key: date });
  }
  post(f, investment.id, 500000, "external-in", "rollover", { date: "2026-11-11" });
  const request = { accountId: investment.id, from: "2026-11-01", to: "2026-11-30" };
  assert.equal(f.getReturns(owner, request).netReturnMinor, 60000);
  post(f, investment.id, 20000, "external-out", "distribution", { date: "2026-11-30" });
  post(f, investment.id, 1500, "fee", "bank fee", { date: "2026-11-30" });
  const checked = f.getReturns(owner, request);
  assert.deepEqual([checked.netReturnMinor, checked.externalNetMinor, checked.feesMinor], [80000, 480000, 1500]);
  assert.equal(f.getReturns(owner, { ...request, from: "2026-11-02" }).netReturnMinor, null);
  assert.equal(f.listEggs(owner).eggs.length, 0);
});

test("T11：同日累计封顶 50，真实退款保留行为，主动冲减原实际", (t) => {
  const f = service(t);
  const cash = account(f);
  const create = (n) => f.createPlan(owner, { date: day, description: "计划", amountMinor: 100, accountId: cash.id, decisionId: "decision-"+n, key: "d-"+n });
  const perform = (plan) => f.reviewPlan(owner, { planId: plan.id, outcome: "not-purchased", version: plan.version, key: "r-"+plan.id });
  const a = create(1);
  perform(a);
  const b = create(2);
  const c = create(3);
  assert.equal(f.listRewards(owner).todayPoints, 45);
  perform(b);
  perform(c);
  assert.equal(f.listRewards(owner).todayPoints, 50);
  const fifth = f.listRewards(owner).rewards.find((row) => row.planId === b.id && row.stage === "reviewed");
  assert.equal(fifth.points, 5);
  assert.throws(() => f.reverseReward(owner, { rewardId: fifth.id, reason: "returned" }), has("invalid_reward_reason"));
  f.reverseReward(owner, { rewardId: fifth.id, reason: "duplicate" });
  assert.equal(f.listRewards(owner).todayPoints, 45);
  assert.equal(f.listRewards(owner).rewards.find((row) => row.planId === c.id && row.stage === "reviewed").points, 0);
});

test("余额未知与 0 可区分，信用卡还款不重复支出，数字溢出不会留下半笔交易", (t) => {
  const f = service(t);
  const cash = account(f);
  const credit = account(f, "信用卡", 0, { kind: "credit" });
  const max = account(f, "整数极限", Number.MAX_SAFE_INTEGER);
  assert.throws(() => post(f, max.id, 1, "income", "limit"), has("amount_overflow"));
  assert.equal(f.getBalances(owner, { accountId: max.id }).totalAvailableMinor, Number.MAX_SAFE_INTEGER);
  post(f, credit.id, 30000, "expense", "card purchase");
  post(f, cash.id, 20000, "repayment", "repay", { targetAccountId: credit.id });
  assert.equal(f.getBalances(owner, { accountId: credit.id }).accounts[0].liabilityMinor, 10000);
  assert.equal(f.getBalances(owner, { accountId: cash.id }).totalAvailableMinor, 400000);
  assert.equal(f.listTransactions(owner).transactions.filter((row) => row.kind === "expense").length, 1);
  assert.throws(() => f.createDraft(owner, { accountId: cash.id, date: day, kind: "expense", amountMinor: 0.01, description: "半分" }), has("invalid_amount"));
  assert.throws(() => f.createDraft(owner, { accountId: cash.id, date: "2026-02-30", kind: "expense", amountMinor: 1, description: "坏日期" }), has("invalid_date"));
});

test("双进程同时确认同一个凭证，SQLite 文件重启读回恰好一笔", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "chicken-egg-finance-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, "book.sqlite");
  const first = new FinanceService({ clock, filename });
  first.bootstrap({ userId: owner });
  const cash = account(first);
  const draft = first.createDraft(owner, { accountId: cash.id, amountMinor: 100, kind: "expense", date: day, description: "并发", sourceKey: "source" });
  first.close();
  const modulePath = new URL("../src/finance-core/index.mjs", import.meta.url).href;
  const run = () => new Promise((resolve, reject) => {
    const script = `import {FinanceService} from ${JSON.stringify(modulePath)};
    const f = new FinanceService({filename:process.argv[1],clock:()=>new Date("2026-12-01T01:00:00Z")});
    console.log(f.confirmDraft("a",{draftId:process.argv[2], key:"same",version:1}).id); f.close();`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, filename, draft.id], { stdio: ["ignore","pipe","pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => out += chunk);
    child.stderr.on("data", (chunk) => err += chunk);
    child.on("error", reject);
    child.on("close", (code) => code ? reject(new Error(err)) : resolve(out.trim()));
  });
  const values = await Promise.all([run(), run()]);
  assert.equal(values[0], values[1]);
  const rebuilt = service(t, filename);
  assert.equal(rebuilt.listTransactions(owner).transactions.length, 1);
  assert.equal(rebuilt.dashboard(owner).totalAvailableMinor, 419900);
});

test("开户幂等不重复创建，重复键拒绝变更", (t) => {
  const f = service(t);
  const input = { name: "家用", openingMinor: 0, key: "initial settings" };
  const first = f.createAccount(owner, input);
  const retry = f.createAccount(owner, input);
  assert.equal(first.id, retry.id);
  assert.throws(() => f.createAccount(owner, {...input, openingMinor: 1 }), has("idempotency_conflict"));
  assert.equal(f.listTransactions(owner).transactions.length, 0);
  assert.equal(f.dashboard(owner).accounts.length, 1);
});

test("T23：私密小队跨家庭自愿加入，同分并列，最多三天并即时退出", (t) => {
  let current = "2026-11-30";
  const f = new FinanceService({ clock: () => new Date(`${current}T01:00:00Z`) });
  t.after(() => f.close());
  f.bootstrap({ userId: owner, name: "账本真名" });
  f.bootstrap({ userId: "b", name: "另一户的真名" });
  f.bootstrap({ userId: "outsider" });
  const team = f.createTeam(owner, {name:"测试小队", key:"first team"});
  assert.equal(f.createTeam(owner, {name:"测试小队", key:"first team"}).id, team.id);
  const { code } = f.createTeamInvite(owner, {teamId:team.id});
  assert.throws(() => f.joinTeam("b", {teamId:team.id, nickname:"小鼠"}), has("not_found"));
  f.joinTeam(owner, { teamId:team.id, nickname:"小熊" });
  f.joinTeam("b", { code, nickname:"小鼠" });
  assert.throws(() => f.getTeamWeekly("outsider", {teamId:team.id}), has("not_found"));
  const act = (userId, suffix) => {
    const p = f.createPlan(userId, { description: "隐私支出", date: current, amountMinor: 18020, decisionId: suffix, key: suffix });
    return f.reviewPlan(userId, {planId:p.id, key:suffix, outcome:"not-purchased"});
  };
  const dates = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
  for (const [i,date] of dates.entries()) {
    current = date;
    act(owner, "A"+i);
    if (i < 3) act("b", "B"+i);
  }
  act(owner, "A extra same day");
  f.setTitle(owner, {title:"护窝新手"});
  f.joinTeam(owner, { teamId:team.id, nickname:"小熊", title:"护窝新手" });
  const results = f.getTeamWeekly("b", {teamId:team.id});
  assert.deepEqual(results.rows.map((row) => [row.rank,row.effectiveDays]), [[1,3],[1,3]]);
  assert.deepEqual(Object.keys(results.rows[0]).sort(), ["effectiveDays","nickname","rank","title"]);
  assert.doesNotMatch(JSON.stringify(results.rows), /账本真名|隐私支出|18020/);
  current="2026-12-07";
  assert.ok(f.getTeamWeekly(owner, {teamId:team.id}).rows.every((row) => row.effectiveDays === 0));
  f.leaveTeam("b", {teamId:team.id});
  assert.deepEqual(f.getTeamWeekly(owner, {teamId:team.id}).rows.map((row) => row.nickname), ["小熊"]);
  assert.throws(() => f.getTeamWeekly("b", {teamId:team.id}), has("not_found"));
});

test("P1/P2：时间加权按现金流切分，缺分段估值不给值，范围内转账净入金为零", (t) => {
  const f = service(t);
  const cash = account(f, "日用", 600000, {asOf:"2026-11-01"});
  const invA = account(f, "投资甲", 100000, {asOf:"2026-11-01",kind:"investment"});
  const invB = account(f, "投资乙", 0, {asOf:"2026-11-01",kind:"investment"});
  const start = "2026-11-01";
  const middle = "2026-11-15";
  const end = "2026-12-01";
  const put = (id, date, valueMinor, phase) => f.recordValuation(owner, {
    accountId:id, date, valueMinor, phase, sourceKey:[id,date,phase].join(":"), key:[id,date,phase].join(":"), complete:true,
  });
  put(invA.id, start, 100000);
  put(invB.id, start, 0);
  put(invA.id, middle, 110000, "before-flow");
  put(invA.id, middle, 210000, "after-flow");
  put(invA.id, end, 179000);
  put(invB.id, end, 10000);
  post(f, cash.id, 100000,"reinvest","invest conversion",{date:middle,targetAccountId:invA.id});
  post(f, invA.id, 10000,"transfer","inner allocation",{date:end,targetAccountId:invB.id});
  const request = {accountIds:[invA.id,invB.id],from:start,to:end};
  const missing = f.getPortfolioPerformance(owner, request);
  assert.equal(missing.timeWeighted.ratio, null);
  assert.equal(missing.externalNetMinor, 100000);
  put(invB.id, middle, 0, "before-flow");
  put(invB.id, middle, 0, "after-flow");
  const found = f.getPortfolioPerformance(owner, request);
  assert.equal(found.netReturnMinor, -11000);
  assert.equal(found.timeWeighted.ratio, -.01);
  assert.deepEqual(found.flows,[{date:middle,signedMinor:100000}]);
  assert.equal(typeof found.moneyWeighted.ratio, "number");
});

test("P2：原币观察值保留，同日有据的换算才进合计，不确定根不给收益率", (t) => {
  const f = service(t);
  const inv = account(f, "外币原值", null, {kind:"investment",analysisOnly:true,currency:"USD",asOf:"2026-11-01"});
  const from = "2026-11-01";
  const to = "2026-11-30";
  const put = (day,valueMinor) => f.recordValuation(owner,{accountId:inv.id,date:day,valueMinor,sourceKey:day,key:day,complete:true});
  put(from,10000);
  put(to,11000);
  assert.throws(() => post(f,inv.id,100,"income","real attempt"), has("readonly_portfolio_account"));
  const request = {accountId:inv.id,from,to,currency:"CNY"};
  assert.equal(f.getPortfolioPerformance(owner,request).netReturnMinor,null);
  assert.ok(f.getPortfolioPerformance(owner,request).missing.some((x)=>x.reason==="missing_fx"));
  for (const date of [from,to]) f.recordFxRate(owner,{date,from:"USD",to:"CNY",numerator:7,denominator:1,reference:"合成账例当日汇率",key:date});
  const converted = f.getPortfolioPerformance(owner,request);
  assert.deepEqual([converted.openingMinor,converted.closingMinor,converted.netReturnMinor],[70000,77000,7000]);
  assert.equal(converted.conversions[0].amountMinor,10000);
  assert.equal(converted.conversions[0].currency,"USD");
  assert.equal(converted.timeWeighted.ratio,.1);
  assert.ok(Math.abs(converted.moneyWeighted.ratio - .1) < 1e-10);
  f.recordPortfolioFlow(owner,{accountId:inv.id,date:"2026-11-15",signedMinor:-23000,sourceKey:"分配凭证",key:"flow-1"});
  f.recordPortfolioFlow(owner,{accountId:inv.id,date:to,signedMinor:24200,sourceKey:"追加凭证",key:"flow-2"});
  f.recordFxRate(owner,{date:"2026-11-15",from:"USD",to:"CNY",numerator:7,denominator:1,reference:"合成账例当日汇率",key:"mid"});
  assert.deepEqual(f.getPortfolioPerformance(owner,request).moneyWeighted,{ratio:null,reason:"unique_root_not_proven"});
});

test("P1：只共享所选目标份额，对方同意前和撤权后不给金额", (t) => {
  const f = service(t);
  f.addMember(owner,{userId:"guest",name:"成年照护者"});
  f.bootstrap({userId:"outsider"});
  const cash = account(f, "另一人的账户不能用该名字推断", 200000);
  const goal = f.createGoal(owner,{name:"愿望1"});
  const retain = (amountMinor,key) => f.allocateGoal(owner,{goalId:goal.id,accountId:cash.id,amountMinor,confirmed:true,key});
  const selected=retain(2000,"a");
  retain(3900,"b");
  const offered=f.offerGoalShare(owner,{goalId:goal.id,userId:"guest",allocationIds:[selected.movement.allocationId],key:"share"});
  assert.equal(offered.currentMinor,null);
  assert.equal(f.listGoalShares("guest").shares[0].currentMinor,null);
  assert.throws(()=>f.acceptGoalShare("outsider",{shareId:offered.id,key:"bad"}),has("not_found"));
  const shared=f.acceptGoalShare("guest",{shareId:offered.id,key:"accept",version:offered.version});
  assert.equal(shared.currentMinor,2000);
  assert.equal(f.listGoalShares("guest").shares[0].currentMinor,2000);
  assert.doesNotMatch(JSON.stringify(shared),new RegExp(cash.id));
  assert.throws(()=>f.getBalances("guest",{accountId:cash.id}),has("not_found"));
  f.revokeGoalShare(owner,{shareId:offered.id,key:"revoke"});
  assert.equal(f.listGoalShares("guest").shares[0].currentMinor,null);
});

test("P1：后一期使用已付课包，只增加课次并单列退款，不重复记录支出", (t) => {
  let dayClock = "2026-12-01";
  const f = new FinanceService({clock:()=>new Date(`${dayClock}T01:00:00Z`)});
  t.after(()=>f.close());
  f.bootstrap({userId:owner});
  const cash=account(f,"日用",300000,{asOf:"2026-11-01"});
  const expense=post(f,cash.id,96000,"expense","term-1",{date:"2026-11-20"});
  const packet=f.createEducationPackage(owner,{receiptId:expense.id,totalLessons:2,expiresOn:"2027-01-15",label:"体验课包",key:"pack"});
  assert.equal(f.getSemesterReport(owner,{from:"2026-11-01",to:"2026-11-30"}).paidMinor,96000);
  f.recordPackageAttendance(owner,{packageId:packet.id,date:"2026-11-29",status:"attended",lessonId:"1",key:"lesson-1"});
  f.recordPackageAttendance(owner,{packageId:packet.id,date:"2026-12-01",status:"attended",lessonId:"2",key:"lesson-2"});
  assert.throws(()=>f.recordPackageAttendance(owner,{packageId:packet.id,date:"2026-12-02",status:"attended",lessonId:"3",key:"future"}),has("future_attendance"));
  dayClock = "2026-12-02";
  assert.throws(()=>f.recordPackageAttendance(owner,{packageId:packet.id,date:"2026-12-02",status:"attended",lessonId:"3",key:"lesson-3"}),has("lesson_balance_exceeded"));
  assert.equal(f.getBalances(owner).totalAvailableMinor,204000);
  assert.deepEqual(f.getSemesterReport(owner,{from:"2026-12-01",to:"2026-12-31"}).packages.map((row)=>[row.paidMinor,row.attended]),[[0,1]]);
  dayClock = "2026-12-02";
  post(f,cash.id,12000,"refund","refund",{date:dayClock,originalReceiptId:expense.id});
  const next=f.getSemesterReport(owner,{from:"2026-12-01",to:"2026-12-31"});
  assert.deepEqual([next.paidMinor,next.refundedMinor,next.attended],[0,12000,1]);
  assert.equal(f.listTransactions(owner).transactions.length,2);
});
