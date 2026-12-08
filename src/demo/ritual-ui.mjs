import { funds, money, total, visibleCount } from "/ritual-game.mjs";
import { playSound, stopSound } from "/sounds.mjs";

const select = (key) => document.getElementById("ritual-" + key);
const route = "/v1/game/ritual";
const cacheKey = "chicken-egg.ritual.snapshot";
const pendingKey = "chicken-egg.ritual.pending";
const startKey = "chicken-egg-orca.ritual.start-id";
const preference = "chicken-egg.ritual.approved";
const motionKey = "chicken-egg.reduce-motion";
const soundKey = "chicken-egg.game-sound";
const legacyKeys = ["chicken-egg.h5-first-week.v1", "chicken-egg.quick-market.v1", "chicken-egg.practice.v1"];
let current = null;
let busy = false;
let requestPending = null;
let exitBlocked = false;
let showRetry = false;
let performanceTimer;
let startId;

function node(tag, value = "", className = "") {
  const item = document.createElement(tag);
  item.textContent = value;
  if (className) item.className = className;
  return item;
}
function button(label, onClick, className = "") {
  const control = node("button", label, className);
  control.type = "button";
  control.addEventListener("click", onClick);
  return control;
}

function storageRead(store, key) {
  try { return window[store].getItem(key); }
  catch { return null; }
}

function storageWrite(store, key, value) {
  try {
    if (value === null) window[store].removeItem(key);
    else window[store].setItem(key, value);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function sessionRead(key) {
  try { return JSON.parse(storageRead("sessionStorage", key)); }
  catch { return null; }
}

function status(message = "") {
  select("status").textContent = message;
  select("entry-status").textContent = message;
}

function settings() {
  select("motion").checked = storageRead("localStorage", motionKey) === "1";
  select("sound").checked = storageRead("localStorage", soundKey) === "1";
  select("model").checked = storageRead("sessionStorage", preference) === "1";
  document.documentElement.dataset.reduceMotion = select("motion").checked ? "1" : "0";
}

function effect(cue) {
  if (select("sound").checked) void playSound(cue);
}

function closePerformance() {
  clearTimeout(performanceTimer);
  select("performance").hidden = true;
  select("scene").classList.remove("funds-arrived");
  select("coins").replaceChildren();
}

function animateGrant() {
  if (select("motion").checked || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    effect("ritual-grant");
    return;
  }
  closePerformance();
  select("performance").hidden = false;
  select("scene").classList.add("funds-arrived");
  for (let i = 0; i < 20; i++) {
    const coin = node("b", i % 5 === 0 ? "▰" : "●");
    coin.className = "coin coin-" + i % 10;
    select("coins").append(coin);
  }
  effect("ritual-grant");
  performanceTimer = setTimeout(closePerformance, 1200);
}

function wallet(game) {
  const wrap = select("wallet");
  wrap.hidden = !game.wallet;
  if (!game.wallet) return;
  const amount = node("div", "", "wallet-total");
  amount.append(node("span", "模拟可用总额"), node("strong", money(total(game.wallet))));
  amount.querySelector("strong").id = "ritual-wallet-total";
  if (game.grant && game.phase === "declaration") amount.append(node("small", "已到账 " + money(game.grant.minor)));
  const buckets = node("dl", "", "wallet-buckets");
  for (const [key, label] of Object.entries(funds)) {
    const bucket = node("div");
    const figure = node("dd", money(game.wallet[key]));
    figure.dataset.bucket = key;
    bucket.append(node("dt", label), figure);
    buckets.append(bucket);
  }
  wrap.replaceChildren(amount, buckets);
}

function picture(source, className = "") {
  const frame = node("div", "", "scene-hero " + className);
  const image = node("img");
  image.src = "/art/" + source + ".webp";
  image.alt = "";
  frame.append(image);
  return frame;
}

function scene(game) {
  const wrap = select("scene");
  const card = current.catalog.find((item) => item.id === game.active?.id);
  if (!card) {
    wrap.className = "ritual-scene initial-scene";
    const intro = picture("pastoral-market", "entry-hero");
    intro.append(node("div", "", "entry-shadow"));
    const opening = node("div", "", "scene-story");
    const mascot = node("img", "", "scene-mascot");
    mascot.src = "/art/chick.webp";
    mascot.alt = "";
    opening.append(mascot, node("p", game.wallet ? "小鸡把钱袋搭好，等你带它去逛摊位。" : "小鸡拍拍空钱袋，有句话想先问你。"));
    wrap.replaceChildren(intro, opening);
    return;
  }
  wrap.className = "ritual-scene";
  const copy = node("div", "", "scene-details");
  copy.append(node("span", card.category, "scene-category"), node("h2", card.name), node("strong", money(card.minor), "scene-price"),
    node("p", card.includes));
  if (game.active.surface || game.active.depth || game.intent) {
    const live = node("dl", "", "scene-reflections");
    live.append(node("dt", "想买什么"), node("dd", game.active.surface || "暂未说明"),
      node("dt", "想得到什么"), node("dd", game.active.depth || (game.intent?.status === "candidate" ? "小鸡猜是「" + game.intent.summary + "」" : "暂未说明")),
      node("dt", "此刻想要"), node("dd", game.intent?.status === "confirmed" && game.intent.desire === "now" ? game.intent.summary : "还没说"),
      node("dt", "以后想留"), node("dd", game.intent?.status === "confirmed" && game.intent.desire === "long" ? game.intent.summary : "还没说"));
    copy.append(live);
  }
  wrap.replaceChildren(picture(card.image), copy);
}

function plan(game) {
  const panel = select("plan");
  const item = game.vision;
  panel.hidden = !item?.plan || !game.phase.startsWith("vision");
  if (panel.hidden) return;
  const days = node("ol", "", "plan-days");
  item.plan.days.forEach((day) => days.append(node("li", day)));
  const sections = [node("h2", "生活预演所"), node("p", item.name, "plan-title"),
    node("p", "今天可试 · " + item.reality.try),
    node("p", "试过再判断 · " + item.reality.compare),
    node("p", "付费方案包含 · " + item.reality.paid),
    node("h3", "七天小实验 · 起步 " + money(item.plan.budgetMinor)), days];
  if (["visionPreview", "visionReturn"].includes(game.phase)) {
    const frames = node("ol", "", "plan-scenes");
    item.plan.scenes.forEach((frame) => frames.append(node("li", frame)));
    sections.push(node("h3", "早晨 · 白天 · 夜晚"), frames);
  }
  panel.replaceChildren(...sections);
}

function bubble(row) {
  const item = node("li", "", row.role === "玩家" ? "chat-bubble player-bubble" : "chat-bubble");
  item.dataset.role = row.role;
  if (row.role !== "玩家") item.append(node("span", row.role, "role-label"));
  if (row.text) item.append(node("p", row.text));
  if (row.question) item.append(node("p", row.question, "chat-question"));
  if (row.receiptId) item.dataset.receipt = row.receiptId;
  if (row.modelReceipt?.status === "accepted") {
    const receipt = node("small", "DeepSeek · 本轮已响应", "model-tag");
    receipt.title = row.modelReceipt.model + " · " + row.modelReceipt.id;
    item.append(receipt);
  }
  return item;
}

function thread(game) {
  const log = select("thread");
  log.replaceChildren(...game.dialogue.slice(-6).map(bubble));
  log.scrollTop = log.scrollHeight;
  const reply = game.dialogue.findLast((row) => row.role !== "玩家");
  select("role").textContent = reply?.role ?? "小鸡";
  select("node").textContent = reply?.node ?? "购物场景";
  select("options").replaceChildren(...(reply?.options ?? ["继续逛", "看看三个钱袋"]).map((phrase) =>
    button(phrase, () => send(phrase), "suggestion")));
}

function catalog(game) {
  select("market").hidden = !game.wallet || game.phase === "declaration";
  if (select("market").hidden) return;
  const visible = current.catalog.map((card) => {
    const entry = node("article", "", "catalog-item");
    entry.append(node("span", card.category), node("h3", card.name), node("strong", money(card.minor)),
      node("small", card.includes), button("聊聊这件商品", () => {
        select("market").open = false;
        document.querySelector(".ritual-chat").scrollIntoView({ block: "nearest" });
        void send("看看" + card.name);
      }));
    return entry;
  });
  select("market-items").replaceChildren(...visible);
}

function history(game) {
  const choices = node("ol", "", "receipt-list");
  for (const receipt of [...game.receipts].reverse()) {
    const row = node("li");
    row.append(node("strong", receipt.label), node("span",
      receipt.funds.type === "账户分配" ? "钱袋变动 " + money(receipt.minor) : "模拟支出 " + money(receipt.minor)));
    if (receipt.reviewOn) row.append(node("small", "回看日期 " + new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai", dateStyle: "medium",
    }).format(new Date(receipt.reviewOn))));
    if (receipt.reviewCondition && !receipt.reviewOn) row.append(node("small", "回看条件 " + receipt.reviewCondition));
    if (receipt.scene) row.append(button("回看这个摊位", () => {
      select("journal").open = false;
      void send("看看" + current.catalog.find((card) => card.id === receipt.scene).name);
    }));
    choices.append(row);
  }
  const dialog = node("ol", "", "journal-thread");
  game.dialogue.forEach((row) => dialog.append(bubble(row)));
  const plans = node("ul");
  game.plans.forEach((item) => {
    const row = node("li");
    row.append(node("h3", item.name), node("p", item.plan.action));
    const schedule = node("ol");
    item.plan.days.forEach((day) => schedule.append(node("li", day)));
    row.append(schedule);
    plans.append(row);
  });
  const profile = node("ul");
  game.profile.filter((memo) => memo.enabled).forEach((memo) => profile.append(node("li", memo.name)));
  const wishes = node("ul");
  game.wishes.filter((item) => item.minor > 0).forEach((item) => wishes.append(node("li", item.name + " · " + money(item.minor))));
  select("history").replaceChildren(node("h3", "模拟小票"), choices, node("h3", "七天卡"), plans,
    node("h3", "允许引用的愿望"), profile, node("h3", "愿望袋明细"), wishes, node("h3", "对话记录"), dialog);
  select("privacy").hidden = !game.wallet;
  select("stop-memory").hidden = !game.profile.some((memo) => memo.enabled);
}

function controls() {
  select("start").disabled = busy || !navigator.onLine;
  select("new-demo").disabled = select("start").disabled;
  const unavailable = busy || !current || !navigator.onLine || exitBlocked || !!requestPending;
  select("input").disabled = !current || exitBlocked;
  select("send").disabled = unavailable || !select("input").value.trim();
  select("retry").hidden = !(showRetry || requestPending);
  select("retry").disabled = busy || !navigator.onLine;
  select("retry").textContent = requestPending ? "重试上次消息" : "重新读取";
  select("clear").disabled = unavailable;
  for (const scope of ["options", "market-items", "history", "privacy"]) {
    select(scope).querySelectorAll("button").forEach((control) => { control.disabled = unavailable; });
  }
}

function paint(snapshot, replay = false) {
  current = snapshot;
  select("entry").hidden = true;
  select("layout").hidden = false;
  select("journal").hidden = false;
  storageWrite("sessionStorage", cacheKey, JSON.stringify(current));
  select("model-setting").hidden = !snapshot.modelAvailable;
  select("model-note").hidden = !snapshot.modelAvailable || select("model").checked;
  wallet(snapshot.game);
  scene(snapshot.game);
  plan(snapshot.game);
  thread(snapshot.game);
  catalog(snapshot.game);
  history(snapshot.game);
  controls();
  select("main").setAttribute("aria-busy", "false");
  if (!replay && snapshot.turnReceipt && snapshot.turnReceipt === snapshot.game.grant?.id) animateGrant();
  else if (!replay && snapshot.turnReceipt) effect("stamp");
}

async function request(path = "", init = {}) {
  const response = await fetch(route + path, { cache: "no-store", signal: AbortSignal.timeout(11_000), ...init });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message), { responseStatus: response.status });
  return result;
}

async function load({ start = false } = {}) {
  if (busy) return;
  busy = true;
  controls();
  if (start) status("正在开启演练。");
  try {
    if (start && !startId) {
      startId = storageRead("sessionStorage", startKey) || crypto.randomUUID();
      storageWrite("sessionStorage", startKey, startId);
    }
    const snapshot = await request("", start ? { method: "POST", headers: { "Idempotency-Key": startId } } : {});
    if (!snapshot.game) {
      current = null;
      requestPending = null;
      showRetry = false;
      storageWrite("sessionStorage", pendingKey, null);
      storageWrite("sessionStorage", cacheKey, null);
      select("entry").hidden = false;
      for (const section of ["layout", "journal", "wallet", "market"]) select(section).hidden = true;
      status();
      return;
    }
    startId = null;
    storageWrite("sessionStorage", startKey, null);
    if (requestPending?.runId !== snapshot.game.id) {
      requestPending = null;
      storageWrite("sessionStorage", pendingKey, null);
    }
    showRetry = false;
    paint(snapshot, true);
    status(requestPending ? "上一次发送等待确认，可重试读回原结果。" : "");
  } catch {
    showRetry = true;
    const cached = sessionRead(cacheKey);
    if (cached?.game && !current) paint(cached, true);
    status("集市暂时连不上。可回看已读内容，连接恢复后再继续。");
  } finally {
    busy = false;
    select("main").setAttribute("aria-busy", "false");
    controls();
  }
}

async function transmit(payload) {
  if (busy || !navigator.onLine) return;
  busy = true;
  controls();
  status("小鸡正在听…");
  try {
    const snapshot = await request("/messages", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    requestPending = null;
    storageWrite("sessionStorage", pendingKey, null);
    if (select("input").value.trim() === payload.text) select("input").value = "";
    paint(snapshot, !!snapshot.replay);
    const last = snapshot.game.dialogue.at(-1);
    select("announce").textContent = [last?.text, last?.question].filter(Boolean).join(" ");
    status();
  } catch (error) {
    if (error.responseStatus >= 400 && error.responseStatus < 500) {
      requestPending = null;
      storageWrite("sessionStorage", pendingKey, null);
      if (error.responseStatus === 409) {
        const latest = await request().catch(() => null);
        if (latest?.game) paint(latest, true);
        else showRetry = true;
      }
      if (!select("input").value) select("input").value = payload.text;
      status(error.message || "这条消息需要重试。");
    } else {
      status("还没收到回执。重试会用同一条消息编号。");
    }
  } finally {
    busy = false;
    controls();
  }
}

async function send(phrase) {
  if (busy || exitBlocked || requestPending || !current || !navigator.onLine) return;
  const submitted = phrase.trim();
  if (!submitted || visibleCount(submitted) > 500) {
    status("请写 1 到 500 字，长一点的话可以分几条说。");
    return;
  }
  requestPending = { runId: current.game.id, version: current.game.revision, messageId: crypto.randomUUID(),
    proposalId: current.game.proposals?.id ?? null, text: submitted, allowModel: select("model").checked };
  storageWrite("sessionStorage", pendingKey, JSON.stringify(requestPending));
  await transmit(requestPending);
}

select("compose").addEventListener("submit", (event) => { event.preventDefault(); void send(select("input").value); });
select("input").addEventListener("input", controls);
select("input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send(select("input").value);
  }
});
select("retry").addEventListener("click", () => requestPending ? void transmit(requestPending) : void load());
select("motion").addEventListener("change", () => {
  storageWrite("localStorage", motionKey, select("motion").checked ? "1" : "0");
  if (select("motion").checked) closePerformance();
  settings();
});
select("sound").addEventListener("change", () => {
  storageWrite("localStorage", soundKey, select("sound").checked ? "1" : "0");
  if (select("sound").checked) effect("ritual-hello");
  else stopSound();
});
select("model").addEventListener("change", () => {
  storageWrite("sessionStorage", preference, select("model").checked ? "1" : "0");
  select("model-note").hidden = select("model").checked;
});
select("skip-animation").addEventListener("click", closePerformance);
select("stop-memory").addEventListener("click", () => void send("停用愿望引用"));
select("export").addEventListener("click", () => {
  const file = new Blob([JSON.stringify(current.game, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = node("a");
  link.href = url;
  link.download = "小鸡下蛋-模拟图册.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
select("privacy").addEventListener("submit", (event) => event.preventDefault());
select("clear").addEventListener("click", async () => {
  if (busy || !current) return;
  busy = true;
  controls();
  try {
    const snapshot = await request("/history", { method: "DELETE", headers: { "X-Ritual-Run": current.game.id } });
    select("input").value = "";
    select("clear").closest("details").open = false;
    paint(snapshot, true);
    status("对话已清除，模拟余额与小票可继续使用。");
  } catch (error) {
    status(error.message || "暂时无法清除，请稍后重试。");
  } finally {
    busy = false;
    controls();
  }
});
select("start").addEventListener("click", () => void load({ start: true }));
select("new-demo").addEventListener("click", () => {
  exitBlocked = false;
  storageWrite("localStorage", "chicken-egg.ritual.start-independent", "1");
  select("legacy").hidden = true;
  select("entry").hidden = false;
  void load({ start: true });
});
window.addEventListener("offline", () => { status("当前离线。可回看，输入先留在本页。"); controls(); });
window.addEventListener("online", () => { if (!exitBlocked && !busy) void load(); });
settings();
requestPending = sessionRead(pendingKey);
exitBlocked = !storageRead("localStorage", "chicken-egg.ritual.start-independent") &&
  legacyKeys.some((key) => storageRead("localStorage", key));
if (exitBlocked) {
  select("legacy").hidden = false;
  select("entry").hidden = true;
  select("main").setAttribute("aria-busy", "false");
} else {
  void load();
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/simulation-worker.mjs", { type: "module" }).catch((error) => {
    if (navigator.onLine && !navigator.serviceWorker.controller) console.info("离线外壳尚未保存", error.name);
  });
}
