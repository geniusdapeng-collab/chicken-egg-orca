import { randomUUID } from "node:crypto";
import { businessDate, check, localDay, minorAmount, requiredText } from "./error.mjs";

const purposes = new Set(["essential", "care", "discretionary", "unknown"]);
const safer = "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/fgs/art/2023/art_d93a579afd45413e8576e4623fab348f.html";
function unwrap(plan) { return plan.plan ?? plan; }

export function createDecisions(store, finance, assistant, { clock = () => new Date() } = {}) {
  function authorized(accountId, actor) {
    const balance = finance.getBalances(actor, { accountId });
    check(balance.accounts.some(({ id }) => id === accountId), 404, "account_not_found", "没有可见的指定账户");
  }
  function owned(actor, cardId) {
    const item = store.get("decision-cards", actor, cardId);
    check(item, 404, "decision_not_found", "没有可见的决策卡");
    authorized(item.accountId, actor);
    return item;
  }

  function evaluate(actor, fields) {
    const { accountId, amountMinor, date, purpose, description } = fields;
    check(purposes.has(purpose), 422, "invalid_use", "请选择开支用途");
    if (purpose === "unknown") return { step: "clarify", question: "这笔钱是必需照护、生活必付，还是一项可先比较的选择？" };
    if (purpose === "care" || purpose === "essential") {
      return { step: "direct", role: null, message: "按需要直接处理。方便时可以补记实付。", url: "/finance#care" };
    }
    authorized(accountId, actor);
    const fieldsChecked = { accountId, amountMinor: minorAmount(amountMinor, "预计金额"), date: businessDate(date),
      purpose, description: requiredText(description, "事项", 160) };
    check(fieldsChecked.date >= localDay(clock()), 422, "purchase_in_past", "已发生的付款请走草稿核对");
    const range = finance.forecast(actor, {
      startDate: localDay(clock()), days: 14, accountId,
      expenses: [{ date: fieldsChecked.date, amountMinor: fieldsChecked.amountMinor, accountId, description: fieldsChecked.description }],
    });
    const minimum = range.scenario?.minimumMinor;
    const role = assistant.preferences(actor).roleVoices ? "老丈人" : null;
    const reached = range.scenario?.days?.some(({ date: projected }) => projected === fieldsChecked.date) ?? false;
    const message = !reached ? "该日期超出这张日历，请先重新选范围或等日期临近再核对。" : minimum == null ? "先核对可用余额与到期账单，再比较这笔选择。" : minimum < 0 ?
      "这笔选择会带来现金缺口。可以改日、减金额，或由你核对后保留选择。" :
      (role ? "老丈人同意按你的安排办。实际付之前再核对一次。" : "当前试算未发现现金缺口。");
    const evidence = fields.discountClaim === true ? [{ label: "查看促销标识和广告规则", url: safer }] : [];
    return { step: "consider", checked: fieldsChecked, message, role, reached, minimum, evidence, alternatives: ["buy", "delay", "skip", "cool"] };
  }

  return {
    consider(actor, fields, key) {
      const calculated = evaluate(actor, fields);
      if (calculated.step !== "consider") return calculated;
      const reference = store.once(actor, "consider:" + key, fields, () => {
        const item = { id: randomUUID(), ...calculated.checked, version: 1, step: "consider", createdAt: clock().toISOString() };
        return store.put("decision-cards", actor, item.id, item).id;
      });
      return { ...owned(actor, typeof reference === "string" ? reference : reference.id), ...calculated };
    },
    get(actor, cardId) { return owned(actor, cardId); },
    choose(actor, cardId, input, key) {
      const current = owned(actor, cardId);
      const decisions = new Set(["buy", "delay", "skip", "cool"]);
      check(decisions.has(input.action), 422, "unsupported_decision", "请选择卡片上的决定");
      const projectedDate = input.action === "cool" ? localDay(new Date(clock().valueOf() + 86_400_000)) :
        businessDate(input.date ?? current.date);
      const result = store.once(actor, "choice:" + key, { cardId, ...input }, () => {
        check(current.version === input.version, 409, "stale_decision", "卡片已更新，请重新核对");
        if (input.action === "cool" && current.coolUntil && Date.parse(current.coolUntil) > clock().valueOf()) return current;
        if (input.action === "skip") {
          if (current.planId) {
            const prior = unwrap(finance.getPlan(actor, { planId: current.planId }));
            finance.reviewPlan(actor, { planId: prior.id, version: prior.version, outcome: "not-purchased", key: "cancel:" + key });
          }
          return store.put("decision-cards", actor, cardId, { ...current, action: input.action, version: current.version + 1 });
        }
        const evaluated = evaluate(actor, { ...current, date: projectedDate });
        check(evaluated.reached, 422, "out_of_coverage", "这一天尚不在当前可试算范围");
        const original = current.planId ? unwrap(finance.getPlan(actor, { planId: current.planId })) : null;
        const plan = original ? finance.updatePlan(actor, { planId: original.id, action: "reschedule", version: original.version,
          changes: { date: projectedDate }, key: "decision:" + key }) : finance.createPlan(actor, {
          description: current.description, accountId: current.accountId, amountMinor: current.amountMinor,
          date: projectedDate, kind: "expense", decisionId: cardId, key: "decision:" + key,
        });
        const next = { ...current, action: input.action, planId: plan.id, date: projectedDate,
          coolUntil: input.action === "cool" ? new Date(clock().valueOf() + 86_400_000).toISOString() : null, version: current.version + 1 };
        return store.put("decision-cards", actor, cardId, next);
      });
      return { ...result, message: input.action === "skip" ? "这次先不买，账本未记录消费" : "已记下你的决定，仍等实际支付和核对" };
    },
  };
}
