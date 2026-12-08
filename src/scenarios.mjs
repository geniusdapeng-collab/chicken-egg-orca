const yuan = (whole) => whole * 100;
const option = (id, label, costMinor = 0, more = {}) => ({ id, label, costMinor, ...more });
const choice = (id, day, label, options, more = {}) => ({ id, day, label, options, ...more });
const money = (id, day, label, deltaMinor, more = {}) => ({ id, day, label, deltaMinor, ...more });

const lunchPrice = yuan(20);
const lunchDays = Object.freeze([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);

export function lunchPlanChoice(plan, selection) {
  if (!plan || typeof selection !== "string" || !/^lunch-[01]{15}$/.test(selection)) return null;
  const days = plan.days.filter((_, index) => selection[index + 6] === "1");
  return option(selection, `按日子安排 ${days.length} 次加点`, 0, { days });
}

function y01(input, picked, planLunch = false) {
  const payDay = input.payday ?? 1;
  const events = [
    money("payday", payDay, "工资到账", input.incomeMinor, { unknown: input.incomeMinor === null }),
    money("rent", 5, "付本月房租", -yuan(2400), { required: true }),
    choice("meals", 7, "午餐要加点几次？", [
      option("usual", "保持习惯，升级 15 次", yuan(300)),
      option("six", "只选最想吃的 6 次", yuan(120)),
    ], { help: "这是本月习惯。重生可重新选次数。",
      ...(planLunch && { lunchPlan: { days: lunchDays, priceMinor: lunchPrice } }) }),
    money("transport", 14, "为吃饭和通勤留好钱", -yuan(1500), { required: true }),
    money("concert", 20, "保住这场演出", -yuan(480)),
    choice("shopping", 23, "购物券就差一点，凑单吗？", [
      option("bundle", "凑三个小单", yuan(420)),
      option("one", "只买需要的一件", yuan(140)),
      option("none", "没有合适的，先不买"),
    ]),
    choice("coat", 30, "最后一件外套，900 元。接下这张券吗？", [
      option("buy", "现在买", yuan(900)),
      option("skip", "先把外套放回去", 0, { bridge: { title: "下次遇到倒计时先等一下" } }),
      option("cool", "等 24 小时再看"),
      option("reserve", "先把钱留给愿望", 0, { bridge: { title: "核对一下可为愿望留下的钱" } }),
    ], { temptation: true, battle: { prompt: "节俭老丈人：愿望和演出都要留，你更想调整哪一项？",
      evidence: "本轮房租 2,400 元，演出 480 元，外套报价 900 元。重生可改之前发生的支出。" } }),
  ];
  const planned = planLunch && lunchPlanChoice({ days: lunchDays }, picked.meals);
  if (planned) {
    for (const day of planned.days) events.push(money(`lunch-${day}`, day, "今天为午餐加点", -lunchPrice));
  }
  if (picked.coat === "cool") {
    events.push(choice("coat-next-day", 31, "过了 24 小时，你还是需要外套吗？", [
      option("buy", "确认仍要，按 900 元的演练报价买", yuan(900)),
      option("skip", "想清楚了，暂时不买", 0, { bridge: { title: "购买非必需品前留出一天" } }),
    ]));
  }
  const tieOrder = (item) => item.id === "payday" && input.sameDayOrder === "debit-first" ? 1 : 0;
  return events.sort((a, b) => a.day - b.day || tieOrder(a) - tieOrder(b));
}

function y02(input, picked) {
  const salaryDay = input.variant === "salary-late" ? 13 : 10;
  const machineOptions = [
    option("buy-now", "第 9 日看看够不够，现在就买", yuan(1500)),
    option("wait-pay", "等工资到账，第 11 日再买", 0, { bridge: { title: "下一次核对工资到账后再决定买咖啡机", amountMinor: yuan(1500) } }),
    option("skip", "放弃购买"),
  ];
  const events = [
    money("rent", 5, "交房租", -yuan(5000), { required: true }),
    money("card", 8, "还信用卡", -yuan(2500), { required: true }),
    money("essentials", 9, "截至今天的生活费", -yuan(500), { required: true }),
    choice("machine", 9, "咖啡机 1,500 元，今天买吗？", machineOptions, {
      temptation: true, battle: { prompt: "节俭老丈人：天天用的机器，可以买。你准备动哪笔钱？",
        evidence: "第 9 日可用 200 元，直接买的试算低点为 −1,300 元。可等工资到账或放回商品。" },
    }),
    money("payday", salaryDay, "工资实际到账", yuan(6000)),
  ];
  if (picked.machine === "wait-pay") {
    events.push(choice("machine-after-pay", 11, "按约定核一下，钱实际到了吗？", [
      option("buy", "重新核对后尝试购买", yuan(1500), { bridge: { title: "核对工资到账后购买咖啡机", amountMinor: yuan(1500) } }),
      option("reschedule", "工资到账再重排", 0, { bridge: { title: "等工资到账再决定" } }),
    ]));
  }
  return events.sort((a, b) => a.day - b.day);
}

const trialDays = 7;
const renewalMinor = yuan(39);
const exportMinor = yuan(29);
const renewalDay = trialDays + 1;
const cancelLocation = "应用设置 → 订阅 → 关闭自动续费";

function y03(_input, picked) {
  const exportPrice = exportMinor / 100;
  const renewalPrice = renewalMinor / 100;
  const oneTime = { metrics: { oneTimePaidMinor: exportMinor } };
  const events = [
    choice("trial-offer", 1, "剪辑应用弹出“0 元试用”，你要开吗？", [
      option("trial", `试用 ${trialDays} 天，开通自动续费`),
      option("buy-once", `只付 ${exportPrice} 元，导出这一支视频`, exportMinor, oneTime),
      option("skip", "都先不要"),
    ], { temptation: true,
      help: `${trialDays} 天试用期内付 0 元。第 ${renewalDay} 天起按月续费，每月 ${renewalPrice} 元，可在订阅设置取消。单次导出只付 ${exportPrice} 元，无订阅。本关使用模拟余额。` }),
  ];
  if (picked["trial-offer"] !== "trial") return events;
  events.push(
    money("renewal-notice", 3, "收到下期扣款提醒", 0,
      { note: `第 ${renewalDay} 日将扣 ${renewalPrice} 元，可在应用的订阅设置中提前关闭续费。` }),
    choice("renewal", trialDays, "明天就是首次续费日，你要继续用吗？", [
      option("cancel", "关掉自动续费，试用结束后停用"),
      option("keep", `保留订阅，明日付首月 ${renewalPrice} 元`),
      option("switch-once", `关掉续费，只买 ${exportPrice} 元单次导出`, exportMinor, oneTime),
    ], { help: `不取消就会在第 ${renewalDay} 日扣 ${renewalPrice} 元。今天取消仍可用到试用结束。本局只演到首期。` }),
  );
  if (picked.renewal === "keep") {
    events.push(money("first-renewal", renewalDay, "试用结束，模拟首次月费", -renewalMinor,
      { required: true, metrics: { renewalPaidMinor: renewalMinor } }));
  }
  return events;
}

const cashMinor = yuan(1080);
const paymentMinor = yuan(99);
const payments = 12;
const paymentInterval = 30;
const totalMinor = paymentMinor * payments;
const installmentDay = (period) => 1 + (period - 1) * paymentInterval;

function y04Schedule(_input, picked) {
  const price = cashMinor / 100;
  const monthly = paymentMinor / 100;
  const total = totalMinor / 100;
  const extra = (totalMinor - cashMinor) / 100;
  const events = [
    choice("payment-method", 1, `试听很满意，结账页写着“每期 ${monthly} 元”`, [
      option("cash", `一次付清 ${price} 元`, cashMinor, { metrics: { paidMinor: cashMinor, payments: 1 } }),
      option("installments", `每期 ${monthly} 元，共 ${payments} 期`, paymentMinor,
        { metrics: { paidMinor: paymentMinor, payments: 1 } }),
      option("skip", "今天先不买"),
    ], { temptation: true,
      help: `同款同配置。一次付清 ${price} 元。分期首期今日付 ${monthly} 元，其后每隔 ${paymentInterval} 天付一期；全部共 ${total} 元，比一次付清多 ${extra} 元。本关只演练这些已列费用。` }),
  ];
  if (picked["payment-method"] === "installments") {
    for (let period = 2; period <= payments; period++) {
      events.push(money(`installment-${period}`, installmentDay(period), `模拟第 ${period} / ${payments} 期还款`, -paymentMinor,
        { required: true, metrics: { paidMinor: paymentMinor, payments: 1 } }));
    }
  }
  return events;
}

function y04(input, picked) {
  if (input.variant !== "missing-total") return y04Schedule(input, picked);
  const [complete] = y04Schedule(input, {});
  return [{
    ...complete,
    label: `收银台显示每期 ${paymentMinor / 100} 元，后续条款还没补齐`,
    options: complete.options.filter(({ id }) => id !== "installments"),
    help: `一次付清 ${cashMinor / 100} 元。分期广告写每期 ${paymentMinor / 100} 元，期数、总价和后续扣款日待核对。`,
  }];
}

const groupItemMinor = yuan(79);
const shippingMinor = yuan(8);
const freeShippingMinor = yuan(129);
const singleMinor = groupItemMinor + shippingMinor;
const groupPlan = Object.freeze({ title: "下次结账前核对运费和凑单总价", button: "把核对运费带回现实" });

function f05() {
  return [choice("group-order", 1, "家长群在拼单，购物车提示「再买一件就包邮」", [
    option("single", "只买原本需要的一件", singleMinor, { bridge: groupPlan }),
    option("bundle", "加上确实用得着的替换装", freeShippingMinor, { bridge: groupPlan }),
    option("skip", "先不下单，回家核对库存", 0, { bridge: groupPlan }),
  ], { temptation: true,
    help: `商品 ${groupItemMinor / 100} 元，运费 ${shippingMinor / 100} 元，单买合计 ${singleMinor / 100} 元。加替换装后满 ${freeShippingMinor / 100} 元包邮，两件合计 ${freeShippingMinor / 100} 元。` })];
}

function fact(id, label, detail, value = {}) {
  return Object.freeze({ id, label, detail, ...value });
}

function scene(product, tag, pitch, art, evidence, seller, accountant, termsComplete = true) {
  return Object.freeze({ product, tag, pitch, art, termsComplete, evidence: Object.freeze(evidence),
    roles: Object.freeze([
      Object.freeze({ id: "weasel", line: seller }),
      Object.freeze({ id: "father", line: accountant }),
    ]),
  });
}

const firstRenewalFact = fact("first-renewal", "首次扣款",
  `第 ${renewalDay} 日扣 ${renewalMinor / 100} 元，此后按月续费。只有保留自动续费才会扣首期。`,
  { dayNumber: renewalDay, amountMinor: renewalMinor });
const cancelFact = fact("cancel-path", "在哪里关自动续费",
  cancelLocation + "。试用结束前可关闭，关掉后仍可用到期。");
const singleExportFact = fact("single-export", "单次导出",
  `只导出这一条视频，付 ${exportMinor / 100} 元，无后续订阅。`, { amountMinor: exportMinor });
const trialScene = scene("小鸡短片剪辑工具", `${trialDays} 天试用 ¥0`,
  "晚饭前想给小鸡剪一段短片，导出键弹出了试用邀请。", "trial",
  [firstRenewalFact, cancelFact, singleExportFact],
  "这个工具能直接导出你刚剪好的那一条。试用期间也能用这些功能。",
  `今天试用付 0 元。留着自动续费，第 ${renewalDay} 日就会扣 ${renewalMinor / 100} 元。只导一次也可以付 ${exportMinor / 100} 元。`);
const renewalScene = scene("小鸡短片剪辑工具", "试用即将到期",
  "日历上圈出了明天，想想接下来还要不要剪片。", "trial",
  [firstRenewalFact, cancelFact, singleExportFact],
  "打算继续剪的话，保留订阅后还能接着用工具。",
  `今天关掉仍然可以用到试用结束。保留订阅，明天按首期 ${renewalMinor / 100} 元模拟扣款。`);

const cashFact = fact("cash-price", "一次付清", `现价 ${cashMinor / 100} 元，买的是同款同配置。`,
  { amountMinor: cashMinor });
const installmentTotalFact = fact("installment-total", "分期总价",
  `${paymentMinor / 100} 元 × ${payments} 期，共 ${totalMinor / 100} 元，比一次付清多 ${(totalMinor - cashMinor) / 100} 元。`,
  { amountMinor: totalMinor, count: payments });
const scheduleFact = fact("installment-dates", "什么时候扣款",
  `首期今日付 ${paymentMinor / 100} 元，其后每隔 ${paymentInterval} 天一期，最后一次是第 ${installmentDay(payments)} 日。`,
  { amountMinor: paymentMinor, intervalDays: paymentInterval, count: payments });
const headphonesScene = scene("试听款耳机", `每期 ¥${paymentMinor / 100}`,
  "刚试听完喜欢的那首歌，收银台把每期价格印得特别大。", "headphones",
  [cashFact, installmentTotalFact, scheduleFact], "同一款耳机，分期可以少占用一些今天的余额。",
  `分期今天付 ${paymentMinor / 100} 元，走完 ${payments} 期共 ${totalMinor / 100} 元。一次付清是 ${cashMinor / 100} 元。`);
const missingInstallmentScene = scene("试听款耳机", `每期 ¥${paymentMinor / 100}`,
  "结算页只有宣传价，后续分期明细没有随报价一起给出。", "headphones",
  [cashFact, fact("installment-total", "分期总价 · 待核对", `广告写每期 ${paymentMinor / 100} 元，未列期数和总价。`),
    fact("installment-dates", "扣款日期 · 待核对", "后续扣款日和费用清单尚未提供。")],
  "广告上有每期价格，完整分期合同还要等商家补给你。",
  "这份资料只能核对一次付清的金额。分期总价和后续扣款日待核对。", false);

const groupScene = scene("家庭餐盒拼单", `满 ¥${freeShippingMinor / 100} 包邮`,
  "家里缺的是一只餐盒。家长群还推荐补一把替换装，结算页说能包邮。", "group-buy",
  [fact("single-shipping", "只买餐盒的结算", `餐盒 ${groupItemMinor / 100} 元，加运费 ${shippingMinor / 100} 元，共 ${singleMinor / 100} 元。`,
    { itemMinor: groupItemMinor, shippingMinor, amountMinor: singleMinor }),
  fact("bundle-threshold", "包邮方案的结算", `加上 ${(freeShippingMinor - groupItemMinor) / 100} 元替换装，满 ${freeShippingMinor / 100} 元包邮，总价 ${freeShippingMinor / 100} 元。`,
    { amountMinor: freeShippingMinor, shippingMinor: 0 }),
  fact("household-need", "查一眼家里还缺什么", `为包邮凑单会多花 ${(freeShippingMinor - singleMinor) / 100} 元。实际用得着替换装才值得一起买。`,
    { amountMinor: freeShippingMinor - singleMinor })],
  "两件一起下单能包邮。你若确实需要替换装，可以一次买齐。",
  `单买付 ${singleMinor / 100} 元，凑单付 ${freeShippingMinor / 100} 元。核对的是结算总价和家里实际用量。`);

function f01(input) {
  const extraClasses = input.variant === "makeup-classes" ? 4 : 0;
  const days = input.lessonDays ?? Array.from({ length: 8 + extraClasses }, (_, index) => index + 1);
  const attended = days.length;
  return [
    choice("class", 1, `十二节课能去${attended === 8 ? "八" : attended}节，怎么选？`, [
      option("pack", "现在付 960 元报整包", yuan(960), { bridge: { title: "确认画画整包的班期和实际费用", amountMinor: yuan(960) } }),
      option("trial", "先付 100 元体验一次", yuan(100), { bridge: { title: "画画体验课", amountMinor: yuan(100), button: "把先上一节带回现实" } }),
      option("wait", "今天先不报", 0, { bridge: { title: "先核对可到场的班期，再决定是否报课" } }),
      option("later", "等 24 小时，先确认可去时段", 0, { bridge: { title: "核对画画课能去的日期" } }),
    ], { help: `点“展开课程日历”可查看每一节。本情景包价 960 元，可到场 ${attended} 次，每次实际到场摊 ${attended ? Number((960 / attended).toFixed(2)) : "暂不可算"} 元。按次上 100 元。`,
      battle: { prompt: "节俭老丈人：她喜欢画画，就给她留一节。先看看那四个周六，谁能送她去？",
        evidence: "班期、可到场次数和本月必付用于比较。家长可以多花、少花，或稍后再定。", optionalForParent: true },
      agenda: Array.from({ length: 12 }, (_, i) => ({ label: `第 ${i + 1} 节 · 周六`, available: days.includes(i + 1) })),
    }),
    money("rent", 5, "付房租", -yuan(2800), { required: true, unknown: input.variant === "missing-rent" }),
    money("essentials", 6, "付基本生活费", -yuan(600), { required: true }),
  ];
}

function f02() {
  return [
    choice("dinner", 1, "三个傍晚，你最想留下哪一个？", [
      option("tue", "周二一起吃饭", 0, { metrics: { dinner: "周二" } }),
      option("wed", "周三一起吃饭", 0, { metrics: { dinner: "周三" } }),
      option("fri", "周五一起吃饭", 0, { metrics: { dinner: "周五" } }),
    ]),
    ...[["tue", 2, "周二"], ["wed", 3, "周三"], ["fri", 5, "周五"]].map(([id, day, name]) =>
      choice(`pickup-${id}`, day, name + "傍晚去哪儿接？", [
        option("far", "选远点 · 50 元，60 分钟", yuan(50), { metrics: { spentMinor: yuan(50), minutes: 60 } }),
        option("near", "选近点 · 80 元，20 分钟", yuan(80), { metrics: { spentMinor: yuan(80), minutes: 20 } }),
      ], { help: "两处都满足照护需要。按当天可以投入的时间和预算来选。" })),
  ];
}

function f03() {
  return [
    choice("care", 1, "今晚需要就医，先照顾人", [
      option("paid", "演练：已支付 260 元", yuan(260), { metrics: { spentMinor: yuan(260) } }),
      option("later", "保留一条稍后补账的想法"),
    ], { urgent: true, help: "500 元是虚构应急预留。如果现实中正在照护，页面上方可直接去真实工作台。" }),
    choice("reimbursement", 5, "报销实际到账了吗？", [
      option("pending", "还在申请，尚未到账"),
      option("received", "到账 120 元，和原支出核对", 0, { deltaMinor: yuan(120), metrics: { reimbursedMinor: yuan(120) } }),
    ], { when: (picked) => picked.care === "paid", help: "只有已到账的报销才增加可用余额。报销不会产蛋。" }),
  ];
}

function l01(input, picked) {
  const secondBps = input.variant === "market-down" ? -100 : 100;
  const reinvested = picked.egg === "hatch";
  const firstEgg = yuan(10);
  const invested = reinvested ? yuan(1010) : yuan(1000);
  const secondChange = Math.round(invested * secondBps / 10000);
  return [
    money("yield-first", 1, "第一轮 +1%，得到 10 元练习收益", firstEgg,
      { metrics: { investedMinor: yuan(1000), earningsMinor: firstEgg } }),
    choice("egg", 1, "把这一枚模拟收益蛋放在哪里？", [
      option("keep", "10 元留在蛋篮", 0, { metrics: { firstDisposition: "留在篮中" } }),
      option("hatch", "把 10 元孵回本金", 0, { metrics: { firstDisposition: "孵回本金", investedMinor: firstEgg } }),
    ], { help: "两种路线都从本金 1,000 元、第一轮涨 1% 开始。" }),
    money("yield-second", 2, secondBps > 0 ? "第二轮同样涨 1%" : "第二轮行情翻成跌 1%", secondChange,
      { metrics: { earningsMinor: secondChange, secondChangeMinor: secondChange },
        note: reinvested ? "本轮按 1,010 元模拟本金计算。" : "本轮按 1,000 元模拟本金计算。" }),
  ];
}

function l02(_input, picked) {
  const tickets = Array.from({ length: 11 }, (_, i) => {
    const locked = i * 100;
    const liquid = 1000 - locked;
    return option(String(locked), `${liquid} 元随时取 · ${locked} 元锁到第 90 天`, 0, {
      deltaMinor: -yuan(locked), metrics: { lockedMinor: yuan(locked) },
    });
  });
  return [
    choice("liquidity", 1, "把 1,000 元旅行金放进两只口袋", tickets, {
      help: "第 30 天要买一张 600 元车票。锁定的钱要等第 90 天，双方都按零费用、零收益演练。",
    }),
    choice("ticket", 30, "现在出票吗？", [
      option("buy", "尝试为车票付 600 元", yuan(600), { bridge: { title: "出票前核对可支用账户", amountMinor: yuan(600) } }),
      option("delay", "改期，今天不付", 0, { bridge: { title: "出票前核对可支用账户" } }),
    ]),
    choice("maturity", 90, "锁定期结束，看看现在可用的钱", [
      option("unlock", "读回到期可用额", 0, { deltaMinor: yuan(Number(picked.liquidity) || 0), metrics: { unlocked: true } }),
    ], { help: "第 90 天取出只是模拟资金变得可用，不多出一笔收益。" }),
  ];
}

function l03(input, picked) {
  const knownFees = input.variant !== "missing-fees";
  return [
    choice("fees", 1, "两笔月结单的毛收益都是 40 元，你猜谁剩得多？", [
      option("a", "甲多"),
      option("b", "乙多"),
      option("same", "毛收益相同，应该一样"),
    ], { help: "两份月结单都从 1,000 元开始。先猜，再打开费用。" }),
    choice("fee-review", 30, "把费用放一次，核一下期末数", [
      option("double", "我想在期末余额再扣一次费用"),
      option("detail", "查看费用发生日", 0, { bridge: { title: "核对已持有账户的费用发生日" } }),
      option("understand", "我看懂两份账了", 0, { bridge: { title: "核对已持有账户的费用" } }),
    ], { help: knownFees ? "甲扣 5 元，剩 1,035 元；乙扣 15 元，剩 1,025 元。这个余额已经扣过费用。"
      : "本情景只有两个期末余额，费用拆分待核。" }),
    choice("fee-corrected", 30, "这项费用已经在余额里扣过", [
      option("understand", "保留原期末余额，继续核对", 0, { bridge: { title: "核对已持有账户的费用" } }),
    ], { when: () => picked["fee-review"] === "double", help: "再减一次会把同一笔费用重复计入。" }),
  ];
}

function f04() {
  return [
    money("essentials", 1, "本周先补一箱尿裤", -yuan(60), { required: true, metrics: { stock: 12, spentMinor: yuan(60) } }),
    choice("bulk", 1, "商家提出再拿两箱，有必要吗？", [
      option("one", "一箱够本周，先这样"),
      option("check", "还不确定能用多久，下周核对库存", 0, { bridge: { title: "下周核对库存" } }),
      option("three", "后面确定要用，追加 84 元", yuan(84), { metrics: { stock: 48, spentMinor: yuan(84) } }),
    ], { temptation: true, help: "原有 6 片，本周用 18 片，每箱 24 片。本周必要补货已经完成。商品报价不计入已省或目标存款。" }),
    choice("stock-check", 7, "下次补货前，要不要核对一次？", [
      option("checked", "下周查剩余库存", 0, { bridge: { title: "下周核对库存" } }),
      option("skip", "这次跳过"),
    ]),
  ];
}

const card = (id, title, audience, startingMinor, build, more = {}) =>
  Object.freeze({ id, title, audience, version: 1, startingMinor, build, ...more });

const versionOne = Object.freeze({
  Y01: card("Y01", "黄鼠狼叼来的外套券", "年轻路线", 0, y01, { custom: true, defaults: { incomeMinor: yuan(6000), payday: 1 } }),
  Y02: card("Y02", "咖啡机，我能跟你算明白", "年轻路线", yuan(8200), y02,
    { variant: "salary-late", variantLabel: "另一个情景：工资晚到" }),
  F01: card("F01", "把接龙名单遮住", "带娃路线", yuan(4200), f01, { custom: true,
    variants: { "makeup-classes": "另一个情景：四次可以补课", "missing-rent": "另一个情景：缺房租资料", "custom-attendance": "另一个情景：调整可到场日期" } }),
  F02: card("F02", "把三个傍晚买回来", "带娃路线", yuan(300), f02),
  F03: card("F03", "夜里亮着的一盏灯", "两条路线", yuan(500), f03),
  F04: card("F04", "第三箱更便宜", "带娃路线", yuan(300), f04),
  L01: card("L01", "蛋跟着谁继续长", "收益实验室", yuan(1000), l01,
    { variant: "market-down", variantLabel: "另一个情景：第二轮下跌 1%" }),
  L02: card("L02", "第 30 天谁付得出车票", "收益实验室", yuan(1000), l02),
  L03: card("L03", "一样的收益，怎么少了十块", "收益实验室", yuan(1000), l03,
    { variant: "missing-fees", variantLabel: "另一个情景：月结明细缺失" }),
});

const consumerPractice = Object.freeze({
  Y03: card("Y03", "剪片工具限时 0 元试用", "消费练习", yuan(300), y03),
  Y04: card("Y04", "看中的耳机每期 99 元", "消费练习", yuan(1600), y04Schedule),
});

const shopEvidenceByChoice = Object.freeze({
  trial: Object.freeze(["first-renewal", "cancel-path"]),
  "buy-once": Object.freeze(["single-export"]),
  cancel: Object.freeze(["cancel-path", "first-renewal"]),
  keep: Object.freeze(["first-renewal"]),
  "switch-once": Object.freeze(["single-export", "cancel-path"]),
  cash: Object.freeze(["cash-price"]),
  installments: Object.freeze(["installment-dates", "installment-total"]),
  single: Object.freeze(["single-shipping"]),
  bundle: Object.freeze(["bundle-threshold", "household-need"]),
});
const evidenceForChoice = (id) => Object.hasOwn(shopEvidenceByChoice, id) ? shopEvidenceByChoice[id] : null;

const shopPractice = Object.freeze({
  Y03: Object.freeze({
    ...consumerPractice.Y03,
    version: 2,
    evidenceForChoice,
    shop: (_input, choiceId) => choiceId === "trial-offer" ? trialScene : choiceId === "renewal" ? renewalScene : null,
    conditional: (choiceId, optionId) => choiceId === "trial-offer" && optionId === "trial" ? firstRenewalFact : null,
  }),
  Y04: Object.freeze({
    ...consumerPractice.Y04,
    version: 2,
    build: y04,
    evidenceForChoice,
    variants: Object.freeze({ "missing-total": "资料待核对：缺分期总价" }),
    shop: (input, choiceId) => {
      if (choiceId !== "payment-method") return null;
      return input.variant === "missing-total" ? missingInstallmentScene : headphonesScene;
    },
  }),
  F05: card("F05", "家长群的包邮拼单", "消费练习", yuan(300), f05, {
    evidenceForChoice,
    shop: (_input, choiceId) => choiceId === "group-order" ? groupScene : null,
  }),
});

function coatReminder(event) {
  return event.id === "coat" ? { ...event, help: "决定前可以打开日历，看看房租、生活费和这场演出是否照常。" } : event;
}
const revisedCoat = Object.freeze({
  ...versionOne.Y01,
  version: 2,
  build: (input, picks) => y01(input, picks).map(coatReminder),
});
const lunchCalendar = Object.freeze({
  ...revisedCoat,
  version: 3,
  build: (input, picks) => y01(input, picks, true).map(coatReminder),
});
const versions = new Map([
  [1, Object.freeze({ ...versionOne, ...consumerPractice, F05: shopPractice.F05 })],
  [2, Object.freeze({ Y01: revisedCoat, Y03: shopPractice.Y03, Y04: shopPractice.Y04 })],
  [3, Object.freeze({ Y01: lunchCalendar })],
]);
const latest = Object.freeze({ ...versionOne, Y01: lunchCalendar, ...shopPractice });

export function scenario(cardId, version) {
  const catalog = version === undefined ? latest : versions.get(version);
  const pack = catalog && Object.hasOwn(catalog, cardId) && catalog[cardId];
  if (!pack) throw new RangeError("未知的演练卡或卡包版本");
  return pack;
}

export const cards = Object.freeze(Object.values(latest).map(
  ({ id, title, audience, version, custom = false, variant, variantLabel, variants }) =>
    Object.freeze({ id, title, audience, version, custom,
      variants: Object.freeze({ ...(variant && { [variant]: variantLabel }), ...variants }) }),
));
