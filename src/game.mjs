import { cards, lunchPlanChoice, scenario } from "./scenarios.mjs";

export { cards };
export const MAX_MINOR = 1000000000000;
const CNY = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

export function amount(minor) {
  if (!Number.isSafeInteger(minor)) throw new RangeError("金额必须是安全整数分");
  return CNY.format(minor / 100);
}

export function parseAmount(input) {
  const normalized = String(input).trim();
  if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(normalized)) {
    throw new RangeError("请输入非负金额，小数最多两位");
  }
  const [whole, fractional = ""] = normalized.split(".");
  const minor = Number(whole) * 100 + Number(fractional.padEnd(2, "0"));
  if (minor > MAX_MINOR) throw new RangeError("金额超出本演练的可表示范围");
  return minor;
}

function plainRecord(value) {
  return value && Object.getPrototypeOf(value) === Object.prototype;
}

function minorValue(value, name, allowUnknown = false) {
  if (allowUnknown && value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MINOR) {
    throw new RangeError(name + "必须是范围内的非负整数分");
  }
  return value;
}

function wishText(value) {
  if (typeof value !== "string" || Array.from(value).length > 48 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError("愿望请填写不超过 48 个字符的单行文字");
  }
  return value.trim();
}

function normalizedInput(pack, setup) {
  if (!plainRecord(setup)) throw new TypeError("开局资料无效");
  const allowed = new Set(["variant", "wish", "goalMinor", ...(pack.custom ? ["openingMinor"] : []),
    ...(pack.id === "Y01" ? ["incomeMinor", "payday", "sameDayOrder"] : []), ...(pack.id === "F01" ? ["lessonDays"] : [])]);
  for (const key of Object.keys(setup)) {
    if (!allowed.has(key)) throw new TypeError("该演练卡不接受这个开局字段：" + key);
  }
  const input = { ...pack.defaults, openingMinor: pack.startingMinor, wish: "", goalMinor: null, ...setup };
  input.wish = wishText(input.wish);
  input.openingMinor = minorValue(input.openingMinor, "开局现金", true);
  input.goalMinor = minorValue(input.goalMinor, "愿望金额", true);
  if (pack.id === "Y01") {
    input.incomeMinor = minorValue(input.incomeMinor, "到手收入", true);
    if (input.sameDayOrder !== undefined && !["credit-first", "debit-first"].includes(input.sameDayOrder)) {
      throw new RangeError("请选择工资与同日支出的演练顺序");
    }
    if (!Number.isInteger(input.payday) || input.payday < 1 || input.payday > 31) throw new RangeError("发薪日必须在 1 至 31 之间");
  }
  if (Object.hasOwn(input, "lessonDays")) {
    if (!Array.isArray(input.lessonDays) || input.lessonDays.length > 12 ||
        input.lessonDays.some((day) => !Number.isInteger(day) || day < 1 || day > 12) ||
        new Set(input.lessonDays).size !== input.lessonDays.length) throw new TypeError("课程日期必须各自有效且不能重复");
    input.lessonDays = Object.freeze([...input.lessonDays].sort((a, b) => a - b));
  }
  if (Object.hasOwn(input, "variant") && input.variant !== pack.variant && !Object.hasOwn(pack.variants ?? {}, input.variant)) {
    throw new RangeError("这个关卡没有所选情景");
  }
  return Object.freeze(input);
}

function displayDay(cardId, day) {
  return cardId === "F01" ? ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"][day] : "第 " + day + " 日";
}

function addMetrics(target, entries = {}) {
  for (const [key, value] of Object.entries(entries)) {
    target[key] = typeof value === "number" ? (target[key] ?? 0) + value : value;
  }
}

function snapshotChoice(cardId, source) {
  const { id, options, label, day, help, temptation, battle, agenda, urgent, lunchPlan } = source;
  return Object.freeze({
    id, label, day: displayDay(cardId, day), help, temptation, battle: battle && Object.freeze({ ...battle }),
    agenda: agenda && Object.freeze(agenda.map((item) => Object.freeze({ ...item }))), urgent,
    ...(lunchPlan && { lunchPlan: Object.freeze({ ...lunchPlan }) }),
    options: Object.freeze(options.map(({ id, label, costMinor }) => Object.freeze({ id, label, costMinor }))),
  });
}

function execute(cardId, packVersion, input, selections) {
  const pack = scenario(cardId, packVersion);
  let balanceMinor = input.openingMinor;
  let status = "settled";
  let nextChoice = null;
  let shortfall = null;
  let missing = null;
  let lowestMinor = balanceMinor;
  const timeline = [];
  const metrics = {};
  const applied = {};
  const actions = [];
  const events = pack.build(input, selections);
  for (const source of events) {
    if (source.when && !source.when(applied)) continue;
    const { id, label } = source;
    const day = displayDay(cardId, source.day);
    const requiresKnownFunds = source.required || source.unknown;
    if (requiresKnownFunds && (balanceMinor === null || source.unknown)) {
      missing = Object.freeze({ eventId: id, day, reason: source.unknown ? label + "资料待补" : "起点可用余额待补" });
      status = "incomplete";
      break;
    }
    if (source.options && !Object.hasOwn(selections, id)) {
      nextChoice = snapshotChoice(cardId, source);
      status = "playing";
      break;
    }
    const chosen = source.options?.find((item) => item.id === selections[id]) ?? lunchPlanChoice(source.lunchPlan, selections[id]);
    if (source.options && !chosen) throw new RangeError("选择不属于当前事件");
    if (chosen) applied[id] = chosen.id;
    const beforeMinor = balanceMinor;
    const expectedMinor = chosen ? (chosen.deltaMinor ?? -chosen.costMinor) : (source.deltaMinor ?? 0);
    let deltaMinor = expectedMinor || 0;
    let outcome = "posted";
    let optionalShortfallMinor = 0;
    if (deltaMinor < 0 && beforeMinor === null) {
      deltaMinor = 0;
      outcome = "unverified";
    } else if (deltaMinor < 0 && beforeMinor + deltaMinor < 0) {
      if (requiresKnownFunds) {
        outcome = "shortfall";
        status = "shortfall";
        shortfall = Object.freeze({ eventId: id, day, dueMinor: -expectedMinor, missingMinor: -(beforeMinor + expectedMinor) });
      } else {
        outcome = "skipped";
        optionalShortfallMinor = -(beforeMinor + expectedMinor);
      }
      deltaMinor = 0;
    }
    if (outcome === "posted") {
      addMetrics(metrics, chosen?.metrics ?? source.metrics);
      if (chosen?.bridge) {
        actions.push(Object.freeze({ eventId: id, choiceId: chosen.id, ...chosen.bridge }));
      }
    }
    if (balanceMinor !== null) {
      balanceMinor += deltaMinor;
      lowestMinor = Math.min(lowestMinor, balanceMinor);
    }
    const event = { id, day, label, choiceId: chosen?.id ?? null, choiceLabel: chosen?.label ?? null,
      beforeMinor, deltaMinor, balanceMinor, outcome, optionalShortfallMinor, required: source.required === true, note: source.note ?? null };
    if (cardId === "L02" && id === "ticket") {
      metrics.ticketAvailableMinor = beforeMinor;
      metrics.ticketMissingMinor = optionalShortfallMinor;
      metrics.ticketRemainingMinor = balanceMinor;
    }
    timeline.push(Object.freeze(event));
    if (shortfall) break;
  }

  if (cardId === "F02" && status === "settled") {
    actions.push(Object.freeze({ eventId: "dinner", choiceId: applied.dinner,
      title: "为" + metrics.dinner + "晚饭重排接送，和家人确认安排", amountMinor: metrics.spentMinor }));
  }
  if (cardId === "L01" && status === "settled") {
    actions.push(Object.freeze({ eventId: "egg", choiceId: applied.egg, title: "核对已持有账户的结息方式" }));
  }

  return Object.freeze({
    world: "simulation", cardId, packVersion, status, timeline: Object.freeze(timeline), nextChoice, input,
    openingMinor: input.openingMinor, balanceMinor, lowestMinor, shortfall, missing,
    day: nextChoice?.day ?? missing?.day ?? timeline.at(-1)?.day ?? displayDay(cardId, 1),
    metrics: Object.freeze(metrics), actions: Object.freeze(actions), selections: Object.freeze(applied),
  });
}

export function startRun(cardId, setup = {}, packVersion) {
  const pack = scenario(cardId, packVersion);
  return execute(cardId, pack.version, normalizedInput(pack, setup), {});
}

export function choose(run, choiceId, optionId) {
  if (run.world !== "simulation" || run.nextChoice?.id !== choiceId) {
    throw new RangeError("只能改变当前待选事件。已走过的事件可在重生时改变。");
  }
  if (!run.nextChoice.options.some(({ id }) => id === optionId) && !lunchPlanChoice(run.nextChoice.lunchPlan, optionId)) {
    throw new RangeError("选择不属于当前事件");
  }
  return execute(run.cardId, run.packVersion, run.input, { ...run.selections, [choiceId]: optionId });
}

export function rewind(run, choiceId) {
  if (run.world !== "simulation" || !Object.hasOwn(run.selections, choiceId)) {
    throw new RangeError("还没有走到这个决定");
  }
  const prefix = {};
  for (const { id, choiceId: selection } of run.timeline) {
    if (id === choiceId) break;
    if (selection) prefix[id] = selection;
  }
  return execute(run.cardId, run.packVersion, run.input, prefix);
}

export function restoreRun(saved) {
  if (!plainRecord(saved) || !plainRecord(saved.selections)) throw new TypeError("演练存档无效");
  let run = startRun(saved.cardId, saved.input, saved.packVersion);
  const entries = Object.entries(saved.selections);
  const choices = new Map(entries);
  for (let i = 0; i < entries.length; i++) {
    const next = run.nextChoice?.id;
    if (!choices.has(next)) throw new TypeError("演练存档中的事件顺序无效");
    run = choose(run, next, choices.get(next));
    choices.delete(next);
  }
  return run;
}

export function packRun(run) {
  const input = { ...run.input };
  if (!scenario(run.cardId, run.packVersion).custom) delete input.openingMinor;
  return { cardId: run.cardId, packVersion: run.packVersion, input, selections: { ...run.selections } };
}

export function compareRuns(first, second) {
  if (first.cardId !== second.cardId || first.packVersion !== second.packVersion ||
      first.status === "playing" || second.status === "playing") {
    throw new RangeError("请选择同一张卡片的两条已结算路线");
  }
  const sameConditions = ["openingMinor", "incomeMinor", "payday", "sameDayOrder", "variant", "lessonDays"].every(
    (key) => JSON.stringify(first.input[key]) === JSON.stringify(second.input[key]),
  );
  const rows = new Map(first.timeline.map((event) => [event.id, [event, null]]));
  for (const event of second.timeline) {
    if (rows.has(event.id)) rows.get(event.id)[1] = event;
    else rows.set(event.id, [null, event]);
  }
  const changes = [];
  for (const [id, [before, after]] of rows) {
    const differenceMinor = (after?.deltaMinor ?? 0) - (before?.deltaMinor ?? 0);
    if (differenceMinor || before?.choiceId !== after?.choiceId || before?.outcome !== after?.outcome || before?.day !== after?.day) {
      changes.push(Object.freeze({
        id, label: (after ?? before).label, differenceMinor,
        before: before?.outcome ?? "not-reached", after: after?.outcome ?? "not-reached",
        previousDay: before?.day ?? null, nextDay: after?.day ?? null,
        previousChoice: before?.choiceLabel ?? null, nextChoice: after?.choiceLabel ?? null,
      }));
    }
  }
  return Object.freeze({
    differenceMinor: first.status === "incomplete" || second.status === "incomplete" ? null : second.balanceMinor - first.balanceMinor,
    sameConditions, changes: Object.freeze(changes),
  });
}

export function shopScene(run, eventId = run.nextChoice?.id ?? Object.keys(run.selections).at(-1)) {
  const pack = scenario(run.cardId, run.packVersion);
  if (!pack.shop || !eventId) return null;
  const isInstallment = run.cardId === "Y04" && /^installment-\d+$/.test(eventId);
  const isRenewal = run.cardId === "Y03" && ["renewal-notice", "first-renewal"].includes(eventId);
  const choiceId = isInstallment ? "payment-method" : isRenewal ? "renewal" : eventId;
  const scene = pack.shop(run.input, choiceId);
  if (!scene) return null;
  const evidenceIds = isInstallment ? ["installment-dates", "installment-total"]
    : isRenewal ? ["first-renewal"]
      : pack.evidenceForChoice?.(run.selections[choiceId]) ?? scene.evidence.map(({ id }) => id);
  return Object.freeze({ ...scene, choiceId, evidenceIds: Object.freeze(evidenceIds) });
}

export function shopReceipt(before, afterOrChoice) {
  const transition = typeof afterOrChoice === "object" && afterOrChoice !== null;
  const after = transition ? afterOrChoice : before;
  const lastChoice = Object.keys(after.selections).at(-1);
  const choiceId = transition ? before.nextChoice?.id : afterOrChoice ?? lastChoice;
  if (after.cardId !== before.cardId || after.packVersion !== before.packVersion) return null;
  if (!choiceId || !Object.hasOwn(after.selections, choiceId) || !shopScene(after, choiceId)) return null;
  // Reopen the moment after the selected action so later decisions do not change its receipt.
  const run = choiceId === lastChoice ? after : choose(rewind(after, choiceId), choiceId, after.selections[choiceId]);
  const index = run.timeline.findIndex(({ id }) => id === choiceId);
  const entries = run.timeline.slice(index);
  const choice = entries[0];
  const decisionDay = choice.day;
  const todayBalanceMinor = entries.findLast(({ day }) => day === decisionDay).balanceMinor;
  const movements = [];
  for (const { id, day, label, choiceLabel, deltaMinor } of entries) {
    if (deltaMinor >= 0) continue;
    const scene = shopScene(run, id);
    if (scene?.choiceId === choiceId) {
      movements.push(Object.freeze({ id, day, label: choiceLabel ?? label, amountMinor: -deltaMinor, evidenceIds: scene.evidenceIds }));
    }
  }
  const today = Object.freeze(movements.filter(({ day }) => day === decisionDay));
  const future = Object.freeze(movements.filter(({ day }) => day !== decisionDay));
  const sum = (rows) => rows.reduce((total, { amountMinor }) => total + amountMinor, 0);
  const terms = shopScene(run, choiceId);
  const conditionalFact = scenario(run.cardId, run.packVersion).conditional?.(choiceId, choice.choiceId);
  const conditional = Object.freeze(conditionalFact ? [Object.freeze({
    id: conditionalFact.id, day: displayDay(run.cardId, conditionalFact.dayNumber), label: conditionalFact.detail,
    amountMinor: conditionalFact.amountMinor,
  })] : []);
  return Object.freeze({
    choiceId, selectedId: choice.choiceId, choiceLabel: choice.choiceLabel, decisionDay, todayBalanceMinor,
    todayPaidMinor: sum(today), futurePaidMinor: sum(future), totalPaidMinor: sum(movements),
    endingBalanceMinor: run.status === "settled" ? run.balanceMinor : null,
    today, future, conditional, status: run.status, evidenceIds: terms.evidenceIds, termsComplete: terms.termsComplete,
  });
}

export function simulationBridge(run, eventId, sourceKey) {
  const allowed = run.actions.find((action) => action.eventId === eventId);
  if (!allowed || run.status !== "settled" || !/^[a-z0-9/:._-]{1,120}$/i.test(sourceKey)) {
    throw new RangeError("这一步没有可带回现实的行动");
  }
  return Object.freeze({ title: allowed.title, amountMinor: allowed.amountMinor ?? null, sourceKey });
}
