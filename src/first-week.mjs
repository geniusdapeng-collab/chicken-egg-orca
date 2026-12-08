import { MARKET_FIRST_ITEMS } from "./market-first.mjs";

export const DECORATIONS = Object.freeze([
  Object.freeze({ id: "grass-nest", label: "铺上第一层草", name: "草窝", cost: 1 }),
  Object.freeze({ id: "wood-sign", label: "立起小院木牌", name: "木牌", cost: 2 }),
]);
const visitor = (id, unlock, title, prompt, budget, options) => Object.freeze({
  id, unlock, title, prompt, budget, options: Object.freeze(options.map(Object.freeze)),
});
export const VISITORS = Object.freeze([
  visitor("breakfast", 2, "给两个人买早餐", "邻居赶早班，想带两份早餐。她留了 ¥25，问你怎么配。", 2500, [
    { id: "separate", label: "两份饭团和豆浆", cost: 1800, answer: "两份各 ¥9，一共 ¥18。两人都能吃到，还留 ¥7。" },
    { id: "pair", label: "双人早餐篮", cost: 2200, answer: "双人早餐 ¥22，多一份水果，手上还留 ¥3。" },
  ]),
  visitor("group-buy", 3, "帮邻居核对包邮拼单", "家里缺一只餐盒，今天预留 ¥140。群里说多带一件替换装就包邮。", 14000, [
    { id: "single", label: "买一只餐盒", cost: 8700, answer: "餐盒 ¥79 加运费 ¥8，一共 ¥87。手上还留 ¥53。" },
    { id: "bundle", label: "餐盒加替换装", cost: 12900, answer: "凑单共 ¥129，免运费，手上留 ¥11。确实用得到替换装时可以这样买。" },
  ]),
]);
export const ATLAS = Object.freeze([
  Object.freeze({ id: "food", name: "吃食", art: "drink", items: ["plum-soda", "persimmon-jam"] }),
  Object.freeze({ id: "craft", name: "手艺", art: "stamp", items: ["chick-stamp", "clay-pot"] }),
  Object.freeze({ id: "home", name: "家用", art: "basket", items: ["picnic-basket", "paper-lantern"] }),
]);
for (const entry of ATLAS) Object.freeze(entry.items);
const marketIds = new Set(MARKET_FIRST_ITEMS.map(({ id }) => id));
const calendar = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const dayMs = 86400000;
function validDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export function businessDay(now = new Date()) {
  if (validDay(now)) return now;
  if (!(now instanceof Date) || !Number.isFinite(now.valueOf())) throw new RangeError("日期无效");
  const parts = Object.fromEntries(calendar.formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
}

export function createFirstWeek() {
  return { version: 1, first: null, date: null, visits: [], dailyEarned: 0, stamps: 0, decor: [],
    seen: [], orders: {}, atlas: false };
}
const record = (state) => state && Object.getPrototypeOf(state) === Object.prototype;
const unique = (items, possible) => Array.isArray(items) && new Set(items).size === items.length && items.every((item) => possible.has(item));
const decoIds = new Set(DECORATIONS.map(({ id }) => id));
const emptyOrders = (orders) => Object.keys(orders).length === 0;
const elapsed = (first, date) => (Date.parse(date) - Date.parse(first)) / dayMs + 1;

export function restoreFirstWeek(state) {
  const keys = Object.keys(createFirstWeek());
  if (!record(state) || Object.keys(state).length !== keys.length || !keys.every((key) => Object.hasOwn(state, key)) ||
      state.version !== 1 || (state.first !== null && !validDay(state.first)) ||
      (state.date !== null && !validDay(state.date)) ||
      !unique(state.visits, marketIds) || !unique(state.seen, marketIds) || !unique(state.decor, decoIds) ||
      !record(state.orders) || typeof state.atlas !== "boolean" ||
      !Number.isInteger(state.stamps) || state.stamps < 0 || !Number.isInteger(state.dailyEarned) || state.dailyEarned < 0 ||
      state.dailyEarned > (state.visits.length >= 3 ? 2 : Number(state.visits.length > 0)) ||
      state.visits.some((item) => !state.seen.includes(item)) ||
      state.decor.some((id, i) => id !== DECORATIONS[i].id) ||
      state.stamps > DECORATIONS.filter(({ id }) => !state.decor.includes(id)).reduce((value, { cost }) => value + cost, 0)) {
    throw new TypeError("首周进度存档无法读取");
  }
  if (!state.first && (state.date || state.visits.length || state.stamps || state.seen.length || state.decor.length || !emptyOrders(state.orders) || state.atlas)) {
    throw new TypeError("首周起点缺失");
  }
  if (state.first && (!state.date || state.date < state.first || !state.seen.length)) throw new TypeError("首周日期有误");
  const day = state.first ? elapsed(state.first, state.date) : 0;
  if (Object.entries(state.orders).some(([id, option]) => !VISITORS.some((order) =>
    order.id === id && day >= order.unlock && order.options.some((entry) => entry.id === option))) ||
    state.atlas && (day < 7 || !ATLAS.every((entry) => entry.items.some((item) => state.seen.includes(item))))) {
    throw new TypeError("首周解锁记录有误");
  }
  return state;
}

function onDate(state, date) {
  if (!state.first || date <= state.date) return state;
  return { ...state, date, visits: [], dailyEarned: 0 };
}

export function firstWeekView(state, now = new Date()) {
  const date = businessDay(now);
  const current = onDate(state, date);
  const day = current.first ? elapsed(current.first, current.date) : 1;
  const decorations = DECORATIONS.map((entry, index) => ({
    ...entry, placed: current.decor.includes(entry.id), ready: index === current.decor.length && current.stamps >= entry.cost,
    next: index === current.decor.length,
  }));
  const visitors = VISITORS.map((entry) => ({
    ...entry, open: day >= entry.unlock, selected: entry.options.find((option) => option.id === current.orders[entry.id]) ?? null,
  }));
  const entries = ATLAS.map((entry) => ({ ...entry, seen: entry.items.some((id) => current.seen.includes(id)) }));
  const atlas = { open: day >= 7, claimed: current.atlas, count: entries.filter((entry) => entry.seen).length, entries };
  return { day, started: Boolean(current.first), date: current.date ?? date, stamps: current.stamps, visits: current.visits.length,
    dailyEarned: current.dailyEarned, decorations, visitors, atlas };
}

export function advanceFirstWeek(state, event, now = new Date()) {
  const date = businessDay(now);
  const current = onDate(state, date);
  if (event.type === "refresh") return current;
  if (event.type === "market-choice") {
    if (!marketIds.has(event.itemId) || !["buy", "skip"].includes(event.action)) throw new RangeError("集市选择无效");
    if (current.visits.includes(event.itemId)) return current;
    const visits = [...current.visits, event.itemId];
    const seen = current.seen.includes(event.itemId) ? current.seen : [...current.seen, event.itemId];
    const cap = DECORATIONS.slice(current.decor.length).reduce((value, { cost }) => value + cost, 0);
    const milestone = visits.length === 1 || visits.length === 3;
    const earn = milestone && current.stamps < cap ? 1 : 0;
    return { ...current, first: current.first ?? date, date: current.date ?? date, visits, seen,
      stamps: current.stamps + earn, dailyEarned: current.dailyEarned + earn };
  }
  const view = firstWeekView(current, date);
  if (event.type === "place-decoration") {
    const entry = view.decorations.find(({ id }) => id === event.id);
    if (!entry) throw new RangeError("装饰无效");
    return entry.ready ? { ...current, stamps: current.stamps - entry.cost, decor: [...current.decor, entry.id] } : current;
  }
  if (event.type === "complete-visitor") {
    const order = view.visitors.find(({ id }) => id === event.id);
    if (!order?.options.some(({ id }) => id === event.optionId)) throw new RangeError("来客单选项无效");
    return order.open && !order.selected ? { ...current, orders: { ...current.orders, [order.id]: event.optionId } } : current;
  }
  if (event.type === "claim-atlas") return view.atlas.open && view.atlas.count === ATLAS.length && !current.atlas ? { ...current, atlas: true } : current;
  throw new RangeError("首周行动无效");
}

export function nextAffordable(round) {
  return MARKET_FIRST_ITEMS.slice(round.position + 1).find(({ priceMinor }) => priceMinor <= round.balanceMinor);
}
