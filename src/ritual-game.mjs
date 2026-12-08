import { defaultScene, ritualCatalog, sceneFor } from "./ritual-catalog.mjs";

export const initialYuan = 150_000;
export const funds = { daily: "节俭预算", wish: "长期意愿账户", joy: "即时快乐限额" };
export const desireNames = { now: "即时欲望", long: "长期意愿", unknown: "未识别" };
export const intentLabels = ["商品需求", "情绪需求", "身份需求", "关系需求", "长期意愿", "即时欲望", "未想清楚"];
const proposalLife = 600_000;
const chooser = ["买原商品", "看看替代", "看看其他决定"];
const skipping = /^(?:先)?(?:跳过(?:这句|反思|预演)?|不想聊了|先到这里)[。！!]?$/u;

export const visibleCount = (text) => Array.from(text).length;
export const money = (minor) => "¥" + (minor / 100).toLocaleString("en-US", {
  minimumFractionDigits: minor % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
});
export const total = (wallet) => wallet.daily + wallet.wish + wallet.joy;

export function allocation(yuan) {
  const daily = Math.floor(yuan * 100 * 0.5);
  const wish = Math.floor(yuan * 100 * 0.3);
  return { daily, wish, joy: yuan * 100 - daily - wish };
}

const nodeForPhase = {
  arrival: "入场", arrivalConfirm: "发钱前", grant: "发钱前", declaration: "预算", budget: "预算", market: "购物场景",
  surface: "购物场景", depth: "购物场景", intentConfirm: "购物场景", visionInvite: "购物场景",
  visionName: "副本", visionRoutine: "副本", visionReality: "副本", visionPlan: "副本",
  visionPreview: "副本", visionReturn: "副本", decision: "决策", decisionConfirm: "决策", review: "复盘",
};

function line(game, text, question, options, action = "无动作", receipt = null, role = "小鸡") {
  const slots = options.slice(0, 3);
  const room = 120 - visibleCount(question) - slots.reduce((sum, item) => sum + visibleCount(item), 0);
  const display = visibleCount(text) > room ? Array.from(text).slice(0, room - 1).join("") + "…" : text;
  game.dialogue.push({
    id: String(game.nextLine++), role, node: nodeForPhase[game.phase],
    text: display, question, options: slots, tags: game.intent?.tags ?? [],
    desire: desireNames[game.intent?.desire ?? "unknown"], action,
    funds: receipt?.funds ?? { type: "无" }, receiptId: receipt?.id ?? null,
  });
}

function mentor(game, text, question, options) {
  line(game, text, question, options, "无动作", null, "生活预演师");
}

export function newRitual(id) {
  const game = {
    id, revision: 0, phase: "arrival", wallet: null, grant: null, proposals: null, receipts: [],
    nextLine: 1, dialogue: [], intro: null, active: null, intent: null, vision: null,
    plans: [], profile: [], wishes: [], decisions: [], modelReceipt: null, reviews: [],
  };
  line(game, "在你拿到第一笔钱之前，我想认真问你。", "你到底在买什么——这件商品、这项服务，还是内心的渴望，或未来某种生活的期待？",
    ["我想买个东西", "我想要一种感受", "我还没想清楚"]);
  return game;
}

function short(value, size = 31) {
  return Array.from(value.replace(/[\p{Cc}<>？?]/gu, " ").trim()).slice(0, size).join("").trim();
}

function clean(text) {
  return text.normalize("NFKC").trim().replace(/[。！!]+$/u, "");
}

function profileFrom(text, interpretation) {
  const mine = short(text);
  if (interpretation) return { ...interpretation, summary: short(interpretation.summary) || mine };
  const desire = /长期|每周|每天|以后|想过|生活|习惯|经常|规律|一直|常态|未来/u.test(text) ? "long"
    : /今天|今晚|现在|此刻|就这次|犒劳|当下|开心|好吃|工艺|款式/u.test(text) ? "now" : "unknown";
  const tags = {
    商品需求: /商品|款式|工艺|食材|设备|服务/u, 情绪需求: /开心|高兴|安心|照顾|累|松|压力|庆祝/u,
    身份需求: /认可|身份|别人怎么看|体面|表达自己/u, 关系需求: /陪|亲子|宝宝|孩子|家人|朋友|关系/u,
  };
  return { summary: mine, desire, tags: Object.keys(tags).filter((tag) => tags[tag].test(text)) };
}

function classify(profile, status) {
  const label = ({ now: "即时欲望", long: "长期意愿", unknown: "未想清楚" })[profile.desire];
  return { ...profile, tags: [...new Set([...profile.tags.filter((item) => !["即时欲望", "长期意愿", "未想清楚"].includes(item)), label])], status };
}

function getAmount(text) {
  if (/[−-]\s*(?:¥\s*)?\d/u.test(text)) return null;
  const match = /(?:^|[^\d.,])(?:¥\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(万|千|元)?(?![\d.,])/u.exec(text);
  if (match) {
    const unit = { 万: 10_000, 千: 1_000 }[match[2]] ?? 1;
    const [whole, fraction = ""] = match[1].replaceAll(",", "").split(".");
    const minor = (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * unit;
    return Number.isSafeInteger(minor) ? minor : null;
  }
  const chinese = /(?:确认|转|挪|留)?([一二两三四五六七八九])\s*(万|千|百)/u.exec(text);
  if (!chinese) return null;
  const digit = "一二三四五六七八九".indexOf(chinese[1]) + 1 || 2;
  return digit * { 万: 1_000_000, 千: 100_000, 百: 10_000 }[chinese[2]];
}

function grantOffer(game, minor, now) {
  const wallet = allocation(minor / 100);
  game.phase = "grant";
  game.proposals = { id: String(game.nextLine), kind: "grant", minor, wallet, expires: now + proposalLife, confirm: "确认领取 " + money(minor) };
  line(game, "模拟 " + money(minor) + "，节俭 " + money(wallet.daily) + "、愿望 " + money(wallet.wish) + "、即时快乐 " + money(wallet.joy) + "。",
    "按这份分法领吗？", [game.proposals.confirm, "我想改金额", "晚点再领"]);
}

function record(game, kind, label, before, after, time, details = {}) {
  const receipt = {
    id: game.id + ":" + game.nextLine, kind, label, at: new Date(time).toISOString(),
    funds: {
      type: kind === "grant" || kind === "transfer" || kind === "invest" ? "账户分配" : kind === "buy" || details.minor > 0 ? "金额变化" : "无",
      before: before && { ...before }, after: after && { ...after }, minor: details.minor ?? 0, source: details.source ?? null, destination: details.destination ?? null,
    },
    ...details,
  };
  game.receipts.push(receipt);
  return receipt;
}

function enter(game, scene) {
  game.phase = "surface";
  game.active = { id: scene.id, instanceId: String(game.nextLine), surface: null, depth: null };
  game.intent = null;
  game.vision = null;
  const memory = [...game.profile].reverse().find((memo) => memo.enabled && (memo.scene === scene.id ||
    ["family", "toy", "stroller", "travel"].includes(scene.id) && ["family", "toy", "stroller", "travel"].includes(memo.scene) ||
    ["camera", "phone"].includes(scene.id) && ["camera", "phone"].includes(memo.scene)));
  const recalls = memory ? "你上次提到「" + short(memory.name, 17) + "」。这次可以换个想法。" : "";
  line(game, scene.name + " " + money(scene.minor) + "。平行世界。" + recalls, scene.surface,
    ["看看原商品", "看看单次或替代", "只看看"], "更新场景卡");
}

function showBudget(game, returnPhase = game.phase) {
  if (returnPhase !== "budget") game.budgetReturn = returnPhase;
  game.phase = "budget";
  line(game, "节俭 " + money(game.wallet.daily) + "、愿望 " + money(game.wallet.wish) + "、快乐 " + money(game.wallet.joy) + "。",
    "怎么分才符合你想保留的选择？", ["按原分法继续", "从快乐转节俭 5000", "看看三个钱袋"]);
}

function decision(game, message = "你可以按现在看重的事来选。") {
  game.phase = "decision";
  line(game, message, "这次想怎么决定？", chooser, "生成决策卡");
}

function pocket(value) {
  if (/节俭|日常/u.test(value)) return "daily";
  if (/快乐|享乐/u.test(value)) return "joy";
  if (/愿望|意愿/u.test(value)) return "wish";
  return null;
}

function parseTransfer(text) {
  const parsed = /(?:从)?(节俭|日常|快乐|愿望|长期意愿)[^节俭日常快乐愿望意]{0,25}(?:到|给|转|挪|留|划)(?:到|给|进|入)?(节俭|日常|快乐|愿望|长期意愿)/u.exec(text);
  if (parsed) return [pocket(parsed[1]), pocket(parsed[2])];
  if (/从|给|转|挪|调/u.test(text)) {
    const explicit = /从(快乐|节俭|日常|愿望|长期意愿)/u.exec(text);
    const other = /给(快乐|节俭|日常|愿望|长期意愿)/u.exec(text);
    if (explicit && other) return [pocket(explicit[1]), pocket(other[1])];
  }
  return null;
}

function offer(game, intent, now) {
  game.phase = "decisionConfirm";
  const { kind, minor = 0, source, destination, label, wish } = intent;
  game.proposals = {
    ...intent, id: String(game.nextLine), expires: now + proposalLife,
    confirm: "确认" + (kind === "transfer" ? "调拨 " + money(minor) :
      kind === "invest" ? "留 " + money(minor) : minor ? "选 " + money(minor) : label),
  };
  const from = source && funds[source];
  if (source && game.wallet[source] < minor) {
    game.proposals = null;
    game.phase = kind === "transfer" ? "budget" : "decision";
    const remaining = game.wallet.daily + game.wallet.joy;
    const additional = !destination && minor > remaining ? "保留愿望钱还差 " + money(minor - remaining) + "。" : "";
    line(game, from + "还差 " + money(minor - game.wallet[source]) + "。" + additional,
      "要调整钱袋、换个办法，还是先等一等？", destination ? ["看看三个钱袋", "按原分法继续"] : ["看看三个钱袋", "看看替代", "晚一点再决定"], "生成决策卡");
    return;
  }
  const payment = destination ? money(minor) + " 从" + from + "移到" + funds[destination] + "。总额 " + money(total(game.wallet)) + "。"
    : minor ? label + " " + money(minor) + "，用" + from + "，该袋剩 " + money(game.wallet[source] - minor) + "，总额 " + money(total(game.wallet) - minor) + "。"
    : label + "。这一步支出 " + money(0) + "。";
  const suffix = destination ? (wish ? "对应「" + short(wish, 14) + "」。" : "") +
    from + "剩 " + money(game.wallet[source] - minor) + "，" + funds[destination] + "到 " + money(game.wallet[destination] + minor) + "。" : "";
  line(game, payment + suffix, "确认这个选择吗？", [game.proposals.confirm, "改选择", "先暂停"], "生成决策卡", {
    funds: { type: destination ? "账户分配" : minor ? "金额变化" : "无", status: "预计", minor, source, destination },
  });
}

function approval(text, proposal, seenId) {
  if (!proposal || seenId !== proposal.id) return false;
  if (text === clean(proposal.confirm) || text === "确认") return true;
  const amountWords = /^(?:确认(?:领取|把|转|挪|调拨|留|选|买|订|体验))\s*(?:¥\s*)?(?:[0-9][0-9,.]*\s*(?:元|万|千)?|[一二两三四五六七八九](?:万|千|百))?$/u;
  if (!amountWords.test(text)) return false;
  const amount = getAmount(text);
  if (proposal.kind === "grant") return /^确认领取/u.test(text) && (text === "确认领取" || amount === proposal.minor);
  if (["invest", "transfer"].includes(proposal.kind)) return /^确认(?:把|转|挪|调拨|留)/u.test(text) && amount === proposal.minor;
  return /^确认(?:选|买|订|体验)/u.test(text) && amount !== null && amount === proposal.minor;
}

function commit(game, proposal, now) {
  const before = { ...game.wallet };
  const { kind, source, destination, minor = 0, label } = proposal;
  if (source) game.wallet[source] -= minor;
  if (destination) game.wallet[destination] += minor;
  if (source === "wish" || destination === "wish") {
    const entry = game.wishes.find((item) => item.name === proposal.wish);
    if (entry) entry.minor += source === "wish" ? -minor : minor;
    else if (destination === "wish" && proposal.wish) game.wishes.push({ name: proposal.wish, minor });
  }
  const receipt = record(game, kind, label, before, { ...game.wallet }, now, {
    scene: kind === "transfer" ? null : game.active?.id,
    instanceId: kind === "transfer" ? null : game.active?.instanceId,
    proposalId: proposal.id, source, destination, minor, wish: proposal.wish, reviewOn: proposal.reviewOn, reviewCondition: proposal.reviewCondition,
  });
  receipt.funds.status = "已执行";
  game.proposals = null;
  if (kind === "transfer") {
    const next = game.budgetReturn ?? "market";
    game.budgetReturn = null;
    game.phase = next;
    const options = next === "decision" ? chooser : ["去集市", "看看三个钱袋"];
    line(game, "调拨已记。总额 " + money(total(game.wallet)) + "。", "现在想做什么？", options, "修改预算", receipt);
    return;
  }
  game.decisions.push({ scene: game.active.id, instanceId: game.active.instanceId, label, receipt: receipt.id, desire: game.intent?.desire ?? "unknown",
    summary: game.intent?.status === "confirmed" ? game.intent.summary : null, reviewOn: proposal.reviewOn ?? null, reviewCondition: proposal.reviewCondition ?? null });
  game.phase = "review";
  line(game, label + "已记，余额 " + money(total(game.wallet)) + "。",
    minor && !destination ? "这笔钱花在了你真正想要的生活上吗？" : "你想保留刚才这个决定吗？",
    ["刚刚好", "下次想试另一种", "先跳过"], "结束对话", receipt);
}

function buildPreview(draft) {
  const routine = draft.routine || "留出十分钟做这件事";
  const backup = draft.backup || "挤不开时先试五分钟";
  return {
    action: routine, backup, budgetMinor: 0,
    days: ["第 1 天：先试「" + routine + "」。记下开始时遇到的一件事。",
      "第 2–3 天：选一天再试，忙时用备用方案。", "第 4 天：看哪个时段最容易安排。",
      "第 5–6 天：按最合适的时段试一次。", "第 7 天：回看这件事是否值得留下，再决定要不要用预算。"],
    scenes: ["早晨｜先在日历给「" + routine + "」留一小格。",
      "白天｜日程变了。你可以试「" + backup + "」。",
      "夜晚｜你记下哪一刻最接近「" + draft.name + "」。"],
  };
}

function visionTurn(game, text, interpretation) {
  const draft = game.vision;
  if (text === "回摊位" || text === "回原摊位" || text === "直接回摊位" || text === "先停一下" || text === "不想聊了") {
    draft.status = draft.status === "saved" ? "saved" : "paused";
    decision(game, "原来的摊位还在。预演草稿已留在这里。");
    return;
  }
  if (game.phase === "visionName") {
    if (text === "把名字改一下") {
      mentor(game, "我给这个名字留着位置。", "你想用哪几个字来命名？", ["用原来的名字", "先留空", "回摊位"]);
      return;
    }
    draft.name = skipping.test(text) || text === "用原来的名字" || text === "先留空" ? draft.name : short(text, 18);
    game.phase = "visionRoutine";
    mentor(game, "愿景写作「" + draft.name + "」。", "你想先把哪一件事安排进某个时段？", ["午饭后试十分钟", "周末留一点时间", "回摊位"]);
  } else if (game.phase === "visionRoutine") {
    draft.routine = skipping.test(text) ? sceneFor(game.active.id).free : short(text, 38);
    game.phase = "visionReality";
    mentor(game, "先试「" + draft.routine + "」。也可以" + sceneFor(game.active.id).free + "。",
      interpretation?.desire === "long" ? "要是有一天突然忙，你还留得住哪一步？" : "忙起来时，你还留得住哪一步？",
      ["先试五分钟", "只记下最合适的时段", "回摊位"]);
  } else if (game.phase === "visionReality") {
    draft.backup = skipping.test(text) ? "先留五分钟" : short(text, 32);
    const scene = sceneFor(game.active.id);
    draft.reality = { try: scene.free, compare: scene.alternative.name + " " + money(scene.alternative.minor), paid: scene.includes };
    draft.plan = buildPreview(draft);
    game.phase = "visionPlan";
    mentor(game, "七天卡已写好，起步新增支出 ¥0。有需要可以回摊看「" + scene.alternative.name + "」。",
      "要先看这一天怎么过吗？", ["开始预演", "跳过预演", "回摊位"]);
  } else if (game.phase === "visionPlan") {
    if (text === "开始预演") {
      game.phase = "visionPreview";
      mentor(game, "早晨留一格，白天应付变化，夜晚留一句。", "哪一幕想改？", ["改夜晚", "这样挺像我", "直接回摊位"]);
    } else {
      game.phase = "visionReturn";
      mentor(game, "七天卡还在。", "现在要存计划，还是回摊位？", ["保存七天卡", "回摊位", "再改时间"]);
    }
  } else if (game.phase === "visionPreview") {
    if (text === "改夜晚") {
      mentor(game, "我会把你说的写进晚上。", "夜晚具体要改成什么样？", ["晚上先陪家人", "夜晚只记一句", "直接回摊位"]);
      return;
    }
    if (!skipping.test(text) && text !== "这样挺像我") {
      draft.plan.scenes[2] = "夜晚｜" + short(text, 58) + "。";
    }
    game.phase = "visionReturn";
    mentor(game, "这一天已经预演过。", "要把七天卡收进图册吗？", ["保存七天卡", "回摊位", "再改时间"]);
  } else if (game.phase === "visionReturn") {
    if (text === "再改时间") {
      game.phase = "visionRoutine";
      mentor(game, "时间可以重排。", "你想把这件事移到什么时候？", ["改到午饭后", "改到周末", "回摊位"]);
      return;
    }
    if (!/保存|同意以后提|只存这次/u.test(text)) {
      decision(game, "预演留在这里。我们回到了原摊。");
      return;
    }
    draft.status = "saved";
    if (!game.plans.some((item) => item.id === draft.id)) game.plans.push({ ...draft, scene: game.active.id });
    if (text === "保存七天卡") {
      mentor(game, "七天卡已放进图册。", "下次逛相近的摊位，我可以提起这句愿望吗？", ["同意以后提", "只存这次", "回摊位"]);
      return;
    }
    if (text === "同意以后提" && !game.profile.some((item) => item.id === draft.id)) {
      game.profile.push({ id: draft.id, scene: game.active.id, name: draft.name, enabled: true });
    }
    decision(game, "计划已经保存。原来的商品和备选都可以接着考虑。");
  }
}

export function modelContext(game, input) {
  const text = clean(input);
  if (skipping.test(text) || /^(?:回摊位|看看原商品|看看单次或替代|看领取提案|先留空|开始预演|改夜晚|这样挺像我|保存七天卡|同意以后提|只存这次|我想改说法)$/u.test(text)) return null;
  if (!["arrival", "arrivalConfirm", "depth", "intentConfirm", "visionName", "visionRoutine", "visionReality", "visionPreview"].includes(game.phase)) return null;
  if (game.phase === "arrivalConfirm" && /^(?:对|是|确认)/u.test(text)) return null;
  if (game.phase === "intentConfirm" && /^(?:对|是|确认|就这次|以后常有|先留空)/u.test(text)) return null;
  return { phase: game.phase, scene: sceneFor(game.active?.id)?.name ?? "入场仪式", previous: game.intent?.summary ?? game.intro?.summary ?? "", text: short(text, 220) };
}

export function applyRitual(game, input, seenId, now, model = null) {
  const text = clean(input);
  const scene = sceneFor(game.active?.id);
  const interpretation = model?.status === "accepted" ? model.interpretation : null;
  game.modelReceipt = model?.status === "accepted" ? model.receipt : null;
  game.dialogue.push({ id: String(game.nextLine++), role: "玩家", node: nodeForPhase[game.phase], text: input });
  const playerId = game.dialogue.at(-1).id;
  game.revision++;
  if (text === "停用愿望引用") {
    game.profile.forEach((memo) => { memo.enabled = false; });
    const prior = game.dialogue.findLast((item) => item.role !== "玩家");
    line(game, "以后会从你这次的回答开始。", prior?.question ?? "", prior?.options ?? ["继续逛", "看看三个钱袋"]);
    return;
  }
  if (game.phase === "arrival" || game.phase === "arrivalConfirm") {
    if (game.phase === "arrivalConfirm" && /^(?:对(?:，|,|$)|是(?:的|$)|确认(?:按未想清楚继续)?$)/u.test(text)) {
      game.intro.confirmedMessageId = playerId;
      grantOffer(game, initialYuan * 100, now);
      return;
    }
    if (text === "我想改说法") {
      game.phase = "arrival";
      line(game, "好，我听你重新说。", "你想到的是什么？", ["我想买个东西", "我想要一种感受", "我还没想清楚"]);
      return;
    }
    const summary = /未想清楚|还没想|不想聊|先跳过|先留空|^跳过$/u.test(text) ? "未想清楚" : profileFrom(text, interpretation).summary;
    game.intro = { summary, answerMessageId: playerId, reflectionMessageId: String(game.nextLine) };
    game.phase = "arrivalConfirm";
    line(game, "我听见「" + summary + "」。", "这样理解，可以吗？",
      [summary === "未想清楚" ? "确认按未想清楚继续" : "对，是这个意思", "我想改说法", "先留空"]);
    return;
  }
  if (game.phase === "grant") {
    const proposal = game.proposals;
    if (approval(text, proposal, seenId) && proposal.expires >= now && game.intro?.confirmedMessageId && !game.grant) {
      game.wallet = { ...proposal.wallet };
      game.grant = record(game, "grant", "模拟初始资金", null, game.wallet, now, { minor: proposal.minor, proposalId: proposal.id });
      game.grant.funds.status = "已执行";
      game.proposals = null;
      game.phase = "declaration";
      line(game, "这笔钱来自你刚确认的模拟预算。它会变少，也会变成选择的结果。请节俭地花，它代表你的选择权。",
        "", ["看看三个钱袋", "去集市"], "发钱", game.grant);
      return;
    }
    const minor = getAmount(text);
    if (minor && !/^确认/u.test(text) && minor % 100 === 0 && minor >= 10_000 && minor <= 30_000_000) {
      grantOffer(game, minor, now);
      return;
    }
    if (skipping.test(text) || /晚点|暂停/u.test(text)) {
      line(game, "钱还在袋口。等你回来，可以接着领。", "", ["看领取提案", "我想改金额"]);
    } else if (text === "我想改金额" || minor !== null && !/^确认/u.test(text)) {
      line(game, "可用 ¥100 到 ¥300,000 的整数金额。", "这局想从多少开始？", ["换回 ¥150,000", "晚点再领"]);
    } else {
      grantOffer(game, proposal?.minor ?? initialYuan * 100, now);
    }
    return;
  }
  if (game.phase === "declaration") {
    if (/钱袋|预算/u.test(text)) showBudget(game, "market");
    else enter(game, sceneFor(defaultScene));
    return;
  }
  if (game.phase.startsWith("vision") && game.phase !== "visionInvite") {
    visionTurn(game, text, interpretation);
    return;
  }

  if (/^(?:看看三个钱袋|调整预算|改预算|聊聊钱袋|预算)$/u.test(text) && game.phase !== "decisionConfirm") {
    showBudget(game, game.phase);
    return;
  }
  const selected = ritualCatalog.find((item) => text === "看看" + item.name);
  if (selected && !["decisionConfirm", "budget"].includes(game.phase)) {
    enter(game, selected);
    return;
  }
  if (text === "换个摊位" || text === "继续逛") {
    game.proposals = null;
    game.phase = "market";
    line(game, "集市还开着。可在商品卡里浏览，也可以直接说出摊位名。", "下一站想看哪一摊？",
      ["看看主厨双人晚餐", "看看亲子成长中心年包", "看看三洲慢旅行套餐"]);
    return;
  }

  switch (game.phase) {
    case "budget": {
      const pockets = parseTransfer(text);
      if (text === "按原分法继续" || skipping.test(text)) {
        const next = game.budgetReturn;
        game.budgetReturn = null;
        if (next === "decision") decision(game);
        else if (next && !["market", "declaration"].includes(next)) {
          game.phase = next;
          const prior = game.dialogue.findLast((item) => item.role !== "玩家" && item.node === nodeForPhase[next]);
          line(game, "沿用现在的预算。", prior?.question ?? "", prior?.options ?? ["去集市", "继续逛"]);
        } else enter(game, sceneFor(defaultScene));
        return;
      }
      const minor = getAmount(text);
      if (pockets && pockets[0] !== pockets[1] && Number.isSafeInteger(minor) && minor > 0) {
        const [source, destination] = pockets;
        const wish = source === "wish" ? game.wishes.find((item) => text.includes(item.name))?.name : undefined;
        const designated = game.wishes.reduce((sum, item) => sum + item.minor, 0);
        const available = wish ? game.wishes.find((item) => item.name === wish).minor : game.wallet.wish - designated;
        if (source === "wish" && minor > available) {
          line(game, "这部分愿望余额不够。请改金额，或写出要释放的愿望名。", "", ["看看三个钱袋", "按原分法继续"]);
        } else {
          offer(game, { kind: "transfer", minor, source, destination, wish, label: "调拨" }, now);
        }
      } else line(game, "例如「从快乐转节俭 5000」。", "你想从哪个钱袋挪多少？", ["从快乐转节俭 5000", "按原分法继续"]);
      return;
    }
    case "market":
      enter(game, sceneFor(defaultScene));
      return;
    case "surface":
      game.active.surface = skipping.test(text) ? null : short(text);
      game.phase = "depth";
      line(game, game.active.surface ? "你想看看「" + game.active.surface + "」。" : "商品先放在这里。", scene.deep,
        ["我想要这种体验", "我想过一种生活", "跳过这句"], "更新场景卡");
      return;
    case "depth":
    case "intentConfirm": {
      if (skipping.test(text) || text === "先留空") {
        game.intent = classify({ desire: "unknown", tags: [], summary: "" }, "skipped");
        decision(game, "想法先留空。");
        return;
      }
      if (game.phase === "intentConfirm" && /^(?:确认|是|对|就这次|以后常有)/u.test(text)) {
        if (text === "就这次") game.intent.desire = "now";
        if (text === "以后常有") game.intent.desire = "long";
        game.intent = classify(game.intent, "confirmed");
        game.active.depth = game.intent.summary;
        if (game.intent.desire === "long") {
          game.phase = "visionInvite";
          line(game, "你想留住「" + game.intent.summary + "」。", "去生活预演所先试一遍这样的七天吗？",
            ["去生活预演所", "这次先不聊", "看看替代"], "开副本");
        } else decision(game);
        return;
      }
      if (text === "我想改说法") {
        game.phase = "depth";
        line(game, "把刚才的说法先放下。", scene.deep, ["我想要这种体验", "我想过一种生活", "跳过这句"]);
        return;
      }
      game.intent = classify(profileFrom(text, interpretation), "candidate");
      game.phase = "intentConfirm";
      const q = game.intent.desire === "long" ? "这是你想留下的日常吗？"
        : game.intent.desire === "now" ? "这次先照顾此刻的感觉，对吗？" : "这更像此刻想要，还是以后也想留下？";
      line(game, "我听见「" + game.intent.summary + "」。", q,
        game.intent.desire === "unknown" ? ["就这次", "以后常有", "先留空"] : ["对，是这个意思", "我想改说法", "先留空"], "更新场景卡");
      return;
    }
    case "visionInvite":
      if (text !== "去生活预演所" && text !== "先去预演") {
        decision(game, "好，先在摊位看选择。");
        if (text === "看看替代") alternatives(game, scene);
        return;
      }
      openVision(game, scene);
      return;
    case "decision":
      earlierDecision(game, text, now, scene);
      return;
    case "decisionConfirm": {
      const proposal = game.proposals;
      if (approval(text, proposal, seenId)) {
        if (proposal.expires >= now) commit(game, proposal, now);
        else offer(game, proposal, now);
        return;
      }
      if (/^确认/u.test(text)) {
        offer(game, proposal, now);
        return;
      }
      game.proposals = null;
      if (proposal.kind === "transfer") showBudget(game, game.budgetReturn ?? "market");
      else if (skipping.test(text) || /暂停|改选择/u.test(text)) decision(game, "先停在这个摊位。");
      else earlierDecision(game, text, now, scene);
      return;
    }
    case "review":
      if (!skipping.test(text)) game.reviews.push({ receiptId: game.decisions.at(-1)?.receipt, text: short(text, 80) });
      game.phase = "market";
      line(game, "小票在图册里，能随时回来看。", "还想看看哪个摊位？",
        ["继续逛", "看看亲子成长中心年包", "看看三洲慢旅行套餐"], "结束对话");
      return;
  }
}

function alternatives(game, scene) {
  line(game, scene.alternative.name + " " + money(scene.alternative.minor) + "。也可以" + scene.free + "，新增 ¥0。",
    "你想试哪一个？", ["选付费替代", "选零元替代", "晚一点再决定"], "生成决策卡");
}

function openVision(game, scene) {
  game.phase = "visionName";
  if (!game.vision || game.vision.status === "saved") {
    game.vision = { id: game.id + ":plan:" + game.nextLine, scene: scene.id,
      name: short(game.intent?.summary || scene.theme, 18), status: "active" };
  } else game.vision.status = "active";
  mentor(game, "原摊还在。暂时把这段生活叫做「" + game.vision.name + "」。",
    "你想怎么给它起名？", ["用原来的名字", "把名字改一下", "回摊位"]);
}

function earlierDecision(game, text, now, scene) {
  game.phase = "decision";
  const source = /从快乐|用快乐/u.test(text) ? "joy" : /从节俭|用节俭|从日常|用日常/u.test(text) ? "daily" : scene.source;
  if (/生活预演所|直接预演|继续预演/u.test(text)) {
    openVision(game, scene);
    return;
  }
  if (/^(?:买原商品|买|订|预约|就买|我想买|我想订|买吧|订吧)/u.test(text) && !/不买|不订|别买|别订/u.test(text)) {
    offer(game, { kind: "buy", label: scene.name, source, minor: scene.minor }, now);
    return;
  }
  if (/选付费替代|单次|午市|一站/u.test(text)) {
    offer(game, { kind: "alternative", label: scene.alternative.name, source, minor: scene.alternative.minor }, now);
    return;
  }
  if (/选零元替代|在家试|免费替代/u.test(text)) {
    offer(game, { kind: "alternative", label: scene.free, minor: 0 }, now);
    return;
  }
  if (/不买|不订|先不选/u.test(text)) {
    offer(game, { kind: "decline", label: "先不买" }, now);
    return;
  }
  if (/明天|延迟|晚一点|七天后|过几天|下周|等到/u.test(text)) {
    const written = /\b(20\d{2}-\d{2}-\d{2})\b/u.exec(text)?.[1];
    const exact = written ? Date.parse(written + "T12:00:00+08:00") : NaN;
    if (written && (!Number.isFinite(exact) || new Date(exact).toISOString().slice(0, 10) !== written || exact < now)) {
      line(game, "回看日期没读明白。可以写一个将来的日期。", "你想等到什么时候？", ["明天再看", "七天后再看", "先暂停"]);
      return;
    }
    const days = /七天|下周/u.test(text) ? 7 : 1;
    const reviewCondition = /(?:等到|延迟到)\s*(.{1,40})/u.exec(text)?.[1] || null;
    const label = written ? "到 " + written + " 再看" : reviewCondition ? "等到「" + short(reviewCondition, 16) + "」再看" :
      days === 7 ? "七天后再看" : "明天再看";
    const reviewOn = written ? new Date(exact).toISOString() : reviewCondition ? null : new Date(now + days * 86_400_000).toISOString();
    offer(game, { kind: "delay", label, reviewOn, reviewCondition }, now);
    return;
  }
  if (/留愿望钱|愿望账户|长期意愿/u.test(text)) {
    const minor = getAmount(text);
    if (minor && minor > 0) {
      const wish = short(game.vision?.name || game.intent?.summary || scene.theme, 18);
      offer(game, { kind: "invest", label: "为愿望留钱", source, destination: "wish", wish, minor }, now);
    } else {
      line(game, "这一步只把模拟金额留给愿望。", "想留多少？", ["留愿望钱 1000", "看看三个钱袋", "先暂停"]);
    }
    return;
  }
  if (/看看替代|换一个办法/u.test(text)) {
    alternatives(game, scene);
    return;
  }
  if (text === "看看其他决定") {
    line(game, "每个选项都可以收下一张小票。", "这次先怎么安排？", ["先不买", "晚一点再决定", "留愿望钱"]);
    return;
  }
  decision(game, "可以继续看，也可以先不动这笔钱。");
}
