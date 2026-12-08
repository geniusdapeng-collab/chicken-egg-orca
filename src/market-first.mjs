export const MARKET_FIRST_BUDGET_MINOR = 15_000;

const marketItems = [
  { id: "plum-soda", name: "青梅气泡饮", description: "冰过的青梅和细气泡，逛累了喝一口。", priceMinor: 1200, art: "drink",
    stall: "小叶饮品铺", detail: "一杯现做青梅饮，随杯附吸管。" },
  { id: "chick-stamp", name: "木刻小鸡印章", description: "往本子上盖一下，小鸡就留下一个脚印。", priceMinor: 2800, art: "stamp",
    stall: "阿满木作摊", detail: "一枚手刻木章，配一盒赭色印泥。" },
  { id: "picnic-basket", name: "田园野餐篮", description: "装得下两盒点心和一块野餐布。", priceMinor: 7900, art: "basket",
    stall: "柳婶编篮摊", detail: "一只手编提篮，附一块可拆洗的方格衬布。" },
  { id: "clay-pot", name: "手工陶土花盆", description: "一圈手捏的小波浪，正好种株新薄荷。", priceMinor: 3600, art: "pot",
    stall: "山脚陶陶摊", detail: "一只陶土盆配一个接水碟，底部有排水孔。" },
  { id: "persimmon-jam", name: "柿子桂花酱", description: "一小罐秋天，明早抹在热吐司上。", priceMinor: 3200, art: "jam",
    stall: "桂姨果酱铺", detail: "一罐柿子桂花果酱。商品卡的标价包含玻璃罐。" },
  { id: "paper-lantern", name: "小灯笼", description: "把一点暖黄带回家，挂在小鸡的屋檐下。", priceMinor: 2700, art: "lantern",
    stall: "晚灯纸艺铺", detail: "一只纸灯笼，附挂绳与一盏电池暖灯。" },
];

export const MARKET_FIRST_ITEMS = Object.freeze(marketItems.map(Object.freeze));
const isAction = (value) => value === "buy" || value === "skip";

function createRun(decisions, finishedEarly = false) {
  const position = decisions.length;
  const finishReason = finishedEarly ? "early" : position === MARKET_FIRST_ITEMS.length ? "all-items" : null;
  const balanceMinor = decisions.at(-1)?.balanceMinor ?? MARKET_FIRST_BUDGET_MINOR;
  return Object.freeze({
    status: finishReason ? "finished" : "shopping",
    finishReason,
    position,
    openingMinor: MARKET_FIRST_BUDGET_MINOR,
    spentMinor: MARKET_FIRST_BUDGET_MINOR - balanceMinor,
    balanceMinor,
    nextItem: finishReason ? null : MARKET_FIRST_ITEMS[position],
    decisions: Object.freeze(decisions),
    boughtCount: decisions.filter(({ action }) => action === "buy").length,
  });
}

export function startQuickMarket() {
  return createRun([]);
}

export function chooseQuickMarket(run, expectedItemId, action) {
  if (!isAction(action)) throw new TypeError("请选择买下或下一件");
  const item = run.nextItem;
  // A repeated click from the previous card must never buy or skip the current one.
  if (!item || item.id !== expectedItemId) return run;
  const amountMinor = action === "buy" ? item.priceMinor : 0;
  if (amountMinor > run.balanceMinor) throw new RangeError("游戏零钱不足");
  const decision = Object.freeze({ item, action, amountMinor, balanceMinor: run.balanceMinor - amountMinor });
  return createRun([...run.decisions, decision]);
}

export function finishQuickMarket(run) {
  return run.status === "finished" ? run : createRun(run.decisions, true);
}

export function packQuickMarket(run) {
  return {
    version: 1,
    decisions: run.decisions.map(({ item, action }) => ({ id: item.id, action })),
    finishedEarly: run.finishReason === "early",
  };
}

function fields(value, keys) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function restoreQuickMarket(saved) {
  if (!fields(saved, ["version", "decisions", "finishedEarly"]) || saved.version !== 1 ||
    !Array.isArray(saved.decisions) || saved.decisions.length > MARKET_FIRST_ITEMS.length ||
    typeof saved.finishedEarly !== "boolean" ||
    (saved.finishedEarly && saved.decisions.length === MARKET_FIRST_ITEMS.length)) {
    throw new TypeError("逛集市的进度无法读回");
  }
  let run = startQuickMarket();
  for (const decision of saved.decisions) {
    if (!fields(decision, ["id", "action"]) || decision.id !== run.nextItem.id || !isAction(decision.action)) {
      throw new TypeError("存档中的商品顺序或选择无效");
    }
    run = chooseQuickMarket(run, decision.id, decision.action);
  }
  return saved.finishedEarly ? finishQuickMarket(run) : run;
}
