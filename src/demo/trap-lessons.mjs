import { amount, rewind } from "../game.mjs";

// The prompts use the game's fictional prices. Consumer tips are grounded in the 2026
// Hunan market-regulator promotion notice and the Changsha consumer association's prepaid-purchase notice.
const prompts = {
  Y01: {
    meals: "加点一次不贵，连着加一个月会花多少？",
    shopping: "只为凑一张券，要多付多少钱？",
    coat: "黄鼠狼说只剩一件。这张券值不值得你立刻决定？",
    "coat-next-day": "这次按你的需求和余额来选。",
  },
  Y02: {
    machine: "店员说今天就能买。先看看哪一笔钱今天真的能用。",
    "machine-after-pay": "到约定的日子了。先看工资有没有到账。",
  },
  F01: { class: "群里又有人报了整包。照你的日历，哪几次真能上？" },
  F02: {
    "pickup-tue": "价签较低的那边，来回会花多少时间？",
    "pickup-wed": "哪条路能让你按时回家？",
    "pickup-fri": "今天更要紧的是少花钱，还是留出时间？",
  },
  F04: { bulk: "本周已经补够了。便宜的两箱以后用得完吗？" },
  L01: { egg: "把收益放回原来的钱里，如果下一轮下跌呢？" },
  L02: { liquidity: "有一笔钱今天拿不到。哪只口袋能在出票日用？", ticket: "今天能从随时可拿的口袋付车票吗？" },
  L03: { fees: "两张结单写着同样的毛收益。先别急着下结论。", "fee-review": "先弄清这份余额是否已经扣过费用。" },
  Y03: { "trial-offer": "今天试用是零元，几天后会发生什么？", renewal: "试用快结束了。这周还要用吗？" },
  Y04: { "payment-method": "月付数字看着小。这件东西最后一共付多少？" },
};

function own(record, key) {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function entry(run, id) {
  return run.timeline.find((event) => event.id === id);
}

function spend(event) {
  return Math.max(0, -(event?.deltaMinor ?? 0));
}

function spentSince(run, event) {
  return run.timeline.slice(run.timeline.indexOf(event)).reduce((sum, item) => sum + spend(item), 0);
}

function alternativePrice(run, event, id) {
  return rewind(run, event.id).nextChoice.options.find((option) => option.id === id)?.costMinor ?? null;
}

function lackOfFunds(event) {
  if (event.outcome === "unverified") return "可用金额还没核实，这一步没扣款。";
  if (event.optionalShortfallMinor > 0) return "当时还差 " + amount(event.optionalShortfallMinor) + "，这一步没扣款。";
  return null;
}

function lesson(title, outcome, habit, rewindId) {
  return { title, outcome, habit, rewindId };
}

function meals(run, event) {
  const mealsPaid = event.choiceId.startsWith("lunch-")
    ? run.timeline.filter(({ id, outcome }) => id.startsWith("lunch-") && outcome === "posted") : [];
  const paid = event.choiceId.startsWith("lunch-") ? mealsPaid.reduce((sum, item) => sum + spend(item), 0) : spend(event);
  const result = lackOfFunds(event) || (paid > 0 ? "到目前为止，午餐加点用了 " + amount(paid) + "。" : "这条路线目前没有午餐加点支出。");
  return lesson("小额也要看总数", result, "先按一个月的次数算整笔开销，再选真想加点的日子。", event.id);
}

function shopping(run, event) {
  const single = event.choiceId === "bundle" && event.outcome === "posted" ? alternativePrice(run, event, "one") : null;
  const difference = single === null ? "" : "，比只买一件多付 " + amount(spend(event) - single);
  const result = lackOfFunds(event) || {
    bundle: "你为了凑券把三件都拿走了，实际付 " + amount(spend(event)) + difference + "。",
    one: "这一局只买清单上的一件，实付 " + amount(spend(event)) + "。",
    none: "这次没有顺手续买，购物支出为 " + amount(0) + "。",
  }[event.choiceId];
  return lesson("凑券要看实付", result, "先算只买需要的东西付多少，再和凑券后的整单实付比。", event.id);
}

function coat(_run, event) {
  const result = lackOfFunds(event) || {
    buy: "外套成交，这局实际付 " + amount(spend(event)) + "。",
    skip: "你把外套留在店里，这次没有为外套出钱。",
    reserve: "你选了把这笔钱留给愿望，这次没有买外套。",
    cool: "你先让这笔决定过一晚，目前还没有付外套钱。",
  }[event.choiceId];
  return lesson("倒计时不替你决定", result, "先确认这件东西本来就想买，再比历史价、到手价和退换条件。", event.id);
}

function coffee(_run, event) {
  const result = lackOfFunds(event) || {
    "buy-now": "这次实付 " + amount(spend(event)) + "。",
    "wait-pay": "你把决定留到核对工资那天，目前还没为咖啡机付钱。",
    skip: "咖啡机暂时放回，今天没有为它出钱。",
    buy: "这次查过钱包后实际付了 " + amount(spend(event)) + "。",
    reschedule: "你先等工资确认，再给这笔消费排日期。这一步没有扣款。",
  }[event.choiceId];
  return lesson("预期收入还花不出去", result, "大额消费先看已经到账的余额，再留好到期账单。", event.id);
}

function course(run, event) {
  const attended = run.input.lessonDays?.length ?? (run.input.variant === "makeup-classes" ? 12 : 8);
  const result = lackOfFunds(event) || {
    pack: "整包已经付 " + amount(spend(event)) + "。" + (attended
      ? "按日历能去的 " + attended + " 节算，每节约 " + amount(Math.round(spend(event) / attended)) + "。"
      : "日历里还没排出能到场的次数。"),
    trial: "先试一节，实际付 " + amount(spend(event)) + "，长期名额尚未承诺。",
    wait: "你先把班期带回家核对，这次没付课费。",
    later: "你留一天确认照护和上课时间，今天没付课费。",
  }[event.choiceId];
  const due = run.shortfall ? "到期账单应付 " + amount(run.shortfall.dueMinor) + "，手头仍差 " + amount(run.shortfall.missingMinor) + "。" :
    run.status === "incomplete" ? "另有账单资料待补，暂时看不出这局是否够付。" : "";
  return lesson("预付按能用几次算", result + due, "按能使用的次数算单价，先问清有效期和退款条件，再决定要不要整包付。", event.id);
}

function pickup(run, event) {
  const minutes = event.choiceId === "far" ? 60 : 20;
  const result = lackOfFunds(event) || "这天实付 " + amount(spend(event)) + "，接送共 " + minutes + " 分钟。";
  const route = run.status === "settled" && Number.isInteger(run.metrics.minutes)
    ? "三天合计 " + amount(run.metrics.spentMinor) + "、" + run.metrics.minutes + " 分钟。" : "";
  return lesson("还要算自己的时间", result + route, "把来回路程和需要到家的时间放在一起，再比较价格。", event.id);
}

function reimbursement(run, event) {
  const paid = spend(entry(run, "care"));
  const credited = Math.max(0, event.deltaMinor);
  const result = credited > 0 ? "报销已到账 " + amount(credited) + "。原支出 " + amount(paid) + "，到账后实际承担 " + amount(paid - credited) + "。" :
    "已支付 " + amount(paid) + "，这次报销还在等。当前仍由你承担 " + amount(paid) + "。";
  const buffer = "这局现在能用 " + amount(event.balanceMinor) + "。";
  return lesson("看到账再记回款", result + buffer, "记下原支出，把申请中的报销另标为待到账。", event.id);
}

function bulk(run, event) {
  const decision = entry(run, "bulk");
  const stock = run.metrics.stock;
  const base = spend(entry(run, "essentials"));
  let result = decision.choiceId === "three" && decision.deltaMinor < 0 ?
    "额外两箱实付 " + amount(spend(decision)) + "，本次合计 " + amount(base + spend(decision)) + "，本周末余 " + stock + " 片。" :
    "这一周保留一箱，实付 " + amount(base) + "，本周末余 " + stock + " 片。";
  if (lackOfFunds(decision)) result += " " + lackOfFunds(decision);
  else if (event.id === "stock-check" && event.choiceId === "checked") result += "你留了下次核对库存的提醒。";
  else if (decision.choiceId === "check") result += "先把后两箱留在货架上，等核过用量再选。";
  return lesson("单价低也要用得完", result, "先补这一周需要的量，再用现有库存、尺码和有效期决定是否囤货。", "bulk");
}

function eggs(run, event) {
  const second = entry(run, "yield-second");
  if (!second) return null;
  const action = event.choiceId === "hatch" ? "第一轮的收益留在投入里。" : "第一轮的收益单独放着。";
  const result = "第二轮" + (second.deltaMinor < 0 ? "减少 " : "增加 ") + amount(Math.abs(second.deltaMinor)) + "，两轮后全局合计 " + amount(run.balanceMinor) + "。";
  return lesson("复投也会放大下跌", action + result, "比较复投时把上涨、下跌都算一遍，先留日常会用的钱。", event.id);
}

function pockets(run, event) {
  const locked = run.metrics.lockedMinor;
  const liquid = entry(run, "liquidity");
  let result = "有 " + amount(locked) + " 要到第 90 天才拿得出，先留 " + amount(liquid.balanceMinor) + " 随时能用。";
  if (event.id === "ticket") {
    result = lackOfFunds(event) || (event.choiceId === "buy" ? "用随时能取的钱付了 " + amount(spend(event)) + " 的票。" : "你把出发日改期，这次没付车票钱。");
  } else if (event.id === "maturity") {
    const ticket = entry(run, "ticket");
    const outcome = ticket.optionalShortfallMinor > 0 ? "出票当日差 " + amount(ticket.optionalShortfallMinor) + "。" :
      ticket.choiceId === "buy" ? "出票日已付 " + amount(spend(ticket)) + "。" : "你选择改期，出票日没有扣款。";
    result = outcome + "到期重新拿到原先锁着的 " + amount(event.deltaMinor) + "，没有新增收益。";
  }
  return lesson("看用钱日和可用日", result, "急用和已知要付的钱留在能及时拿到的地方。", "liquidity");
}

function statement(run, event) {
  const evidenceMissing = run.input.variant === "missing-fees";
  const choice = event.id === "fees" ? "你先猜了「" + event.choiceLabel + "」。" : event.choiceId === "double" ? "你试着再扣一遍，盘面没有重复扣款。" : "保留同一张结单的期末余额。";
  const facts = evidenceMissing ? "这里只看到两份期末余额，手续费明细仍待核对。" : "甲实际净收益 35 元，乙 25 元。两份期末余额都已扣过费用。";
  return lesson("算净收益，费用只扣一次", choice + facts, "看清净收益、费用和实际扣款列，核对同一笔费用有没有已经算进结单。", "fees");
}

function trial(run, event) {
  const paid = spentSince(run, event);
  const renewal = event.choiceId === "keep" ? entry(run, "first-renewal") : null;
  const result = event.id === "trial-offer" && event.choiceId === "trial" ? "开通试用当时没有扣款。先记下下一次可能发生扣款的日子。" :
    renewal ? "你继续使用，本局在" + renewal.day + "实际扣了 " + amount(spend(renewal)) + " 的续费。" :
    event.choiceId === "switch-once" ? "你停止续费，改为一次买，实际付 " + amount(paid) + "。" :
    event.choiceId === "buy-once" ? "一次性购买实际付 " + amount(paid) + "。" : "这一选择没有新增支出。";
  return lesson("免费前先看续费", result, "开通前找下一次扣款的日期、金额和取消入口。", event.id);
}

function installments(run, event) {
  const paid = spentSince(run, event);
  const cash = event.choiceId === "installments" ? alternativePrice(run, event, "cash") : null;
  const difference = cash === null || cash === paid ? "" :
    "，比一次付款 " + amount(cash) + (paid > cash ? " 多付 " : " 少付 ") + amount(Math.abs(paid - cash));
  const result = event.choiceId === "installments" ? "模拟已走完 " + run.metrics.payments + " 期，每期 " + amount(spend(event)) + "，合计付 " + amount(paid) + difference + "。" :
    event.choiceId === "cash" ? "你一次付款，实际总支出 " + amount(paid) + "。" : "这次暂时不买，支出为 " + amount(0) + "。";
  return lesson("月付小，总价可能更高", result, "把每期金额、期数和其他费用算成总价，再与一次付清比较。", event.id);
}

const writers = {
  Y01: { meals, shopping, coat, "coat-next-day": coat },
  Y02: { machine: coffee, "machine-after-pay": coffee },
  F01: { class: course },
  F02: { "pickup-tue": pickup, "pickup-wed": pickup, "pickup-fri": pickup },
  F03: { reimbursement },
  F04: { bulk, "stock-check": bulk },
  L01: { egg: eggs },
  L02: { liquidity: pockets, ticket: pockets, maturity: pockets },
  L03: { fees: statement, "fee-review": statement, "fee-corrected": statement },
  Y03: { "trial-offer": trial, renewal: trial },
  Y04: { "payment-method": installments },
};

export function trapFor(cardId, nodeId) {
  return own(own(prompts, cardId), nodeId) ?? null;
}

export function lessonFor(run, eventId) {
  if (run?.world !== "simulation" || !Array.isArray(run.timeline)) return null;
  if (run.cardId === "F03" && run.status !== "settled") return null;
  if (eventId === undefined && !["settled", "shortfall"].includes(run.status)) return null;
  const recipes = own(writers, run.cardId);
  const event = run.timeline.findLast((item) => item.choiceId && (eventId === undefined || item.id === eventId) && own(recipes, item.id));
  return event ? own(recipes, event.id)(run, event) : null;
}
