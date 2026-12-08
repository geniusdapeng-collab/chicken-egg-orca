import {
  MARKET_FIRST_ITEMS, chooseQuickMarket, finishQuickMarket, packQuickMarket, restoreQuickMarket, startQuickMarket,
} from "/market-first.mjs";
import { advanceFirstWeek, createFirstWeek, firstWeekView, nextAffordable, restoreFirstWeek } from "/first-week.mjs";
import { weekCalendar, weekYard } from "/first-week-ui.mjs";
import { createWeekStudy } from "/first-week-study.mjs";
import { studyPanel } from "/first-week-study-ui.mjs";

const key = "chicken-egg.h5-first-week.v1";
const previousKey = "chicken-egg.quick-market.v1";
const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const price = (minor) => currency.format(minor / 100);
const artPath = (item) => "/art/market-stall-" + item.art + ".webp";

function element(tag, label = "", style = "") {
  const node = document.createElement(tag);
  node.textContent = label;
  node.className = style;
  return node;
}

function button(label, style, onClick) {
  const node = element("button", label, style);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function stats(label, value, name) {
  const group = element("div", "", "quick-stat");
  const output = element("dd", value);
  output.dataset[name] = "";
  group.append(element("dt", label), output);
  return group;
}

function illustration(item, current = false) {
  const image = element("img");
  image.src = artPath(item);
  image.alt = "";
  image.width = 512;
  image.height = 512;
  image.decoding = "async";
  if (current) image.fetchPriority = "high";
  return image;
}

function readStorage() {
  try { return { ok: true, raw: localStorage.getItem(key) }; }
  catch { return { ok: false, raw: null }; }
}

function freshState(round = startQuickMarket()) {
  return { round, week: createFirstWeek(), runId: crypto.randomUUID() };
}
function readSave(raw) {
  if (raw === null) {
    const legacy = globalThis.localStorage.getItem(previousKey);
    return freshState(legacy === null ? undefined : restoreQuickMarket(JSON.parse(legacy)));
  }
  const save = JSON.parse(raw);
  if (save?.version !== 1 || typeof save.runId !== "string") throw new TypeError("赶集存档无效");
  return { runId: save.runId, round: restoreQuickMarket(save.round), week: restoreFirstWeek(save.week) };
}

export function createQuickMarketView({ onCue = () => {} } = {}) {
  const panel = element("section", "", "quick-market");
  panel.dataset.marketRoot = "";
  const header = element("header", "", "quick-heading");
  const title = element("h1", "小鸡赶集");
  title.tabIndex = -1;
  header.append(title, element("p", "用 ¥150 游戏币逛集，为家里挑东西，也给小鸡布置小院。"));
  const body = element("div", "", "quick-body");
  const live = element("p", "", "quick-feedback");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  const navigation = element("nav", "", "quick-navigation");
  navigation.setAttribute("aria-label", "其他游戏模式");
  const story = element("a", "故事模式 · 存档与消费练习 →");
  story.href = "/?mode=story";
  navigation.append(story);
  panel.append(header, live, body, navigation);
  let storage;
  try { storage = localStorage; } catch { /* The market works with an in-memory save. */ }
  const study = createWeekStudy({ storage });
  const trial = studyPanel(study, {
    onConsent: () => { noteOpen(); observe(); },
    onExpose: () => emit("ad_option_shown", {}, "concept"),
    onAnswer: (answer) => emit("ad_option_selected", { answer }, "concept"),
  });
  const footer = element("div", "", "week-footer");
  const concept = trial.concept();
  panel.append(footer, trial.panel);

  const initial = readStorage();
  let lastSaved = initial.raw;
  let persistence = initial.ok;
  let data;
  let round;
  let lockUntil = 0;
  let lockLabel = "";
  let announcement = "";
  let feedbackAction;
  let pose = "idle";
  let calendarOpen = false;
  let observer;
  try { data = initial.ok ? readSave(lastSaved) : freshState(); }
  catch {
    data = freshState();
    announcement = "上一次赶集的记录读不出来，已打开新一轮。";
  }
  round = data.round;
  if (!persistence) announcement = "浏览器暂时无法保存。这一轮仍然可以继续。";

  function emit(type, fields = {}, once = null) {
    return study.record(type, fields, { runId: data.runId, once });
  }

  function noteOpen() {
    emit("opened", { fresh: !data.week.first && round.position === 0 && round.status === "shopping", day: firstWeekView(data.week).day }, true);
  }

  function observe() {
    observer?.disconnect();
    if (!study.read() || typeof IntersectionObserver !== "function") return;
    observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !target.isConnected || document.hidden) continue;
        const key = target.dataset;
        if (target.hasAttribute("data-skip")) emit("offer_ready", { slot: round.position + 1, affordable: round.nextItem?.priceMinor <= round.balanceMinor }, data.runId + ":" + round.position);
        if (key.weekReward) emit("reward_visible", { milestone: key.weekReward }, firstWeekView(data.week).date + key.weekReward);
        if (key.weekGrowth) emit("growth_visible", { part: key.weekGrowth }, key.weekGrowth);
        if (key.weekTask) emit("task_visible", { task: key.weekTask }, key.weekTask);
        if (target === live && feedbackAction) emit("feedback", { action: feedbackAction }, data.runId + ":" + round.position + feedbackAction);
        observer.unobserve(target);
      }
    }, { threshold: .25 });
    for (const target of panel.querySelectorAll("[data-skip], [data-week-reward], [data-week-growth], [data-week-task], .quick-feedback")) observer.observe(target);
  }

  function serialize(operation) {
    const guarded = () => { if (panel.isConnected) operation(); };
    if (navigator.locks) {
      void navigator.locks.request(key, guarded).catch(() => { live.textContent = "本次操作暂未保存，请再试一次。"; });
    } else guarded();
  }

  function writeRound(next, focusTarget, week = data.week) {
    round = next;
    data = { ...data, round, week };
    if (persistence) {
      try {
        const raw = JSON.stringify({ version: 1, runId: data.runId, round: packQuickMarket(round), week });
        localStorage.setItem(key, raw);
        lastSaved = raw;
      } catch {
        persistence = false;
        announcement += " 浏览器暂时无法保存，这一轮仍可继续。";
      }
    }
    draw(focusTarget);
  }

  function sync() {
    if (!persistence) return true;
    const disk = readStorage();
    if (!disk.ok) {
      persistence = false;
      return true;
    }
    if (disk.raw === lastSaved) return true;
    lastSaved = disk.raw;
    try {
      data = readSave(lastSaved);
      round = data.round;
      announcement = "已读回另一页的进度。请看一下现在这件商品。";
    } catch {
      announcement = "另一页的记录暂时读不出来。当前页面的进度仍可继续。";
    }
    draw("stage");
    return false;
  }

  function choose(id, action, inputEvent) {
    serialize(() => chooseNow(id, action, inputEvent.detail === 0));
  }

  function chooseNow(id, action, keyboard = false) {
    if (performance.now() < lockUntil || !sync()) return;
    const item = round.nextItem;
    if (item?.id !== id || (action === "buy" && item.priceMinor > round.balanceMinor)) return;
    const affordable = action === "affordable-next" ? nextAffordable(round) : null;
    if (action === "affordable-next" && !affordable) return;
    let next = chooseQuickMarket(round, id, action === "buy" ? "buy" : "skip");
    while (affordable && next.nextItem?.id !== affordable.id) {
      next = chooseQuickMarket(next, next.nextItem.id, "skip");
    }
    if (next === round) return;
    const bought = action === "buy";
    announcement = bought ? "已入袋 · " + item.name + " −" + price(item.priceMinor) + " · 还剩 " + price(next.balanceMinor)
      : affordable ? "已换到买得起的摊 · 余额没变" : "已放回 · " + item.name + " · 余额没变";
    feedbackAction = action;
    pose = bought ? "buy" : "skip";
    lockLabel = bought ? "装袋中" : "换摊中";
    lockUntil = performance.now() + (bought ? 250 : 130);
    const week = advanceFirstWeek(data.week, { type: "market-choice", itemId: id, action: bought ? "buy" : "skip" });
    emit("choice", { action, slot: round.position + 1 });
    writeRound(next, next.status === "finished" ? "receipt" : keyboard ? "stage" : null, week);
    recordReturn();
    onCue(pose);
  }

  function stop() {
    serialize(stopNow);
  }

  function stopNow() {
    if (!sync()) return;
    const next = finishQuickMarket(round);
    if (next === round) return;
    announcement = "这趟账已收好。";
    feedbackAction = "close";
    pose = "idle";
    emit("choice", { action: "close", slot: round.position });
    writeRound(next, "receipt");
  }

  function restart() {
    serialize(() => {
      if (!sync()) return;
      announcement = "新一轮开始。";
      feedbackAction = null;
      pose = "idle";
      lockUntil = 0;
      data.runId = crypto.randomUUID();
      writeRound(startQuickMarket(), "stage");
    });
  }

  function recordReturn() {
    const { day, date } = firstWeekView(data.week);
    if (day > 1) emit("return_action", { day }, date);
  }

  function weekAction(event) {
    serialize(() => {
      if (!sync()) return;
      const week = advanceFirstWeek(data.week, event);
      if (week === data.week) return;
      feedbackAction = null;
      if (event.type === "place-decoration") {
        pose = event.id;
        announcement = event.id === "grass-nest" ? "小鸡住进草窝了。" : "小院的木牌立起来了。";
        emit("growth", { part: event.id });
      } else {
        pose = event.type === "complete-visitor" ? "visitor" : "atlas";
        announcement = event.type === "complete-visitor" ? "来客单已收进小院记录。" : "周末图册已收好。";
        emit("task_done", { task: event.id ?? "atlas" });
      }
      writeRound(round, event.type === "place-decoration" ? "yard" : "calendar", week);
      recordReturn();
      onCue(pose);
    });
  }

  function running() {
    const { nextItem: item } = round;
    const section = element("article", "", "quick-stall");
    section.dataset.itemId = item.id;
    const stall = element("div", "", "quick-art");
    stall.append(illustration(item, true));
    const card = element("div", "", "quick-card");
    const label = element("div", "", "quick-item-label");
    label.append(element("span", item.stall), element("span", "第 " + (round.position + 1) + " / " + MARKET_FIRST_ITEMS.length + " 件"));
    const itemTitle = element("h2", item.name);
    itemTitle.tabIndex = -1;
    itemTitle.dataset.stageTitle = "";
    const cost = element("p", price(item.priceMinor), "quick-price");
    cost.dataset.itemPrice = "";
    card.append(label, itemTitle, element("p", item.description, "quick-description"));
    if (round.position === 1 || round.position === 2) {
      card.append(element("p", "试试看，带走 ¥79 的篮子，还留 ¥40。", "week-budget"));
    }
    card.append(cost);
    const controls = element("div", "", "quick-actions");
    const fits = round.balanceMinor >= item.priceMinor;
    const buy = button(fits ? "买下 · " + price(item.priceMinor) : "钱不够 · 差 " + price(item.priceMinor - round.balanceMinor), "quick-buy", (event) => choose(item.id, "buy", event));
    buy.dataset.buy = "";
    buy.disabled = !fits;
    const skip = button("换一件", fits ? "quick-skip" : "quick-skip quick-skip-primary", (event) => choose(item.id, "skip", event));
    skip.dataset.skip = "";
    controls.append(buy, skip);
    card.append(controls);
    const possible = !fits && nextAffordable(round);
    let shortcut;
    if (possible) {
      const count = MARKET_FIRST_ITEMS.indexOf(possible) - round.position;
      shortcut = button("跳过 " + count + " 件，去看 " + price(possible.priceMinor) + " 的" + possible.name,
        "week-shortcut", (event) => choose(item.id, "affordable-next", event));
      shortcut.dataset.affordableNext = "";
      card.append(shortcut);
    }
    const wait = lockUntil - performance.now();
    if (wait > 0) {
      section.dataset.busy = "true";
      const buttons = [buy, skip, shortcut].filter(Boolean);
      const original = buy.textContent;
      if (fits) buy.textContent = lockLabel;
      for (const control of buttons) control.setAttribute("aria-disabled", "true");
      setTimeout(() => {
        delete section.dataset.busy;
        if (fits) buy.textContent = original;
        for (const control of buttons) control.removeAttribute("aria-disabled");
      }, wait);
    }
    if (item.detail) {
      const detail = element("details", "", "quick-details");
      detail.append(element("summary", "看看商品细节"), element("p", item.detail));
      card.append(detail);
    }
    section.append(stall, card);
    const tracker = element("ol", "", "quick-track");
    tracker.setAttribute("aria-label", "本轮逛集进度");
    for (const [index, deliverable] of MARKET_FIRST_ITEMS.entries()) {
      const state = index < round.position ? round.decisions[index].action : index === round.position ? "current" : "later";
      const dot = element("li");
      dot.dataset.state = state;
      if (state === "current") dot.setAttribute("aria-current", "step");
      const labels = { buy: "已买", skip: "已放回", current: "正在看", later: "还没逛到" };
      dot.append(element("span", deliverable.name + "，" + labels[state], "quick-sr"));
      tracker.append(dot);
    }
    section.append(tracker);
    return section;
  }

  function receipt() {
    const section = element("section", "", "quick-ticket");
    section.dataset.receipt = "";
    section.dataset.finished = "";
    const heading = element("h2", "赶集小票");
    heading.tabIndex = -1;
    heading.dataset.receiptTitle = "";
    const purchased = round.decisions.filter(({ action }) => action === "buy");
    const metrics = element("dl", "", "quick-receipt-money");
    metrics.append(stats("共花了", price(round.spentMinor), "totalSpent"), stats("还剩", price(round.balanceMinor), "totalRemaining"));
    section.append(heading, metrics);
    if (!purchased.length) section.append(element("p", "这趟没买东西，游戏币都还在。", "quick-empty"));
    const list = element("ul", "", "quick-ticket-lines");
    for (const { item, action, amountMinor } of round.decisions) {
      const row = element("li");
      row.dataset.line = action;
      row.append(illustration(item), element("span", item.name),
        element("strong", action === "buy" ? price(amountMinor) : "放回"));
      list.append(row);
    }
    if (list.childElementCount) section.append(list);
    const basket = purchased.some(({ item }) => item.id === "picnic-basket");
    if (basket) {
      section.append(element("p", round.balanceMinor >= 4000 ? "野餐篮已买到，手上留够了 ¥40。" :
        "野餐篮已买到，距离留 ¥40 还差 " + price(4000 - round.balanceMinor) + "。", "week-budget"));
    }
    if (purchased.length) {
      const compare = element("details", "", "week-comparison");
      compare.append(element("summary", "只重选一件看看差多少"));
      const result = element("p", "", "muted");
      result.setAttribute("role", "status");
      for (const { item } of purchased) {
        const redo = button("放回" + item.name + "试试", "week-shortcut", () => {
          let trial = startQuickMarket();
          for (const decision of round.decisions) {
            trial = chooseQuickMarket(trial, decision.item.id, decision.item.id === item.id ? "skip" : decision.action);
          }
          result.textContent = "原来剩 " + price(round.balanceMinor) + " · 这样剩 " + price(trial.balanceMinor) +
            " · 相差 " + price(trial.balanceMinor - round.balanceMinor);
          emit("comparison");
        });
        compare.append(redo);
      }
      compare.append(result);
      section.append(compare);
    }
    const yard = button("去看小鸡的小院", "quick-buy quick-again", () => focusWeek("yard"));
    const again = button("再逛一轮", "quick-skip quick-again", restart);
    again.dataset.restart = "";
    section.append(yard, " ", again);
    return section;
  }

  function focusWeek(target) {
    const selector = target === "yard" ? "#first-week-yard" : "[data-week-calendar] > summary";
    const control = panel.querySelector(selector);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "nearest" });
  }

  function draw(focusTarget) {
    const buying = round.status === "shopping";
    const top = element("div", "", "quick-pocket");
    const wallet = element("dl", "", "quick-pocket-money");
    wallet.append(stats("手上还有 · 游戏币", price(round.balanceMinor), "balance"), stats("已买", round.boughtCount + " 件", "purchased"));
    top.append(wallet);
    if (buying) {
      const checkout = button("收摊看小票", "quick-checkout", stop);
      checkout.dataset.receipt = "";
      checkout.dataset.checkout = "";
      top.append(checkout);
    }
    panel.dataset.phase = round.status;
    const view = firstWeekView(data.week);
    const yard = weekYard(view, { pose, onAction: weekAction });
    body.replaceChildren(top, yard, buying ? running() : receipt());
    const calendar = weekCalendar(view, { open: calendarOpen, onToggle: (open) => { if (calendar.isConnected) calendarOpen = open; }, onAction: weekAction });
    const pending = view.visitors.some((order) => order.open && !order.selected) || view.atlas.open && !view.atlas.claimed;
    if (pending) {
      const letter = button("小院有新来客或图册", "week-shortcut", () => {
        calendar.open = true;
        focusWeek("calendar");
      });
      letter.dataset.weekLetter = "";
      yard.querySelector(".week-status").append(letter);
    }
    footer.replaceChildren(calendar);
    if (round.status === "finished" && round.position > 0) footer.append(concept);
    live.textContent = announcement;
    observe();
    if (focusTarget === "yard" || focusTarget === "calendar") { focusWeek(focusTarget); return; }
    if (focusTarget) {
      const focus = panel.querySelector(focusTarget === "receipt" ? "[data-receipt-title]" : "[data-stage-title], [data-receipt-title]");
      focus?.focus({ preventScroll: true });
      if (focus && (focusTarget === "receipt" || focus.getBoundingClientRect().bottom < 0)) {
        panel.scrollIntoView({ block: "start", behavior: "instant" });
      }
    }
  }

  panel.addEventListener("keydown", (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target.matches("[data-buy], [data-skip]")) {
      event.preventDefault();
    }
  });
  draw();
  if (study.read()) noteOpen();
  function refreshWeek() {
    serialize(() => {
      if (!sync()) return;
      const week = advanceFirstWeek(data.week, { type: "refresh" });
      if (week !== data.week) { pose = "idle"; writeRound(round, null, week); }
    });
  }
  document.addEventListener("visibilitychange", function track() {
    if (!panel.isConnected) { document.removeEventListener("visibilitychange", track); return; }
    emit(document.hidden ? "hidden" : "resumed");
    if (!document.hidden) { refreshWeek(); observe(); }
  });
  queueMicrotask(refreshWeek);
  return { panel, title };
}
