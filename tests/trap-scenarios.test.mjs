import assert from "node:assert/strict";
import test from "node:test";
import { addRun, branchRun, chooseInSave, newSave, selectedRun, validateSave } from "../src/game-save.mjs";
import { cards, choose, compareRuns, packRun, restoreRun, rewind, shopReceipt, shopScene, simulationBridge, startRun } from "../src/game.mjs";

test("Y03 advances a free trial to a disclosed choice, with exactly one later charge only when kept", () => {
  const initial = startRun("Y03");
  assert.deepEqual(initial.nextChoice.options.map(({ id }) => id), ["trial", "buy-once", "skip"]);
  assert.match(initial.nextChoice.help, /7 天试用期内付 0 元.*第 8 天起按月续费.*39 元.*29 元/u);
  const trial = choose(initial, "trial-offer", "trial");
  assert.equal(trial.nextChoice.id, "renewal");
  assert.equal(trial.balanceMinor, 30000);
  assert.deepEqual(trial.timeline.map(({ id, day, deltaMinor }) => [id, day, deltaMinor]), [
    ["trial-offer", "第 1 日", 0],
    ["renewal-notice", "第 3 日", 0],
  ]);
  const keep = choose(trial, "renewal", "keep");
  const cancel = choose(rewind(keep, "renewal"), "renewal", "cancel");
  const purchase = choose(rewind(keep, "renewal"), "renewal", "switch-once");
  const straightPurchase = choose(rewind(keep, "trial-offer"), "trial-offer", "buy-once");
  const skip = choose(initial, "trial-offer", "skip");
  assert.deepEqual([keep, cancel, purchase, straightPurchase, skip].map(({ status, balanceMinor }) => [status, balanceMinor]), [
    ["settled", 26100], ["settled", 30000], ["settled", 27100], ["settled", 27100], ["settled", 30000],
  ]);
  assert.deepEqual(keep.timeline.filter(({ deltaMinor }) => deltaMinor < 0).map(({ id, day, deltaMinor }) => [id, day, deltaMinor]),
    [["first-renewal", "第 8 日", -3900]]);
  assert.deepEqual(keep.metrics, { renewalPaidMinor: 3900 });
  assert.deepEqual(purchase.metrics, { oneTimePaidMinor: 2900 });
  assert.equal(compareRuns(keep, cancel).differenceMinor, 3900);
  assert.equal(compareRuns(keep, purchase).differenceMinor, 1000);
  assert.throws(() => rewind(straightPurchase, "renewal"), RangeError);
  for (const run of [keep, cancel, purchase, straightPurchase, skip]) {
    assert.deepEqual(restoreRun(packRun(run)), run);
    assert.deepEqual(run.actions, []);
    assert.throws(() => simulationBridge(run, "trial-offer", "game:demo:run:trial-offer"), RangeError);
  }
});

test("Y04 records twelve actual simulation deductions and exposes the 108 yuan full-price difference", () => {
  const initial = startRun("Y04");
  assert.equal(initial.nextChoice.id, "payment-method");
  assert.match(initial.nextChoice.help, /首期今日付 99 元.*每隔 30 天.*共 1188 元.*多 108 元/u);
  const installments = choose(initial, "payment-method", "installments");
  const cash = choose(rewind(installments, "payment-method"), "payment-method", "cash");
  const skip = choose(initial, "payment-method", "skip");
  assert.deepEqual(installments.timeline.map(({ day, deltaMinor }) => [day, deltaMinor]),
    Array.from({ length: 12 }, (_, index) => [`第 ${1 + index * 30} 日`, -9900]));
  assert.deepEqual(installments.metrics, { paidMinor: 118800, payments: 12 });
  assert.deepEqual(cash.metrics, { paidMinor: 108000, payments: 1 });
  assert.deepEqual([installments, cash, skip].map(({ status, balanceMinor }) => [status, balanceMinor]),
    [["settled", 41200], ["settled", 52000], ["settled", 160000]]);
  assert.equal(compareRuns(installments, cash).differenceMinor, 10800);
  assert.deepEqual(restoreRun(packRun(installments)), installments);
  assert.throws(() => choose(installments, "payment-method", "installments"), RangeError);
  assert.throws(() => simulationBridge(installments, "payment-method", "game:demo:run:payment-method"), RangeError);
});

test("new scenario versions are independent from persisted historical saves and private account fields", () => {
  assert.deepEqual(cards.filter(({ id }) => ["Y03", "Y04"].includes(id)).map(({ id, version, custom }) => [id, version, custom]),
    [["Y03", 2, false], ["Y04", 2, false]]);
  for (const id of ["Y03", "Y04"]) {
    const historical = startRun(id, {}, 1);
    assert.equal(historical.packVersion, 1);
    assert.equal(shopScene(historical), null);
    const saved = packRun(choose(historical, historical.nextChoice.id, "skip"));
    assert.equal(restoreRun(saved).balanceMinor, historical.balanceMinor);
    assert.equal(shopReceipt(restoreRun(saved)), null);
    assert.throws(() => startRun(id, {}, 3), RangeError);
    assert.throws(() => startRun(id, { openingMinor: 1 }), TypeError);
    assert.throws(() => startRun(id, { accountId: "real-balance" }), TypeError);
  }
  for (const version of [1, 2, 3]) {
    const historical = { cardId: "Y01", packVersion: version, input: { incomeMinor: 600000, payday: 1 },
      selections: { meals: "usual", shopping: "bundle", coat: "skip" } };
    const restored = restoreRun(historical);
    assert.equal(restored.balanceMinor, 90000);
    assert.equal(restored.packVersion, version);
    assert.deepEqual(restored.selections, historical.selections);
  }
});


test("trial receipt keeps the future charge conditional until the player decides, including after a reload", () => {
  const original = startRun("Y03");
  let save = addRun(newSave(), "Y03");
  save = chooseInSave(save, "trial-offer", "trial");
  const firstReceipt = shopReceipt(original, selectedRun(save).run);
  assert.deepEqual(firstReceipt.conditional.map(({ day, amountMinor }) => [day, amountMinor]), [["第 8 日", 3900]]);
  assert.equal(firstReceipt.futurePaidMinor, 0);
  assert.equal(firstReceipt.todayPaidMinor, 0);
  assert.equal(firstReceipt.endingBalanceMinor, null);
  assert.deepEqual(shopScene(original).evidence.map(({ id }) => id), ["first-renewal", "cancel-path", "single-export"]);

  const keep = chooseInSave(save, "renewal", "keep");
  const kept = selectedRun(keep).run;
  assert.deepEqual(shopReceipt(kept, "trial-offer"), firstReceipt);
  const keptReceipt = shopReceipt(kept);
  assert.equal(keptReceipt.futurePaidMinor, 3900);
  assert.equal(keptReceipt.endingBalanceMinor, 26100);
  assert.deepEqual(keptReceipt.future.map(({ evidenceIds }) => evidenceIds), [["first-renewal"]]);

  const replay = branchRun(keep, "renewal");
  const cancel = chooseInSave(replay, "renewal", "cancel");
  const restored = selectedRun(validateSave(JSON.parse(JSON.stringify(cancel)))).run;
  const cancelledReceipt = shopReceipt(restored);
  assert.equal(cancelledReceipt.futurePaidMinor, 0);
  assert.equal(cancelledReceipt.endingBalanceMinor, 30000);
  assert.deepEqual(cancelledReceipt.conditional, []);
  assert.equal(selectedRun(keep).run.balanceMinor, 26100);
  assert.deepEqual(shopReceipt(selectedRun(chooseInSave(replay, "renewal", "switch-once")).run).today[0].evidenceIds,
    ["single-export", "cancel-path"]);
  assert.equal(selectedRun(addRun(newSave(), "Y03", {}, 1)).run.packVersion, 1);
});

test("installment receipt accounts for the first payment once and traces future entries to the installment evidence", () => {
  const opening = startRun("Y04");
  const chosen = choose(opening, "payment-method", "installments");
  const receipt = shopReceipt(opening, chosen);
  assert.equal(receipt.todayPaidMinor, 9900);
  assert.equal(receipt.todayBalanceMinor, 150100);
  assert.equal(receipt.futurePaidMinor, 108900);
  assert.equal(receipt.endingBalanceMinor, 41200);
  assert.equal(receipt.totalPaidMinor, 118800);
  assert.equal(receipt.future.length, 11);
  assert.deepEqual(receipt.future.map(({ day, amountMinor }) => [day, amountMinor]),
    Array.from({ length: 11 }, (_, index) => [`第 ${31 + 30 * index} 日`, 9900]));
  assert.deepEqual(shopScene(chosen, "installment-12").evidenceIds, ["installment-dates", "installment-total"]);
  const cash = choose(opening, "payment-method", "cash");
  assert.equal(shopReceipt(cash).futurePaidMinor, 0);
  assert.deepEqual(shopReceipt(cash).today[0].evidenceIds, ["cash-price"]);
  const skipped = shopReceipt(choose(opening, "payment-method", "skip"));
  assert.deepEqual([skipped.todayPaidMinor, skipped.futurePaidMinor, skipped.totalPaidMinor], [0, 0, 0]);
});

test("missing installment data permits a known-price or skip choice, and cannot write an invented schedule", () => {
  const start = startRun("Y04", { variant: "missing-total" });
  assert.equal(shopScene(start).termsComplete, false);
  assert.equal(shopScene(start).evidence.find(({ id }) => id === "installment-total").amountMinor, undefined);
  assert.match(shopScene(start).evidence.find(({ id }) => id === "installment-dates").label, /待核对/u);
  assert.deepEqual(start.nextChoice.options.map(({ id }) => id), ["cash", "skip"]);
  assert.throws(() => choose(start, "payment-method", "installments"), RangeError);
  assert.throws(() => restoreRun({ cardId: "Y04", packVersion: 2, input: { variant: "missing-total" },
    selections: { "payment-method": "installments" } }), RangeError);
  assert.equal(shopReceipt(choose(start, "payment-method", "cash")).todayPaidMinor, 108000);
});

test("group purchase keeps the 42 yuan comparison in the game and exposes only a checklist bridge", () => {
  const start = startRun("F05");
  const shipping = shopScene(start).evidence.find(({ id }) => id === "single-shipping");
  assert.deepEqual([shipping.itemMinor, shipping.shippingMinor, shipping.amountMinor], [7900, 800, 8700]);
  assert.throws(() => simulationBridge(start, "group-order", "game:before:group-order"), RangeError);
  const single = choose(start, "group-order", "single");
  const bundle = choose(rewind(single, "group-order"), "group-order", "bundle");
  const skip = choose(start, "group-order", "skip");
  assert.deepEqual([single, bundle, skip].map((run) => [shopReceipt(run).todayPaidMinor, run.balanceMinor]),
    [[8700, 21300], [12900, 17100], [0, 30000]]);
  assert.equal(compareRuns(single, bundle).differenceMinor, -4200);
  for (const run of [single, bundle, skip]) {
    assert.deepEqual(simulationBridge(run, "group-order", "game:local:group-order"), {
      title: "下次结账前核对运费和凑单总价", amountMinor: null, sourceKey: "game:local:group-order",
    });
  }
});
