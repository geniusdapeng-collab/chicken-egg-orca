import { amount, cards, choose, compareRuns, parseAmount, restoreRun, shopReceipt, shopScene, simulationBridge } from "/game.mjs";
import { evidenceLink, marketDecision, marketEntrance, marketReceipt } from "/shop-journey.mjs";
import { createTransferPractice } from "/transfer-practice.mjs";
import { createQuickMarketView } from "/market-first-ui.mjs";
import { character, gameScene, storyMotion, storyStop } from "/visuals.mjs";
import { cardStories, chapters } from "/story-content.mjs";
import { lessonFor, trapFor } from "/trap-lessons.mjs";
import { playSound, stopSound } from "/sounds.mjs";
import {
  SAVE_KEY, STAMPS, addRun, allocateSimulation, allocationAvailable, branchRun, chooseInSave,
  mergeSaves, newSave, openEvidence, selectBranch, selectRun, selectedRun, setRoles, validateSave,
} from "/game-save.mjs";

const main = document.querySelector("#game");
const saveStatus = document.querySelector("#save-status");
const pilotPanel = document.querySelector("#pilot-observation");
const pilotToggle = document.querySelector("#pilot-toggle");
const pilotLink = document.querySelector("#pilot-link");
const pilotStatus = document.querySelector("#pilot-status");
const motionToggle = document.querySelector("#motion-toggle");
const motionKey = "chicken-egg.reduce-motion";
const soundToggle = document.querySelector("#sound-toggle");
const soundKey = "chicken-egg.game-sound";
const bridgeKey = "chicken-egg.bridge.v1";
const cloudResumeKey = "chicken-egg.simulation-reference.v1";
const pilotDeviceKey = "chicken-egg.pilot-device.v1";
let cloud = null;
let cloudId = null;
let compareCloud = null;
let diskVersion = null;
let syncVersion = 0;
let storageAvailable = true;
let storageWarning = "";
let save = newSave();
let screen = new URLSearchParams(window.location.search).get("mode") === "story" ? "story" : "home";
let sceneMotion;
let turnResult;
let reduction = false;
let soundEnabled = false;
let pilotAvailable = false;
let pilotAccountConsent = false;
let pilotBusy = false;
let pilotEvents = Promise.resolve();
const transferPractice = createTransferPractice();

function updateMotionControl() {
  if (reduction) document.documentElement.dataset.reduceMotion = "1";
  else delete document.documentElement.dataset.reduceMotion;
  motionToggle.setAttribute("aria-pressed", String(reduction));
}

function readMotionPreference() {
  try { reduction = localStorage.getItem(motionKey) === "1"; }
  catch {
    // Retain the preference chosen in this page when storage is unavailable.
  }
  updateMotionControl();
}

motionToggle.addEventListener("click", () => {
  reduction = !reduction;
  updateMotionControl();
  try {
    if (reduction) localStorage.setItem(motionKey, "1");
    else localStorage.removeItem(motionKey);
  } catch {
    notification("动效设置已在本页生效。浏览器暂时无法保存该设置。", true);
  }
});

function readSoundPreference() {
  try { setSoundPreference(localStorage.getItem(soundKey) === "1"); }
  catch { setSoundPreference(false); }
}

function setSoundPreference(enabled) {
  soundEnabled = enabled;
  soundToggle.setAttribute("aria-pressed", String(enabled));
  if (!enabled) stopSound();
}

function isCareStory() {
  return screen === "play" && selectedRun(save)?.run.cardId === "F03" ||
    screen === "cloud" && cloud?.run?.cardId === "F03";
}

function soundForScene(effect) {
  if (isCareStory()) { stopSound(); return; }
  if (effect && soundEnabled) void playSound(["rewind", "hatch"].includes(effect) ? effect : "step");
}

soundToggle.addEventListener("click", () => {
  setSoundPreference(!soundEnabled);
  try {
    if (soundEnabled) localStorage.setItem(soundKey, "1");
    else localStorage.removeItem(soundKey);
  } catch {
    notification("音效设置已在本页生效。浏览器暂时无法保存该设置。", true);
  }
  if (soundEnabled && !isCareStory()) {
    void playSound("step").then((played) => {
      if (!played && soundEnabled && !isCareStory()) notification("浏览器暂时无法播放音效。", true);
    });
  }
});

function readLocal() {
  const raw = localStorage.getItem(SAVE_KEY);
  return { raw, value: raw ? validateSave(JSON.parse(raw)) : newSave() };
}

function initialize() {
  try {
    const result = readLocal();
    diskVersion = result.raw;
    save = result.value;
    saveStatus.textContent = "演练资料存于此设备";
  } catch (error) {
    // A malformed save remains in storage until the player explicitly chooses to start over.
    try {
      diskVersion = localStorage.getItem(SAVE_KEY);
      storageWarning = "本机旧存档暂时无法读回，可以开始新演练。";
    } catch {
      storageAvailable = false;
      storageWarning = "当前浏览器不允许保存，关闭页面后进度会清除。";
    }
  }
}

function element(tag, content = "", className = "") {
  const item = document.createElement(tag);
  item.textContent = content;
  item.className = className;
  return item;
}

function button(text, callback, className = "") {
  const item = element("button", text, className);
  item.type = "button";
  item.addEventListener("click", callback);
  return item;
}

function heading(text) {
  const item = element("h1", text);
  item.tabIndex = -1;
  return item;
}

function reveal(caption, content, onOpen) {
  const details = element("details", "", "details");
  details.append(element("summary", caption), content);
  if (onOpen) details.addEventListener("toggle", () => { if (details.open) onOpen(); });
  return details;
}

function link(label, path, className = "") {
  const item = element("a", label, className);
  item.href = path;
  return item;
}

function formField(title, name, props = {}) {
  const label = element("label", title, "field");
  const control = element("input");
  control.name = name;
  Object.assign(control, props);
  label.append(control);
  return label;
}

function attach(panel, title) {
  const currentFocus = document.activeElement;
  const wasInGame = main.contains(currentFocus);
  const finishedTurn = Boolean(turnResult && (screen === "play" || screen === "cloud"));
  main.dataset.screen = screen;
  main.setAttribute("aria-busy", "false");
  main.replaceChildren(panel);
  title.focus({ preventScroll: true });
  if (!finishedTurn || !wasInGame) window.scrollTo(0, 0);
  else if (title.getBoundingClientRect().top < 8) title.scrollIntoView({ block: "start" });
}

function notification(message, isError = false) {
  saveStatus.textContent = message;
  saveStatus.classList.toggle("warning-text", isError);
}

function commit(next) {
  if (next === save) return;
  if (storageAvailable) {
    try {
      const actual = localStorage.getItem(SAVE_KEY);
      if (actual !== diskVersion) {
        const current = readLocal();
        diskVersion = current.raw;
        save = current.value;
        notification("另一个页面刚保存了新进度。已读回，请重新选择。", true);
        render();
        return;
      }
      const data = JSON.stringify(next);
      localStorage.setItem(SAVE_KEY, data);
      diskVersion = data;
      notification("已保存于此设备");
    } catch (error) {
      storageAvailable = false;
      notification("本机空间不足或存储受限。本页仍可继续，关闭页面前可尝试账户同步。", true);
    }
  }
  save = next;
}

function perform(make, target = screen, onError = (error) => notification(error.message, true)) {
  try {
    const previous = save;
    const next = make();
    commit(next);
    if (next === save && previous !== next) {
      if (target === "play") {
        const old = selectedRun(previous);
        const current = selectedRun(next);
        const goalAdded = next.allocations.length > previous.allocations.length ? next.allocations.at(-1).minor : 0;
        if (current && old?.active !== current.active) {
          const sameRun = old?.group.id === current.group.id;
          if (!sameRun && !previous.runs.some(({ id }) => id === current.group.id)) {
            sceneMotion = storyMotion(null, current.run);
          } else if (sameRun && old.active.id === current.active.id && old.run.nextChoice) {
            sceneMotion = storyMotion(old.run, current.run);
            turnResult = choiceOutcome(old.run, current.run);
            if (turnResult && goalAdded) turnResult.savedToWish = goalAdded;
          } else if (sameRun && !old.group.branches.some(({ id }) => id === current.active.id)) {
            sceneMotion = storyMotion(old.run, current.run, true);
          }
        }
        if (goalAdded) sceneMotion = { effect: "feed", ...sceneMotion, goalAdded };
      } else if (target === "coop" && next.allocations.length > previous.allocations.length) {
        sceneMotion = { effect: "feed", practice: next.allocations.at(-1).runId === null };
      }
    }
    screen = target;
    const effect = sceneMotion?.effect;
    render();
    soundForScene(effect);
    if (next === save && previous !== next) {
      observeLocalTransition(previous, next);
      const old = selectedRun(previous);
      const current = selectedRun(next);
      const cohort = transferPractice.cohort();
      if (target === "play" && current && old?.group.id === current.group.id &&
          old.active.id === current.active.id && old.run.status === "playing" && current.run.status === "settled" &&
          cohort && (cohort === "baseline") === (current.run.packVersion === 1)) {
        transferPractice.recordCompletion(current.run.cardId);
      }
    }
  } catch (error) {
    onError(error);
  }
}

function show(view) {
  if (view !== "cloud") {
    cloud = null;
    compareCloud = null;
  }
  screen = view;
  render();
  soundForScene();
}

const cardById = (cardId) => cards.find((card) => card.id === cardId);
const wishes = [
  { wish: "和家人去看海", goalMinor: 120000, icon: "海" },
  { wish: "留一场喜欢的演出", goalMinor: 60000, icon: "乐" },
  { wish: "全家去野餐", goalMinor: 40000, icon: "野" },
];

function findStoryRun(predicate) {
  for (const group of [...save.runs].reverse()) {
    const current = selectedRun(save, group.id);
    if (predicate(current.run)) return current;
  }
  return null;
}

function openStoryRun(current) {
  if (current.group.id === save.activeId) show("play");
  else perform(() => selectRun(save, current.group.id), "play");
}

function startStoryCard(cardId, wish = wishes[0]) {
  const trial = cardId === "Y03" || cardId === "Y04";
  const market = isShopChallenge(cardId);
  const cohort = transferPractice.cohort();
  const resume = market && findStoryRun((run) => run.cardId === cardId && run.status === "playing" &&
    (!trial || !cohort || (cohort === "baseline") === (run.packVersion === 1)));
  if (resume) {
    transferPractice.recordStart(cardId);
    return openStoryRun(resume);
  }
  const remembered = market && !cohort && findStoryRun((run) => ["Y01", "F01"].includes(run.cardId) && run.input.wish);
  const goal = ["Y01", "F01"].includes(cardId) ? wish : remembered?.run?.input;
  const setup = goal ? { wish: goal.wish, goalMinor: goal.goalMinor } : {};
  const packVersion = trial && cohort === "baseline" ? 1 : undefined;
  const previous = save;
  perform(() => addRun(save, cardId, setup, packVersion), "play");
  if (save !== previous && selectedRun(save)?.run.cardId === cardId) transferPractice.recordStart(cardId);
}

function visitChapter(key) {
  if (key === "three") return show("coop");
  if (key === "four") {
    const lesson = findStoryRun((run) => run.cardId === "L01");
    return lesson ? openStoryRun(lesson) : startStoryCard("L01");
  }
  const finished = ["settled", "shortfall"];
  const current = findStoryRun((run) => ["Y01", "F01", "Y02", "F02", "F04"].includes(run.cardId) &&
    (key === "one" || finished.includes(run.status) && run.timeline.some(({ choiceId }) => choiceId)));
  const ongoing = current ?? findStoryRun((run) => ["Y01", "F01", "Y02", "F02", "F04"].includes(run.cardId));
  return ongoing ? openStoryRun(ongoing) : startStoryCard("Y01");
}


function libraryList(panel) {
  const groups = [
    ["商店挑战", ["Y03", "Y04", "F05"]],
    ["年轻路线", ["Y01", "Y02"]],
    ["带娃路线", ["F01", "F02", "F04"]],
    ["两条路线都能练", ["F03", "L01", "L02", "L03"]],
  ];
  for (const [label, ids] of groups) {
    const routes = element("div", "", "routes");
    for (const id of ids) {
      const card = cardById(id);
      const current = button(card.title, () => startStoryCard(card.id));
      current.append(element("small", cardStories[card.id].hook));
      routes.append(current);
    }
    const title = element("h2", label);
    if (ids.includes("Y03")) { title.id = "shop-challenges"; title.tabIndex = -1; }
    panel.append(title, routes);
  }
}

function selfSetup() {
  const form = element("form", "", "custom-setup");
  const label = element("label", "想练哪条路线？", "field");
  const route = element("select");
  route.name = "route";
  for (const [value, text] of [["Y01", "年轻路线 · 一整月"], ["F01", "带娃路线 · 到下次发薪前"]]) {
    const item = element("option", text);
    item.value = value;
    route.append(item);
  }
  label.append(route);
  const opening = formField("起步可用现金（元）", "opening", { value: "0", inputMode: "decimal", required: true });
  const income = formField("本月到手工资（元）", "salary", { value: "6000", inputMode: "decimal", required: true });
  const payday = formField("发薪日（1–31）", "day", { type: "number", value: "1", min: "1", max: "31", required: true });
  const sameDayLabel = element("label", "若发薪和支出在同一天，按哪种顺序演练？", "field");
  const sameDayOrder = element("select");
  sameDayOrder.name = "sameDayOrder";
  for (const [value, text] of [["credit-first", "先工资到账，再扣款"], ["debit-first", "先扣款，工资稍后到账"]]) {
    const item = element("option", text);
    item.value = value;
    sameDayOrder.append(item);
  }
  sameDayLabel.append(sameDayOrder);
  const unknown = element("label", "", "inline-field");
  const toggle = element("input");
  toggle.type = "checkbox";
  toggle.addEventListener("change", () => { income.querySelector("input").disabled = toggle.checked; });
  unknown.append(toggle, document.createTextNode("工资金额还不知道"));
  const wish = formField("愿望（可选）", "wish", { placeholder: "例如和家人去看海" });
  const target = formField("想攒的金额（元，可选）", "goal", { inputMode: "decimal" });
  const error = element("p", "", "warning");
  error.setAttribute("role", "alert");
  const submit = element("button", "用我的数字开一局", "primary");
  submit.type = "submit";
  route.addEventListener("change", () => {
    const f01 = route.value === "F01";
    for (const item of [unknown, income, payday, sameDayLabel]) item.hidden = f01;
    opening.querySelector("input").value = f01 ? "4200" : "0";
  });
  form.append(label, opening, income, unknown, payday, sameDayLabel, wish, target, submit, error);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = new FormData(form);
    try {
      const setup = { openingMinor: parseAmount(values.get("opening")), wish: values.get("wish"),
        goalMinor: values.get("goal") ? parseAmount(values.get("goal")) : null };
      if (route.value === "Y01") {
        setup.payday = Number(values.get("day"));
        setup.sameDayOrder = values.get("sameDayOrder");
        setup.incomeMinor = toggle.checked ? null : parseAmount(values.get("salary"));
      }
      perform(() => addRun(save, route.value, setup), "play");
    } catch (problem) {
      error.textContent = problem.message;
    }
  });
  return reveal("用我的数字开局", form);
}

async function jsonApi(path, init) {
  const resp = await fetch(path, { credentials: "same-origin", ...init });
  if (resp.status === 401) throw new Error("请先在真实工作台登录，再自己选择是否关联演练存档。");
  if (resp.status === 409) throw new Error("账户里的存档刚有更新。请再同步一次，两个选择会保留。");
  if (!resp.ok) throw new Error("账户存档现在读不到，本机演练可以继续。");
  return resp.json();
}

function pilotDevice() {
  try {
    const record = JSON.parse(localStorage.getItem(pilotDeviceKey));
    if (record && typeof record.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(record.token) &&
        typeof record.enabled === "boolean" && typeof record.linked === "boolean") return record;
  } catch {
    return null;
  }
  return null;
}

function pilotRequest(path, { body, method = "POST", authenticated = false } = {}) {
  return fetch("/v1/pilot/" + path, { method, cache: "no-store", credentials: authenticated ? "same-origin" : "omit",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
}

function showPilotControls() {
  const device = pilotDevice();
  pilotPanel.hidden = !pilotAvailable && !(device && !navigator.onLine);
  pilotToggle.disabled = pilotBusy || (!device?.enabled && !navigator.onLine);
  pilotToggle.textContent = device?.enabled ? "关闭并清除本机观察记录" : device ? "重试清除观察记录" : "开启匿名观察";
  pilotLink.hidden = !device?.enabled || device.linked || !pilotAccountConsent || !navigator.onLine;
  if (device && !device.enabled) pilotStatus.textContent = navigator.onLine
    ? "本机已停止观察。可以重试清除先前的记录。" : "本机已停止观察。联网后会清除先前的记录。";
}

async function clearPilotDevice(device) {
  if (!navigator.onLine) return false;
  const result = await pilotRequest("anonymous/consent", { method: "DELETE", body: { token: device.token } });
  if (!result.ok && result.status !== 401) return false;
  if (pilotDevice()?.token === device.token) localStorage.removeItem(pilotDeviceKey);
  pilotStatus.textContent = "匿名观察记录已清除。";
  return true;
}

async function refreshPilot() {
  if (navigator.onLine) {
    try {
      const result = await pilotRequest("consent", { method: "GET", authenticated: true });
      pilotAvailable = result.ok || result.status === 401;
      pilotAccountConsent = result.ok && (await result.json()).metricsConsent === true;
      const device = pilotDevice();
      if (pilotAvailable && device && !device.enabled) await clearPilotDevice(device);
    } catch {
      pilotStatus.textContent = "暂时无法连接观察服务。本机仍可试玩。";
    }
  }
  showPilotControls();
}

function observeLocalTransition(previous, next) {
  if (!pilotAvailable || !navigator.onLine) return;
  const device = pilotDevice();
  if (!device?.enabled) return;
  const context = selectedRun(next);
  if (!context) return;
  const { group, active, run } = context;
  const oldGroup = previous.runs.find(({ id }) => id === group.id);
  if (oldGroup === group) return;
  const oldBranch = oldGroup?.branches.find(({ id }) => id === active.id);
  if (oldBranch === active) return;
  const names = [];
  if (!oldGroup) names.push("sim_started");
  const ended = (value) => ["settled", "shortfall"].includes(value.status);
  if (ended(run) && (!oldBranch || !ended(restoreRun(oldBranch.run)))) names.push(active.parentId ? "sim_replayed" : "sim_settled");
  const route = run.cardId.startsWith("Y") ? "young" : run.cardId.startsWith("F") ? "family" : "mixed";
  for (const name of names) {
    const body = { token: device.token, name, eventId: name + ":" + active.id, objectId: group.id,
      route, rulesVersion: String(run.packVersion) };
    pilotEvents = pilotEvents.then(async () => {
      const current = pilotDevice();
      if (!navigator.onLine || !current?.enabled || current.token !== device.token) return;
      const response = await pilotRequest("anonymous/events", { body });
      if (!response.ok) pilotStatus.textContent = "有一项观察未送达，试玩进度已照常保留。";
    }).catch(() => {
      pilotStatus.textContent = "有一项观察未送达，试玩进度已照常保留。";
    });
  }
}

async function accountSync(control) {
  const previous = save;
  control.disabled = true;
  control.textContent = "正在读取账户存档";
  try {
    await jsonApi("/v1/auth/session");
    const remote = await jsonApi("/v1/simulation-saves/main");
    syncVersion = remote.version;
    const data = remote.save ? mergeSaves(validateSave(remote.save), previous) : previous;
    if (save !== previous) throw new Error("同步时本机进度有更新，请再点一次同步。");
    if (remote.save) {
      commit(data);
      screen = "story";
      render();
      notification("已先读到该账户上次带回的演练。继续同步可将此设备的分支也保存到账户。");
      return;
    }
    await upload(data);
    render();
    notification("已关联演练存档，换设备登录后也可读回。");
  } catch (error) {
    notification(error.message, true);
  } finally {
    control.disabled = false;
    control.textContent = "从账户读回或关联本机演练";
  }
}

async function upload(current) {
  const result = await jsonApi("/v1/simulation-saves/main", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: syncVersion, save: validateSave(current) }),
  });
  syncVersion = result.version;
}

function stampCards() {
  const list = element("ol", "", "stamps");
  for (const { key: label, promise: caption } of chapters) {
    const done = save.stamps.includes(label);
    const item = element("li", (done ? "✓ " + STAMPS[label] : caption), done ? "earned" : "");
    list.append(item);
  }
  if (save.stamps.includes("family")) list.append(element("li", "✓ " + STAMPS.family, "earned"));
  return list;
}

function launchStory() {
  const wrap = element("div", "", "story-launch");
  const fieldset = element("fieldset", "", "story-wishes");
  fieldset.append(element("legend", "想换个愿望？"));
  const picks = element("div", "", "wish-options");
  const remembered = findStoryRun((run) => ["Y01", "F01"].includes(run.cardId));
  let chosen = wishes.find((wish) => wish.wish === remembered?.run.input.wish) ?? wishes[0];
  const first = element("p", "", "launch-wish");
  first.setAttribute("aria-live", "polite");
  function showWish() {
    first.textContent = "新局愿望 · " + chosen.wish + "，目标 " + amount(chosen.goalMinor);
  }
  showWish();
  for (const wish of wishes) {
    const field = element("label", "", "wish-chip");
    const input = element("input");
    input.type = "radio";
    input.name = "story-wish";
    input.value = wish.wish;
    input.checked = chosen === wish;
    input.addEventListener("change", () => {
      if (input.checked) { chosen = wish; showWish(); }
    });
    const symbol = element("span", wish.icon, "wish-symbol");
    symbol.setAttribute("aria-hidden", "true");
    const copy = element("span", "", "wish-copy");
    copy.append(element("strong", wish.wish), element("small", amount(wish.goalMinor)));
    field.append(input, symbol, copy);
    picks.append(field);
  }
  fieldset.append(picks);
  const mainStart = element("div", "", "actions story-starts story-main-start");
  const previous = selectedRun(save);
  if (previous) mainStart.append(button("继续上一次演练", () => show("play"), "primary story-resume"));
  mainStart.append(button("拿 6,000 元试玩", () => startStoryCard("Y01", chosen), previous ? "" : "primary"),
    button("带娃过日子", () => startStoryCard("F01", chosen)));
  wrap.append(first, mainStart, button("试试商店里的优惠", openShopChallenges, "shop-entry"),
    fieldset, link("管我家的钱", "/finance", "quiet-link"));
  return wrap;
}

function chapterJourney() {
  const section = element("section", "", "chapter-journey");
  const progress = chapters.filter(({ key }) => save.stamps.includes(key)).length;
  const recommended = chapters.find(({ key }) => !save.stamps.includes(key))?.key;
  section.append(element("h2", "我的故事册"), element("p", `已收集 ${progress} / ${chapters.length} 枚故事印章`));
  const grid = element("ol", "", "chapter-grid");
  for (const [index, chapter] of chapters.entries()) {
    const complete = save.stamps.includes(chapter.key);
    const card = element("li", "", "chapter-card");
    if (complete) card.dataset.complete = "1";
    if (chapter.key === recommended) card.dataset.recommended = "1";
    card.append(element("span", complete ? "已盖章" : `第 ${index + 1} 章`, "chapter-mark"),
      element("h3", chapter.title, "chapter-title"), element("p", complete ? STAMPS[chapter.key] : chapter.promise),
      button(chapter.action, () => visitChapter(chapter.key), "chapter-link"));
    grid.append(card);
  }
  section.append(grid);
  return section;
}

function earnEvidence(kind, branchId) {
  const previous = save;
  const next = openEvidence(previous, kind, branchId);
  if (previous === next) return;
  commit(next);
  if (save !== next) return;
  const unlocked = next.stamps.filter((key) => !previous.stamps.includes(key));
  const message = "获得故事印章 · " + unlocked.map((key) => STAMPS[key]).join("、");
  const notice = main.querySelector(".stamp-notice");
  if (notice) { notice.hidden = false; notice.textContent = message; }
  if (unlocked.includes("four")) {
    main.querySelector(".ending-options .primary")?.replaceWith(button("回故事册", openStoryArchive, "primary"));
  }
  notification(message);
  if (soundEnabled && !isCareStory()) void playSound("stamp");
}

function openStoryArchive() {
  show("story");
  const archive = main.querySelector("#game-archive");
  archive.open = true;
  archive.querySelector("summary")?.focus();
}

function openShopChallenges() {
  show("story");
  const title = main.querySelector("#market-title");
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
  title.scrollIntoView({ block: "start" });
}

function renderTransfer() {
  const panel = transferPractice.render({ onBack: openShopChallenges });
  const title = panel.querySelector("h1");
  title.tabIndex = -1;
  attach(panel, title);
}

function renderQuickMarket() {
  const { panel, title } = createQuickMarketView({ onCue: (cue) => { if (soundEnabled) void playSound(cue); } });
  attach(panel, title);
}

function renderStoryHome() {
  const panel = element("section", "", "panel pastoral-home");
  const top = element("div", "", "pastoral-hero");
  const art = element("img");
  art.src = "/art/pastoral-hero.webp";
  art.alt = "";
  art.width = 1470;
  art.height = 980;
  art.fetchPriority = "high";
  const copy = element("div", "", "pastoral-hero-copy");
  const detail = heading("帮小鸡攒一笔愿望钱");
  const actions = element("div", "", "pastoral-hero-actions");
  actions.append(link("回赶集", "/", "quiet-link"));
  actions.append(button("去田埂小集", openShopChallenges, "primary"), button("选个愿望开始", () => {
    const first = panel.querySelector(".story-main-start button");
    first.focus({ preventScroll: true });
    first.scrollIntoView({ block: "center" });
  }));
  copy.append(detail, element("p", "带着游戏钱过一段日子。每次遇到心动的东西，都可以打开账单，选一次，再回头试试另一条路。"), actions);
  top.append(art, copy);
  panel.append(top, marketEntrance(startStoryCard, () => show("transfer"), [
    ["Y03", "¥0 试用", "今晚剪一条视频", "查下一次扣款和取消位置"],
    ["Y04", "¥99 / 期", "刚试听完的耳机", "比较今天付多少和总共付多少"],
    ["F05", "满 ¥129 包邮", "妈妈群里的拼单", "看运费、门槛和家里真正需要的量"],
  ]), launchStory());
  if (storageWarning) panel.append(element("p", storageWarning, "warning"));
  const secondary = element("div", "", "game-archive-contents");
  secondary.append(chapterJourney(), selfSetup());
  const linked = element("div", "", "actions");
  linked.append(button("选择已授权的账户开局", (event) => openAccountSetup(event.currentTarget)));
  if (cloudId) linked.append(button("续上一次已授权演练", () => reloadCloud(cloudId)));
  secondary.append(linked);
  const library = element("section", "", "story-library");
  library.append(element("h2", "故事地图"));
  libraryList(library);
  secondary.append(library);
  const tools = element("section", "", "toolbox");
  tools.append(element("h2", "我的存档"));
  const actions2 = element("div", "", "actions");
  actions2.append(button("看看模拟鸡舍", () => show("coop")),
    button(save.preferences.roles ? "关掉角色对白" : "打开角色对白", () => perform(() => setRoles(save, !save.preferences.roles))));
  tools.append(actions2);
  if (save.runs.length) {
    const runs = element("div", "", "actions");
    for (const group of save.runs.slice().reverse()) {
      const active = group.branches.find((branch) => branch.id === group.active);
      const card = cardById(active.run.cardId);
      runs.append(button(card.title + " · " + group.branches.length + " 局", () => perform(() => selectRun(save, group.id), "play")));
    }
    tools.append(reveal("打开旧局", runs));
  }
  const sync = element("div", "", "toolbox");
  sync.append(element("p", "登录后可自行关联演练记录。同一选择的不同结果可以合并成分支。", "muted"));
  sync.append(button("从账户读回或关联本机演练", (event) => accountSync(event.currentTarget)));
  if (syncVersion) {
    sync.append(button("把本机进度保存到账户", async (event) => {
      const control = event.currentTarget;
      control.disabled = true;
      try {
        await upload(save);
        notification("已保存到账户");
      } catch (error) {
        notification(error.message, true);
      } finally {
        control.disabled = false;
      }
    }));
  }
  tools.append(reveal("跨设备保存", sync));
  secondary.append(tools);
  const archive = reveal("故事、其他玩法和设置", secondary);
  archive.id = "game-archive";
  archive.classList.add("play-drawer");
  panel.append(archive);
  attach(panel, detail);
}

function timeline(run, title, onOpen) {
  const list = element("ol", "", "history");
  for (const event of run.timeline) {
    const item = element("li");
    const description = element("span", event.choiceLabel ?? event.label);
    description.append(element("small", event.day), element("small", event.note ?? ""));
    let caption = displayAmount(event.deltaMinor, true);
    if (event.outcome === "shortfall") caption = "到期未付，未扣款";
    if (event.outcome === "skipped") caption = "可用资金不足 " + amount(event.optionalShortfallMinor) + "，未扣款";
    if (event.outcome === "unverified") caption = "现金信息待补，未扣款";
    const value = element("span", caption);
    value.append(element("small", "可用余额 " + displayAmount(event.balanceMinor)));
    item.append(description, value);
    list.append(item);
  }
  if (!run.timeline.length) list.append(element("li", "这一天还没有可回放的事件。"));
  return reveal(title, list, onOpen);
}

function displayAmount(minor, signed = false) {
  if (minor === null) return "待补资料";
  return (signed && minor > 0 ? "+" : "") + amount(minor);
}

function branchSavings(branchId) {
  return save.allocations.filter((entry) => entry.branchId === branchId).reduce((sum, entry) => sum + entry.minor, 0);
}

function wishStatus(run, branchId) {
  const { wish, goalMinor } = run.input;
  if (!goalMinor) return wish ? element("span", "愿望 · " + wish, "play-wish") : null;
  const saved = branchSavings(branchId);
  const need = Math.max(0, goalMinor - saved);
  const block = element("section", "", "wish-status");
  block.setAttribute("aria-label", "这局的愿望进度");
  block.append(element("strong", wish || "这局的愿望"), element("span", amount(saved) + " / " + amount(goalMinor), "wish-count"));
  const bar = element("progress");
  bar.setAttribute("aria-label", "已留给愿望的游戏金额");
  bar.max = goalMinor;
  bar.value = Math.min(saved, goalMinor);
  const note = !need ? "愿望达成！" : run.status === "playing" ? "结算时可以把剩下的钱留给小鸡。" : "还差 " + amount(need);
  const status = element("small", note);
  block.append(bar, status);
  if (sceneMotion?.goalAdded) {
    block.dataset.goalFed = "";
    status.textContent = "小鸡刚吃下 " + amount(sceneMotion.goalAdded) + " · " + note;
    status.setAttribute("role", "status");
  }
  return block;
}

function openingReceipt(run) {
  if (run.cardId !== "Y01" || run.nextChoice?.id !== "meals") return null;
  const payday = run.timeline.find(({ id }) => id === "payday");
  const rent = run.timeline.find(({ id }) => id === "rent");
  if (!payday || !rent || run.balanceMinor === null) return null;
  const line = element("p", "", "opening-receipt");
  if (run.openingMinor) line.append(element("span", "已有 " + amount(run.openingMinor)));
  line.append(element("span", "工资 " + displayAmount(payday.deltaMinor, true)),
    element("span", "房租 " + displayAmount(rent.deltaMinor, true)),
    element("strong", "手上剩 " + amount(run.balanceMinor), "balance"));
  return line;
}

function comparisonCard(title, run) {
  const card = element("div", "", "comparison-balance");
  const status = run.shortfall ? "到期缺口 " + amount(run.shortfall.missingMinor) :
    run.missing ? "等待资料" : run.balanceMinor === 0 ? "月光" : "已结算";
  card.append(element("span", title), element("strong", displayAmount(run.balanceMinor)), element("small", status));
  return card;
}

function compareBlock(group, active, run) {
  const options = group.branches.filter((branch) => branch.id !== active.id && restoreRun(branch.run).status !== "playing");
  if (!options.length) return null;
  const wrap = element("section", "", "comparison");
  const label = element("label", "选择对照的原局", "field");
  const select = element("select");
  for (const branch of options) {
    const number = group.branches.indexOf(branch) + 1;
    const option = element("option", "第 " + number + " 局");
    option.value = branch.id;
    select.append(option);
  }
  if (options.some(({ id }) => id === active.parentId)) select.value = active.parentId;
  label.append(select);
  const content = element("div");
  function fill() {
    const branchId = select.value;
    const original = options.find(({ id }) => id === branchId);
    const base = restoreRun(original.run);
    const result = compareRuns(base, run);
    const pair = element("div", "", "comparison-pair");
    pair.append(comparisonCard(`原局 · 第 ${group.branches.indexOf(original) + 1} 局`, base),
      comparisonCard(`本局 · 第 ${group.branches.indexOf(active) + 1} 局`, run));
    const changes = element("ul", "", "history");
    for (const [index, change] of result.changes.entries()) {
      const row = element("li", "", index === 0 ? "first-change" : "");
      const name = element("span", change.label);
      if (change.previousChoice || change.nextChoice) name.append(element("small", (change.previousChoice ?? "未到这一步") + " → " + (change.nextChoice ?? "未到这一步")));
      if (change.previousDay !== change.nextDay) name.append(element("small", (change.previousDay ?? "未到这一天") + " → " + (change.nextDay ?? "未到这一天")));
      const value = element("span", displayAmount(change.differenceMinor, true));
      if (change.before === "shortfall" && change.after === "posted") value.append(element("small", "这次按时付清"));
      if (Object.hasOwn(run.selections, change.id)) {
        value.append(button("回到这一步", () => perform(() => branchRun(save, change.id), "play"), "quiet-branch"));
      }
      row.append(name, value);
      const source = shopScene(run, change.id) ?? shopScene(base, change.id);
      if (source) row.append(evidenceLink(source));
      changes.append(row);
    }
    if (!result.changes.length) changes.append(element("li", "两局走了同一条路，结局一样。"));
    const detail = element("div");
    if (run.cardId === "L01" && result.sameConditions && run.selections.egg !== base.selections.egg) {
      const hatched = run.selections.egg === "hatch" ? run : base;
      const kept = hatched === run ? base : run;
      const nextRound = new Intl.NumberFormat("zh-CN", { style: "percent", signDisplay: "always", maximumFractionDigits: 2 })
        .format(hatched.metrics.secondChangeMinor / hatched.metrics.investedMinor);
      detail.append(element("p", "上一轮放回去的 " + amount(hatched.metrics.investedMinor - kept.metrics.investedMinor) +
        " × 第二轮 " + nextRound + " ＝ " + displayAmount(hatched.metrics.secondChangeMinor - kept.metrics.secondChangeMinor, true) + "。", "egg-math"));
    }
    detail.append(changes);
    const evidence = reveal("打开两局差异和来源", detail, () => earnEvidence("comparison", branchId));
    const total = (result.sameConditions ? "可用余额变化 " : "另一个情景 · 可用余额变化 ") + displayAmount(result.differenceMinor, true);
    const first = result.changes[0];
    const lede = element("p", total, "comparison-lede");
    if (first) lede.append(element("small", "第一次走向不同 · " + first.label));
    content.replaceChildren(pair, lede, evidence, timeline(base, "回看对比局的时间线"));
  }
  select.addEventListener("change", fill);
  fill();
  wrap.append(element("h2", "这个月，两种走法"), label, content);
  return wrap;
}

function choiceOutcome(before, after) {
  const index = after.timeline.findIndex(({ id }) => id === before.nextChoice?.id);
  return index === -1 ? null : { choice: after.timeline[index], followups: after.timeline.slice(index + 1) };
}

function turnFeedback() {
  if (!turnResult || turnResult.savedToWish) return null;
  const { choice, followups } = turnResult;
  const note = element("div", "", "turn-feedback");
  note.setAttribute("role", "status");
  let change = choice.deltaMinor ? displayAmount(choice.deltaMinor, true) : "当前未扣款";
  if (choice.outcome === "skipped") change = "可用资金差 " + amount(choice.optionalShortfallMinor) + "，已放回";
  if (choice.outcome === "unverified") change = "可用资金待核，已放回";
  if (choice.outcome === "shortfall") change = "已记到期待付，尚未扣款";
  note.append(element("span", "刚才的选择", "feedback-label"), element("strong", choice.choiceLabel), element("span", change));
  if (followups.length) {
    const list = element("ul");
    for (const event of followups) list.append(element("li", `${event.day} · ${event.label} · ` +
      (event.outcome === "shortfall" ? "到期未付" : event.outcome === "skipped" ? "资金不足，未扣款" :
        !event.deltaMinor ? "余额不变" : displayAmount(event.deltaMinor, true))));
    if (followups.length > 3) note.append(reveal("打开随后发生的 " + followups.length + " 项", list));
    else note.append(list);
  }
  return note;
}

function turnMath() {
  if (!turnResult || turnResult.savedToWish) return null;
  const { choice, followups } = turnResult;
  if (choice.beforeMinor === null) return null;
  const later = followups.reduce((total, entry) => total + entry.deltaMinor, 0);
  if (choice.deltaMinor === 0 && later === 0) return null;
  const rec = element("p", "", "turn-math");
  rec.append(element("span", "上一步 " + amount(choice.beforeMinor)),
    element("span", "本次 " + displayAmount(choice.deltaMinor, true)));
  if (later !== 0) rec.append(element("span", "随后收支 " + displayAmount(later, true)));
  return rec;
}

function rewindPoint(run) {
  const preferred = { Y01: "coat", Y02: "machine", F01: "class", F02: "dinner", F04: "bulk", L01: "egg", L02: "liquidity", L03: "fees" }[run.cardId];
  const choices = run.timeline.filter(({ choiceId }) => choiceId);
  return choices.find(({ id }) => id === preferred) ?? choices.at(-1);
}

function rewindCaption(run) {
  return { Y01: "回到买外套之前", F01: "回到报课之前", F02: "重新安排三个傍晚", L01: "回到第一枚蛋" }[run.cardId] ?? "重选这次关键决定";
}

function chapterNotice(panel) {
  const notice = element("div", "", "stamp-notice");
  notice.hidden = true;
  panel.append(notice);
}

function stageMap(run, panel) {
  const view = element("div", "", "story-map story-map-view");
  const guide = element("div", "", "story-map-guide");
  const stop = storyStop(run);
  const kind = run.cardId === "F03" ? "care" : run.cardId === "L01" ? "egg" : "map";
  const state = kind === "egg" && run.selections.egg === "hatch" ? "hatched" : undefined;
  const focusDecision = () => panel.querySelector("[data-choice-focus], [data-story-options] button")?.focus();
  view.append(gameScene(kind, { stop, ...sceneMotion, state,
    tempting: save.preferences.roles && Boolean(run.nextChoice?.temptation) && !run.nextChoice?.urgent }));
  const controls = element("ol", "", "story-landmarks");
  controls.setAttribute("aria-label", "发薪地图节点");
  const readout = element("p", "", "story-map-note muted");
  readout.setAttribute("aria-live", "polite");
  const initial = run.timeline[0];
  const obligations = run.timeline.filter(({ required }) => required);
  const next = run.nextChoice;
  if (next && kind === "map") view.append(button("去做选择 ↓", focusDecision, "map-next"));
  const labels = [
    ["start", "开局", () => initial ? initial.day + " · " + initial.label : "这是本局的起点。"],
    ["bills", "本期账单", () => obligations.length ? obligations.map(({ day, label, outcome, deltaMinor }) =>
      day + " · " + label + " " + (outcome === "shortfall" ? "尚缺 " + amount(run.shortfall.missingMinor) : amount(Math.abs(deltaMinor)))).join("；") :
      "这段演练还没有经过固定付款。"],
    ["choice", "做决定", () => next ? next.day + " · " + next.label : "本局已经结束，可以打开回放或重生。"],
    ["end", "结算", () => next ? "选完本局的事项，再看结算。" : run.day + " · " +
      (run.shortfall ? "到期缺口 " + amount(run.shortfall.missingMinor) : run.missing ? run.missing.reason : "可用余额 " + displayAmount(run.balanceMinor))],
  ];
  for (const [name, label, inspect] of labels) {
    const item = element("li");
    const action = button(label, () => {
      readout.textContent = inspect();
      if (name === "choice" && next) focusDecision();
    });
    if (name === stop) action.setAttribute("aria-current", "step");
    item.append(action);
    controls.append(item);
    if (name === stop) readout.textContent = inspect();
  }
  guide.append(controls, readout);
  const map = element("ol", "", "mini-map");
  for (const event of run.timeline) {
    const item = element("li", event.day + " · " + event.label);
    if (event.outcome === "shortfall") item.className = "warning-text";
    map.append(item);
  }
  if (next) {
    const item = element("li", next.day + " · 当前决定", "map-current");
    item.setAttribute("aria-current", "step");
    map.append(item);
  }
  guide.append(reveal("打开发薪地图", map));
  return { view, guide };
}

function roleNote(kind, pose, ...content) {
  const note = element("div", "", "role-card character-note");
  const text = element("div");
  text.append(...content);
  note.append(character(kind, pose), text);
  return note;
}

function selectStoryChoice(run, id, control, onChoice) {
  if (onChoice) onChoice(id, control);
  else if (control.isConnected && !control.disabled) {
    control.disabled = true;
    perform(() => chooseInSave(save, run.nextChoice.id, id), "play");
    if (control.isConnected) control.disabled = false;
  }
}

function challengeCalendar(days, { label, preset, summary }) {
  const form = element("form", "", "challenge-form");
  const calendar = element("div", "", "challenge-days");
  calendar.setAttribute("role", "group");
  calendar.setAttribute("aria-label", label);
  const toggles = days.map(({ label: title, value, checked }) => {
    const tile = element("label", "", "challenge-tile");
    const toggle = element("input");
    toggle.type = "checkbox";
    toggle.name = "chosen-day";
    toggle.value = String(value);
    toggle.checked = checked;
    tile.append(toggle, element("span", title));
    calendar.append(tile);
    return toggle;
  });
  const output = element("p", "", "challenge-summary");
  output.setAttribute("aria-live", "polite");
  const refresh = () => { output.textContent = summary(toggles.filter((toggle) => toggle.checked).length); };
  calendar.addEventListener("change", refresh);
  if (preset) {
    const actions = element("div", "", "actions challenge-presets");
    for (const [text, count] of preset) actions.append(button(text, () => {
      toggles.forEach((toggle, index) => { toggle.checked = index < count; });
      refresh();
    }));
    form.append(actions);
  }
  form.append(calendar, output);
  refresh();
  return { form, toggles };
}

function courseCalendar(current, onChoice) {
  const days = current.agenda.map(({ label, available }, i) => ({ label, checked: available, value: i + 1 }));
  const packagePrice = current.options.find(({ id }) => id === "pack").costMinor;
  const { form, toggles } = challengeCalendar(days, {
    label: "实际能去的课程", summary: (count) => `能到场 ${count} / ${days.length} 节 · ` +
      (count ? `整包每次实际到场约 ${amount(Math.round(packagePrice / count))}` : "整包成本无法按到场次数比较"),
  });
  const submit = element("button", "按这些日期另开情景", "primary");
  submit.type = "submit";
  form.append(submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const lessonDays = toggles.filter(({ checked }) => checked).map(({ value }) => Number(value));
    const conditions = { variant: "custom-attendance", lessonDays };
    if (onChoice) cloudMutation("branches", { mode: "new_scenario", conditions }, submit);
    else perform(() => branchRun(save, "condition", conditions), "play");
  });
  return reveal("遮住接龙名单，展开自己的课程日历", form);
}

function lunchCalendar(run, current, onChoice) {
  const { days, priceMinor } = current.lunchPlan;
  const { form, toggles } = challengeCalendar(days.map((day) => ({ label: `第 ${day} 日`, value: day, checked: true })), {
    label: "本月加点日历", preset: [["沿用全部日子", days.length], ["先选前 6 天", 6], ["清空日期", 0]],
    summary: (count) => `勾选 ${count} 天 · 每次 ${amount(priceMinor)} · 预计共 ${amount(count * priceMinor)}`,
  });
  const submit = element("button", "按这张午餐日历继续", "primary");
  submit.type = "submit";
  form.append(submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = "lunch-" + toggles.map(({ checked }) => checked ? "1" : "0").join("");
    selectStoryChoice(run, code, submit, onChoice);
  });
  return reveal("按日子安排这 15 顿", form);
}

function pocketChallenge(run, current, onChoice) {
  const form = element("form", "", "challenge-form pocket-challenge");
  form.dataset.storyOptions = "";
  const pair = element("div", "", "pocket-pair");
  const loose = element("strong");
  const locked = element("strong");
  for (const [title, total] of [["随时能取", loose], ["第 90 日可取", locked]]) {
    const card = element("div", "", "pocket-card");
    card.append(element("span", title), total);
    pair.append(card);
  }
  const label = element("label", "放进锁定口袋的金额", "pocket-slider");
  const slider = element("input");
  slider.type = "range";
  slider.name = "locked-pockets";
  slider.dataset.choiceFocus = "";
  slider.min = "0";
  slider.max = String(current.options.length - 1);
  slider.step = "1";
  slider.value = String(Math.floor(current.options.length / 2));
  label.append(slider);
  const controls = element("div", "", "actions pocket-controls");
  const less = button("少锁 ¥100", () => { slider.stepDown(); refresh(); });
  const more = button("多锁 ¥100", () => { slider.stepUp(); refresh(); });
  function refresh() {
    const picked = current.options[Number(slider.value)];
    const lockedMinor = Number(picked.id) * 100;
    loose.textContent = amount(run.balanceMinor - lockedMinor);
    locked.textContent = amount(lockedMinor);
    slider.setAttribute("aria-valuetext", picked.label);
    less.disabled = slider.value === slider.min;
    more.disabled = slider.value === slider.max;
  }
  slider.addEventListener("input", refresh);
  const submit = element("button", "带着这两只口袋去买票", "primary");
  submit.type = "submit";
  controls.append(less, more);
  form.append(pair, label, controls, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    selectStoryChoice(run, current.options[Number(slider.value)].id, submit, onChoice);
  });
  refresh();
  return form;
}

function choiceWishHint(run, current, id, onChoice) {
  const target = run.input.goalMinor;
  if (!target || run.balanceMinor === null) return "";
  const immediateReserve = run.cardId === "Y01" && current.id === "coat" && id === "reserve" && !onChoice;
  if (trapFor(run.cardId, current.id) && !immediateReserve) return "";
  const next = choose(run, current.id, id);
  if (next.shortfall) return "之后的账单还差 " + amount(next.shortfall.missingMinor);
  if (next.balanceMinor === null || next.status === "incomplete") return "";
  if (immediateReserve && next.balanceMinor > 0) {
    return "马上留 " + amount(Math.min(target, next.balanceMinor)) + " 给小鸡";
  }
  const difference = next.balanceMinor - target;
  const when = next.nextChoice ? "到下一站" : "结算时";
  return when + (difference >= 0 ? "剩 " + amount(next.balanceMinor) + "，够愿望" : "离愿望差 " + amount(-difference));
}

function isShopChallenge(cardId) {
  return cardId === "Y03" || cardId === "Y04" || cardId === "F05";
}

function showChoices(panel, tools, current, run, onChoice) {
  const decision = element("section", "", "story-decision");
  if (current.urgent) decision.append(link("现在就去照护，演练替我留在这里", "/finance#care", "care-link"));
  if (run.cardId === "L02" && current.id === "liquidity") {
    if (current.help) decision.append(element("p", current.help, "muted"));
    decision.append(pocketChallenge(run, current, onChoice));
    panel.append(decision);
    return;
  }
  const actions = element("div", "", "actions choice-grid");
  actions.dataset.storyOptions = "";
  const choiceOrder = run.cardId === "Y01" ? {
    shopping: ["one", "none", "bundle"], coat: ["buy", "reserve", "skip", "cool"],
  }[current.id] : null;
  const options = choiceOrder ? choiceOrder.map((id) => current.options.find((option) => option.id === id)) : current.options;
  for (const { id, label, costMinor } of options) {
    const action = button(label, (event) => selectStoryChoice(run, id, event.currentTarget, onChoice), "choice-card");
    if (current.id === "coat" && id === "cool") action.classList.add("option-secondary");
    const notes = [];
    if (costMinor > 0 && !/元/.test(label)) notes.push("花 " + amount(costMinor));
    const hint = choiceWishHint(run, current, id, onChoice);
    if (hint) notes.push(hint);
    if (notes.length) action.append(element("small", notes.join(" · "), "choice-stakes"));
    actions.append(action);
  }
  const market = shopScene(run, current.id);
  if (market) {
    const active = selectedRun(save)?.active;
    const prior = shopReceipt(run);
    const previousReceipt = prior && marketReceipt(prior, shopScene(run, prior.choiceId), {
      branchId: active?.id,
      onRewind: onChoice ? undefined : () => perform(() => branchRun(save, prior.choiceId), "play"),
    });
    decision.append(marketDecision({ run, scene: market, branchId: active?.id, roles: save.preferences.roles, actions, previousReceipt }));
    panel.append(decision);
    return;
  }
  if (current.help && isShopChallenge(run.cardId)) {
    const terms = reveal(run.cardId === "Y03" ? "查看扣款和取消条款" : "查看分期总价和扣款日",
      element("p", current.help, "muted choice-help"));
    terms.classList.add("shop-terms");
    decision.append(terms);
  } else if (current.help) {
    tools.append(element("p", current.help, "muted choice-help"));
  }
  decision.append(actions);
  if (current.agenda) tools.append(courseCalendar(current, onChoice));
  if (current.lunchPlan) tools.append(lunchCalendar(run, current, onChoice));
  if (save.preferences.roles && current.battle) {
    const pose = sceneMotion?.effect === "rewind" ? "recount" : "red-pen";
    const caseNote = roleNote("father", pose, element("small", "演练角色 · 预置对白"),
      element("p", current.battle.prompt), element("p", current.battle.evidence));
    tools.append(reveal(current.battle.optionalForParent ? "帮我挡一挡催促" : "和节俭老丈人说说理由", caseNote));
  }
  panel.append(decision);
}

function settleDetails(run) {
  const note = element("div", "", "summary-note");
  const { metrics, cardId } = run;
  if (cardId === "Y01" && run.input.openingMinor === 0 && run.input.incomeMinor === 600000 &&
      run.timeline.some((event) => event.id === "concert" && event.outcome === "posted")) {
    note.append(element("p", "这场演出还在。它和其他已付支出都能从时间线里找到。"));
  }
  if (cardId === "Y02") {
    const missing = run.timeline.find((event) => event.optionalShortfallMinor);
    if (missing) note.append(element("p", missing.day + "买咖啡机预计现金缺口 " + amount(missing.optionalShortfallMinor) + "。演练里这笔可选支出放回了。"));
    if (save.preferences.roles && run.timeline.some(({ id, choiceId, outcome }) =>
      id === "machine-after-pay" && choiceId === "buy" && outcome === "posted")) {
      note.append(roleNote("father", "concede", element("p", "节俭老丈人：这题你赢，日期安排清楚了。")));
    }
  }
  if (cardId === "F02" && metrics.spentMinor) {
    note.append(element("p", "三天花费 " + amount(metrics.spentMinor) + "，接送共 " + metrics.minutes + " 分钟。和全选远点相比，多花 " +
      amount(metrics.spentMinor - 15000) + "，少走 " + (180 - metrics.minutes) + " 分钟。"));
    note.append(element("p", "想保住的是" + metrics.dinner + "的晚饭。接送时间单独展示。"));
  }
  if (cardId === "F03" && metrics.spentMinor) {
    note.append(element("p", "模拟实付 " + amount(metrics.spentMinor) + "，已到账报销 " +
      amount(metrics.reimbursedMinor ?? 0) + "，净自付 " + amount(metrics.spentMinor - (metrics.reimbursedMinor ?? 0)) + "。"));
  }
  if (cardId === "F04" && metrics.stock) {
    note.append(element("p", "本周末余 " + metrics.stock + " 片，演练共支付 " + amount(metrics.spentMinor) + "。三箱方案比一箱多占用 ¥84.00，当期实际节省待核。"));
    if (save.preferences.roles && run.selections["stock-check"] === "checked") {
      note.append(roleNote("mother", "check", element("p", "丈母娘：下次核对，用完了吗，还是后来换了码？")));
    }
  }
  if (cardId === "L01") {
    note.append(element("p", "模拟练习本金 " + amount(metrics.investedMinor) + "，第二轮价值变化 " +
      displayAmount(metrics.secondChangeMinor, true) + "，截至第二轮合计 " + amount(run.balanceMinor) + "。"));
  }
  if (cardId === "L02") {
    note.append(element("p", "第 30 日买票前可用 " + amount(metrics.ticketAvailableMinor) +
      "，当日购票缺口 " + amount(metrics.ticketMissingMinor) + "。锁定的 " + amount(metrics.lockedMinor) + " 到第 90 日才变为可用。"));
  }
  if (cardId === "L03") {
    if (run.selections["fee-review"] === "detail" && run.input.variant !== "missing-fees") {
      note.append(element("p", "费用记录：甲在第 26 日扣 5 元，乙在第 29 日扣 15 元。"));
    }
    note.append(element("p", "两份账单期末分别 1,035 元和 1,025 元，本期净收益相差 10 元。" +
      (run.input.variant === "missing-fees" ? "明细缺失，两份账单的费用归因待核。" : "甲净收益 35，乙净收益 25。期末余额已扣过费用，不会重复扣减。")));
  }
  return note;
}

function bridge(run, active, group, eventId) {
  try {
    const preview = simulationBridge(run, eventId,
      `game:${group.id}:${active.id}:${eventId}`);
    sessionStorage.setItem(bridgeKey, JSON.stringify(preview));
    window.location.assign("/finance#bridge");
  } catch (error) {
    notification("暂时无法保存预览。仍可从真实工作台手工写计划。 " + error.message, true);
  }
}

function ending(panel, tools, context) {
  const { group, active, run } = context;
  const section = element("section", "", "storybook-ending");
  const saved = branchSavings(active.id);
  const needed = Math.max(0, (run.input.goalMinor ?? 0) - saved);
  const available = Math.min(needed, allocationAvailable(save, false, group.id));
  const hasCoop = ["Y01", "Y02", "F01", "F02", "F04"].includes(run.cardId);
  const shop = isShopChallenge(run.cardId);
  const point = run.cardId === "F03" || shop ? null : rewindPoint(run);
  const rewind = point && [rewindCaption(run), () => perform(() => branchRun(save, point.id), "play")];
  const coop = hasCoop && ["去愿望鸡舍看看", () => show("coop")];
  const comparison = compareBlock(group, active, run);
  const upgraded = shop && Boolean(shopReceipt(run));
  const archive = shop ? ["回商店挑战", openShopChallenges] : ["回故事册", openStoryArchive];
  const viewDifference = run.cardId === "L01" && comparison && ["看看两次差在哪儿", () => {
    comparison.closest(".play-drawer").open = true;
    comparison.querySelector("details").open = true;
    comparison.querySelector("summary").focus();
  }];
  const primary = available > 0 ? ["留 " + amount(available) + " 给小鸡", () =>
    perform(() => allocateSimulation(save, available, false, group.id), "play")] :
    saved > 0 && coop || run.cardId === "L01" && save.stamps.includes("four") && archive || viewDifference || rewind || coop || archive;
  const next = element("div", "", "actions ending-options");
  next.append(button(primary[0], primary[1], "primary"));
  if (upgraded && run.cardId !== "F05") next.append(button("换个材料再试", () => show("transfer")));
  if (upgraded && run.cardId === "F05" && run.actions[0]) {
    next.append(button("把核对运费带回现实", () => bridge(run, active, group, run.actions[0].eventId)));
  }
  section.append(next);
  if (run.shortfall) {
    section.append(element("p", "这笔已到期。应付 " + amount(run.shortfall.dueMinor) + "，还缺 " +
      amount(run.shortfall.missingMinor) + "。这笔钱尚未扣款。", "warning"));
  } else if (run.missing) {
    section.append(element("p", run.missing.reason + "。可以另开使用演示数字的情景。", "warning"));
  } else {
    const summary = settleDetails(run);
    if (summary.children.length > 0) tools.append(summary);
  }
  panel.append(section);

  const alternate = element("div", "", "actions");
  for (const action of [rewind, coop, archive]) if (action && action !== primary) alternate.append(button(...action));
  tools.append(alternate, element("p", cardStories[run.cardId].ending[run.status], "story-beat"),
    timeline(run, "回看本局", () => earnEvidence("replay")));
  if (comparison) (upgraded ? panel : tools).append(comparison);
  if (run.actions.length && run.status === "settled") {
    const actions = element("div", "", "actions");
    tools.append(element("h2", "带一个决定回现实"),
      element("p", "打开计划预览后，再由你确认真实账户和日期。", "muted"));
    for (const action of run.actions) actions.append(button(action.button ?? action.title, () => bridge(run, active, group, action.eventId)));
    tools.append(actions);
  }
  const actions = element("div", "", "actions");
  for (const { id, day, choiceId } of run.timeline) {
    if (choiceId) actions.append(button("回到" + day, () => perform(() => branchRun(save, id), "play")));
  }
  actions.append(button("从本局开头重生", () => perform(() => branchRun(save, "payday"), "play")));
  tools.append(reveal("查看全部复活点", actions));
}

function playDrawer(contents) {
  const drawer = reveal("查账和其他玩法", contents);
  drawer.classList.add("play-drawer");
  return drawer;
}

function storyBeat(run) {
  const choice = run.nextChoice;
  return trapFor(run.cardId, choice.id) ??
    (save.preferences.roles || !choice.temptation ? cardStories[run.cardId].moments[choice.id] : null);
}

function turnLesson(run, replay, comparison) {
  const lesson = lessonFor(run, turnResult?.choice.id) ?? (!run.nextChoice ? lessonFor(run) : null);
  if (!lesson) return null;
  const note = element("section", "", "practice-receipt");
  note.setAttribute("aria-label", "这一步发生了什么");
  const outcome = element("p", lesson.outcome);
  if (turnResult) outcome.setAttribute("role", "status");
  note.append(element("h2", lesson.title), outcome, element("p", lesson.habit, "practice-habit"));
  if (comparison) {
    const difference = comparison.differenceMinor;
    note.append(element("p", difference === 0 ? "这次和上一局留下的钱一样。" :
      "比上一局" + (difference > 0 ? "多" : "少") + "留 " + amount(Math.abs(difference)) + "。", "practice-comparison"));
  }
  note.append(button("重试这一步", (event) => replay(lesson.rewindId, event.currentTarget)));
  return note;
}

function shopComparison({ group, active, run }) {
  if (!isShopChallenge(run.cardId) || run.nextChoice) return null;
  const baseline = group.branches.find(({ id, run: packed }) => id === active.parentId && packed.cardId === run.cardId);
  if (!baseline) return null;
  const previous = restoreRun(baseline.run);
  if (previous.nextChoice) return null;
  const comparison = compareRuns(previous, run);
  return comparison.sameConditions ? comparison : null;
}

function localEndingTitle(run) {
  if (run.shortfall) return "到期还有一笔没付";
  if (run.missing) return "等补资料";
  const titles = { Y03: "导出这笔账结清了", Y04: "耳机订单结算了", F05: "拼单的小票对清了", F01: "周六的账付清了", F02: "三个傍晚安排好了", F03: "照护这笔账核对好了", F04: "盘点这个周末", L01: "两轮模拟结束了", L02: "到了车票的结局", L03: "两份月结单合上了" };
  return titles[run.cardId] ?? (run.balanceMinor ? "这个月还有结余" : "月光结局");
}

function renderPlay() {
  const context = selectedRun(save);
  if (!context) return show("story");
  const { group, active, run } = context;
  const card = cardById(run.cardId);
  const market = isShopChallenge(run.cardId) && Boolean(shopScene(run, run.nextChoice?.id ?? shopReceipt(run)?.choiceId));
  const panel = element("section", "", market ? "panel play-panel market-play" : "panel play-panel");
  const attempt = group.branches.findIndex((branch) => branch.id === active.id) + 1;
  panel.append(element("p", "第 " + attempt + " 局 · " + run.day, "meta"));
  if (run.input.variant) panel.append(element("p", card.variants[run.input.variant], "kicker"));
  const title = heading(run.nextChoice?.label ?? localEndingTitle(run));
  const status = element("div", "", "play-status");
  const balanceLabel = run.nextChoice ? "手上还有 " : run.status === "settled" ? "本局结余 " : "当前可用 ";
  status.append(element("strong", balanceLabel + displayAmount(run.balanceMinor), "balance"));
  const inBowl = branchSavings(active.id);
  if (run.status === "settled" && inBowl > 0) {
    status.append(element("span", "给小鸡 " + amount(inBowl), "spendable-record"),
      element("span", "手上还能用 " + amount(allocationAvailable(save, false, group.id)), "spendable-record"));
  }
  const goal = wishStatus(run, active.id);
  panel.append(title, openingReceipt(run) ?? status);
  const math = turnMath();
  if (math) panel.append(math);
  if (goal) panel.append(goal);
  let forkNote;
  if (active.parentId && run.nextChoice) {
    const parent = group.branches.find(({ id }) => id === active.parentId);
    const origin = restoreRun(parent.run);
    const saved = branchSavings(parent.id);
    const caption = origin.status === "playing" ? "新分支已记录，上一局仍可继续。" :
      "从上一局的选择前再试一次。" + (saved > 0 ? " 上一局留给小鸡的 " + amount(saved) + " 还在原局。" : "");
    forkNote = element("p", caption, "fork-origin");
  }
  const feedback = turnFeedback();
  const practice = market ? null : turnLesson(run, (point) => perform(() => branchRun(save, point), "play"), shopComparison(context));
  const { view, guide } = stageMap(run, panel);
  const tools = element("div", "", "play-tools");
  chapterNotice(panel);
  if (run.nextChoice) {
    if (forkNote) panel.append(forkNote);
    if (!market) panel.append(view);
    const beat = storyBeat(run);
    if (beat && !market) panel.append(element("p", beat, "story-beat"));
    showChoices(panel, tools, run.nextChoice, run);
    if (practice) panel.append(practice);
    tools.append(timeline(run, "回看已经发生的事"));
  } else {
    if (inBowl > 0 && run.cardId !== "L01") {
      const target = run.input.goalMinor;
      const state = !target ? "fed" : inBowl >= target ? "ready" : inBowl >= Math.ceil(target / 2) ? "half" : "fed";
      panel.append(gameScene("coop", { effect: sceneMotion?.goalAdded ? "feed" : undefined, state }));
    } else if (market) {
      const receipt = shopReceipt(run);
      panel.append(marketReceipt(receipt, shopScene(run, receipt.choiceId), { final: true, wish: run.input.wish, branchId: active.id,
        onRewind: () => perform(() => branchRun(save, receipt.choiceId), "play") }));
    } else panel.append(view);
    if (practice && isShopChallenge(run.cardId)) panel.append(practice);
    ending(panel, tools, context);
    if (practice && !isShopChallenge(run.cardId)) panel.append(practice);
  }
  if (feedback) tools.append(feedback);
  tools.append(guide);
  const changes = element("div", "", "actions utility");
  for (const [key, value] of Object.entries(card.variants)) {
    if (run.input.variant !== key && key !== "custom-attendance") {
      changes.append(button(value, () => perform(() => branchRun(save, "condition", { variant: key, ...(run.input.lessonDays && { lessonDays: undefined }) }), "play")));
    }
  }
  if (run.input.variant) changes.append(button("另一个情景：原演练条件", () =>
    perform(() => branchRun(save, "condition", { variant: undefined, lessonDays: undefined }), "play")));
  if (card.id === "Y01" && run.input.sameDayOrder) {
    const nextOrder = run.input.sameDayOrder === "credit-first" ? "debit-first" : "credit-first";
    changes.append(button("另一个情景：换同日收支顺序", () =>
      perform(() => branchRun(save, "condition", { sameDayOrder: nextOrder }), "play")));
  }
  for (const [index, branch] of group.branches.entries()) {
    if (branch.id !== active.id) changes.append(button("打开第 " + (index + 1) + " 局", () => perform(() => selectBranch(save, branch.id), "play")));
  }
  if (run.nextChoice) changes.append(button("模拟鸡舍", () => show("coop")));
  changes.append(button("暂停，回到演练首页", () => show("story")));
  tools.append(changes);
  panel.append(playDrawer(tools));
  attach(panel, title);
}

function renderCoop() {
  const panel = element("section", "", "panel");
  const title = heading("愿望小鸡");
  const active = selectedRun(save);
  const simulation = active?.run.input.wish ? active : findStoryRun((run) => Boolean(run.input.wish)) ?? active;
  const runId = simulation?.group.id;
  const branchNumber = simulation && simulation.group.branches.findIndex(({ id }) => id === simulation.active.id) + 1;
  panel.append(element("p", "平行世界 · 模拟鸡舍" + (branchNumber ? " · 第 " + branchNumber + " 局" : ""), "meta"), title);
  chapterNotice(panel);
  if (simulation?.run.input.wish) panel.append(element("p", simulation.run.input.wish, "kicker"));
  const practiceMinor = save.allocations.filter(({ branchId }) => branchId === null).reduce((sum, { minor }) => sum + minor, 0);
  const currentMinor = simulation ? branchSavings(simulation.active.id) : practiceMinor;
  const target = simulation?.run.input.goalMinor;
  panel.append(element("strong", "模拟小鸡已留存 " + amount(currentMinor) + (target ? " / " + amount(target) : ""), "balance"));
  const state = currentMinor === 0 ? "empty" : target && currentMinor >= target ? "ready" :
    target && currentMinor >= Math.ceil(target / 2) ? "half" : "fed";
  const effect = sceneMotion?.effect;
  panel.append(gameScene("coop", { effect, state }),
    element("p", { empty: "食盆还空着，喂它一口试试。", fed: "小鸡吃到了第一口。", half: "已经攒到一半，愿望卡挂在窝边。", ready: "愿望金额已达成，出发牌点亮。" }[state], "muted"));
  if (target) {
    const bar = element("progress");
    bar.setAttribute("aria-label", "模拟小鸡的愿望进度");
    bar.max = target;
    bar.value = Math.min(currentMinor, target);
    panel.append(bar);
  }
  if (simulation && practiceMinor) {
    const alternate = element("p", "练习小鸡已留 " + amount(practiceMinor) + " · 与这份愿望分开", "practice-receipt");
    if (sceneMotion?.practice) alternate.setAttribute("role", "status");
    panel.append(alternate);
  }
  const priorMinor = simulation?.active.parentId ? branchSavings(simulation.active.parentId) : 0;
  if (priorMinor > 0) {
    const priorNumber = simulation.group.branches.findIndex(({ id }) => id === simulation.active.parentId) + 1;
    panel.append(element("p", "第 " + priorNumber + " 局的小鸡仍留着 " + amount(priorMinor) + "。这里显示第 " + branchNumber + " 局。", "fork-origin"));
  }
  const tools = element("div", "", "play-tools");
  const form = element("form", "", "custom-setup");
  const error = element("p", "", "warning");
  error.setAttribute("role", "alert");
  const usable = allocationAvailable(save, false, runId);
  const practice = usable === 0;
  const limit = practice ? allocationAvailable(save, true) : usable;
  const firstBite = Math.min(2000, limit, target && !practice ? Math.max(0, target - currentMinor) : limit);
  const needsFirstBite = currentMinor === 0 && practiceMinor === 0 && firstBite > 0;
  const next = element("div", "", "actions main-coop-action");
  if (needsFirstBite) {
    const feed = button("喂小鸡 " + amount(firstBite) + (practice ? " 练习金" : ""), () =>
      perform(() => allocateSimulation(save, firstBite, practice, runId), "coop"), "primary");
    next.append(feed);
  } else next.append(button("试试小鸡怎么下蛋", () => visitChapter("four"), "primary"));
  panel.append(next);
  tools.append(element("p", "这里的小鸡只吃演练里的钱。", "muted"));
  if (limit) {
    form.append(element("p", practice ? "本局没有能留的钱。你可以另用 60 元模拟练习金。" :
      "本局可分配 " + amount(limit)));
    const field = formField("这次留给小鸡（元）", "minor", { inputMode: "decimal", required: true });
    const input = field.querySelector("input");
    const presets = element("div", "", "actions feed-presets");
    for (const minor of [2000, 6000].filter((minor) => minor <= limit)) {
      presets.append(button("留 " + amount(minor), () => { input.value = (minor / 100).toFixed(2); input.focus(); }));
    }
    form.append(field, presets);
    const submit = element("button", "喂给模拟小鸡", "primary");
    submit.type = "submit";
    form.append(submit, error);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      perform(() => allocateSimulation(save, parseAmount(new FormData(form).get("minor")), practice, runId),
        "coop", (problem) => { error.textContent = problem.message; });
    });
    tools.append(reveal("留其他金额", form));
  }
  if (save.allocations.length) {
    const allocations = element("ul", "", "history");
    for (const record of save.allocations) {
      const trial = save.runs.find((item) => item.id === record.runId);
      const from = trial?.branches.find((item) => item.id === record.branchId);
      const label = from ? cardById(from.run.cardId).title + " · 第 " + (trial.branches.indexOf(from) + 1) + " 局" : "独立练习金";
      const item = element("li");
      item.append(element("span", label), element("strong", amount(record.minor)));
      allocations.append(item);
    }
    tools.append(reveal("查看模拟留存来源", allocations, () => earnEvidence("allocation")));
  }
  tools.append(element("h2", "四章进度"), stampCards());
  const actions = element("div", "", "actions");
  if (needsFirstBite) actions.append(button("先试试小鸡怎么下蛋", () => visitChapter("four")));
  actions.append(button("返回演练首页", () => show("story")));
  tools.append(actions);
  panel.append(playDrawer(tools));
  attach(panel, title);
}

function postGame(path, body, operation = crypto.randomUUID()) {
  return jsonApi(path, { method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": operation }, body: JSON.stringify(body) });
}

function rememberCloud(id) {
  cloudId = id;
  try {
    sessionStorage.setItem(cloudResumeKey, id);
  } catch {
    notification("本页可演练，但浏览器无法保存上次引用。", true);
  }
}

function showCloud(value) {
  if (!navigator.onLine) {
    cloud = null;
    compareCloud = null;
    return show("story");
  }
  cloud = value;
  screen = "cloud";
  const effect = sceneMotion?.effect;
  render();
  soundForScene(effect);
}

async function openAccountSetup(control) {
  control.disabled = true;
  try {
    const data = await jsonApi("/v1/game/snapshot-options");
    if (screen !== "story" || !navigator.onLine) return;
    renderAccountSetup(data.accounts);
  } catch (error) {
    notification(error.message, true);
  } finally {
    control.disabled = false;
  }
}

function renderAccountSetup(accounts) {
  screen = "account-setup";
  const panel = element("section", "", "panel");
  const title = heading("选可以带进演练的账户");
  panel.append(element("p", "真实世界 → 平行世界", "meta"), title,
    element("p", "只复制所选账户在此刻可用余额。账户名称、交易和凭证都留在工作台。以后撤回分享，旧演练会隐藏这次起点。"));
  if (accounts.length === 0) {
    panel.append(element("p", "当前没有获准为模拟提供可用余额的账户。"), link("去真实工作台", "/finance", "quiet-link"));
  } else {
    const form = element("form", "", "custom-setup");
    for (const account of accounts) {
      const entry = element("label", "", "inline-field");
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.name = "account";
      checkbox.value = account.id;
      entry.append(checkbox, document.createTextNode(account.name + (account.known ? "" : " · 金额待补")));
      form.append(entry);
    }
    const submit = element("button", "仅用这些余额开始接龙课包演练", "primary");
    submit.type = "submit";
    form.append(submit);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const selected = new FormData(form).getAll("account");
      if (selected.length === 0) return notification("请至少选一个获准的账户。", true);
      submit.disabled = true;
      try {
        const allowed = ["opening_balance_minor"];
        const snapshot = await postGame("/v1/game/snapshots", { account_ids: selected, allowed_fields: allowed });
        const result = await postGame("/v1/game/runs", { script_id: "F01", snapshot_id: snapshot.id, allowed_fields: allowed });
        if (screen === "account-setup") {
          rememberCloud(result.id);
          showCloud(result);
        }
      } catch (error) {
        notification(error.message, true);
      } finally {
        submit.disabled = false;
      }
    });
    panel.append(form);
  }
  panel.append(button("用演示数字，回到首页", () => show("story")));
  attach(panel, title);
}

async function reloadCloud(id, branchId) {
  try {
    const active = await jsonApi("/v1/game/runs/" + id + (branchId ? "?branch_id=" + branchId : ""));
    compareCloud = null;
    showCloud(active);
  } catch (error) {
    cloud = null;
    compareCloud = null;
    show("story");
    notification(error.message, true);
  }
}

async function cloudMutation(suffix, params, control) {
  const current = cloud;
  if (!current?.id) return;
  control.disabled = true;
  try {
    const next = await postGame("/v1/game/runs/" + current.id + "/" + suffix,
      { branch_id: current.activeBranchId, expected_version: current.version, ...params });
    if (cloud === current) {
      compareCloud = null;
      if (next.run) {
        sceneMotion = storyMotion(current.run, next.run, suffix === "branches");
        if (suffix === "choices") turnResult = choiceOutcome(current.run, next.run);
      }
      showCloud(next);
    }
  } catch (error) {
    if (cloud === current) await reloadCloud(current.id, current.activeBranchId);
    notification(error.message, true);
  } finally {
    control.disabled = false;
  }
}

async function showCloudCompare(branchId) {
  const current = cloud;
  try {
    const revalidated = await jsonApi("/v1/game/runs/" + current.id + "?branch_id=" + current.activeBranchId);
    const previous = await jsonApi("/v1/game/runs/" + current.id + "?branch_id=" + branchId);
    if (cloud !== current || !navigator.onLine) return;
    if (!revalidated.run || !previous.run) {
      compareCloud = null;
      return showCloud({ ...revalidated, run: null, status: "snapshot_revoked" });
    }
    compareCloud = { result: compareRuns(previous.run, revalidated.run), previousRun: previous.run };
    showCloud(revalidated);
  } catch (error) {
    await reloadCloud(current.id, current.activeBranchId);
    notification(error.message, true);
  }
}

async function cloudBridge(action, control) {
  const current = cloud;
  control.disabled = true;
  try {
    const preview = await postGame("/v1/game/runs/" + current.id + "/bridge-intents",
      { branch_id: current.activeBranchId, event_id: action.eventId });
    if (cloud === current && navigator.onLine) {
      sessionStorage.setItem(bridgeKey, JSON.stringify(preview));
      window.location.assign("/finance#bridge");
    }
  } catch (error) {
    if (cloud === current) await reloadCloud(current.id, current.activeBranchId);
    notification(error.message, true);
  } finally {
    control.disabled = false;
  }
}

function renderCloud() {
  const panel = element("section", "", "panel play-panel");
  if (!cloud?.run) {
    const title = heading("暂时无法显示演练明细");
    panel.append(element("p", "平行世界 · 先核验授权", "meta"), title,
      element("p", cloud?.message ?? "请求最新的账户权限后，再显示余额与差额。"),
      button("回到纯演示", () => show("story")));
    attach(panel, title);
    return;
  }
  const current = cloud;
  const { run } = current;
  const card = cardById(run.cardId);
  const title = heading(run.nextChoice?.label ?? (run.shortfall ? "到期还有一笔没付" : run.missing ? "等补资料" : "演练已结算"));
  panel.append(element("p", "平行世界 · 模拟日期 " + run.day, "meta"), title,
    element("strong", "演练可用余额 " + displayAmount(run.balanceMinor), "balance"),
    element("p", "来源核对时间 " + new Date(current.authorizedAsOf).toLocaleString("zh-CN"), "muted"));
  const feedback = turnFeedback();
  const practice = turnLesson(run, (point, control) =>
    cloudMutation("branches", { mode: "from_choice", savepoint_id: point }, control));
  const goal = wishStatus(run, current.activeBranchId);
  const math = turnMath();
  if (math) panel.append(math);
  if (goal) panel.append(goal);
  const { view, guide } = stageMap(run, panel);
  const tools = element("div", "", "play-tools");
  panel.append(view);
  if (run.nextChoice) {
    const beat = storyBeat(run);
    if (beat) panel.append(element("p", beat, "story-beat"));
    showChoices(panel, tools, run.nextChoice, run, (optionId, button) =>
      cloudMutation("choices", { node_id: run.nextChoice.id, option_id: optionId }, button));
  }
  if (practice) panel.append(practice);
  if (feedback) tools.append(feedback);
  tools.append(guide);
  if (run.shortfall) panel.append(element("p", "应付 " + amount(run.shortfall.dueMinor) + "，仍缺 " + amount(run.shortfall.missingMinor) + "，未扣款。", "warning"));
  if (run.missing) panel.append(element("p", run.missing.reason, "warning"));
  if (run.status === "settled") tools.append(settleDetails(run));
  tools.append(timeline(run, "回看这局的演练事件"));
  if (compareCloud) {
    const { result, previousRun } = compareCloud;
    const changes = element("ul", "", "history");
    for (const change of result.changes) {
      changes.append(element("li", change.label + " · " + displayAmount(change.differenceMinor, true)));
    }
    const label = result.sameConditions ? "变更的选择与差额" : "另一个情景的差额";
    tools.append(element("h2", label), element("p", displayAmount(result.differenceMinor, true)),
      changes, timeline(previousRun, "回看对比局"));
  }
  const actions = element("div", "", "actions");
  for (const event of run.timeline) {
    if (event.choiceId) actions.append(button("回到" + event.day, (click) =>
      cloudMutation("branches", { mode: "from_choice", savepoint_id: event.id }, click.currentTarget)));
  }
  actions.append(button("从开头重生", (event) => cloudMutation("branches", { mode: "from_payday" }, event.currentTarget)));
  if (run.status === "settled") {
    for (const action of run.actions) actions.append(button(action.button ?? action.title, (event) => cloudBridge(action, event.currentTarget), "primary"));
  }
  for (const [position, branch] of current.branches.entries()) {
    if (branch.id === current.activeBranchId) continue;
    actions.append(button("打开第 " + (position + 1) + " 局", () => reloadCloud(current.id, branch.id)));
    if (branch.status !== "playing" && run.status !== "playing") {
      actions.append(button("与第 " + (position + 1) + " 局比差额", () => showCloudCompare(branch.id)));
    }
  }
  if (!run.nextChoice) panel.append(button("回到试玩首页", () => show("story"), "primary"));
  actions.append(button("暂停已授权演练", () => show("story")));
  tools.append(element("p", card.title, "kicker"), actions);
  panel.append(playDrawer(tools));
  attach(panel, title);
}

function render() {
  if (screen === "cloud") renderCloud();
  else if (screen === "play") renderPlay();
  else if (screen === "coop") renderCoop();
  else if (screen === "transfer") renderTransfer();
  else if (screen === "story") renderStoryHome();
  else renderQuickMarket();
  sceneMotion = undefined;
  turnResult = undefined;
}
window.addEventListener("storage", (event) => {
  if (event.key === pilotDeviceKey) showPilotControls();
  if (event.key === motionKey || event.key === null) readMotionPreference();
  if (event.key === soundKey || event.key === null) setSoundPreference(event.newValue === "1");
  if (storageAvailable && event.key === SAVE_KEY && event.newValue !== diskVersion) {
    try {
      const local = readLocal();
      diskVersion = local.raw;
      save = local.value;
      render();
      notification("已读回此设备另一个页面保存的进度");
    } catch {
      notification("另一个页面的新存档无法读回，本页演练仍可继续", true);
    }
  }
});
pilotToggle.addEventListener("click", async () => {
  pilotBusy = true;
  showPilotControls();
  try {
    const device = pilotDevice();
    if (device) {
      if (device.enabled) localStorage.setItem(pilotDeviceKey, JSON.stringify({ ...device, enabled: false }));
      await clearPilotDevice(device);
    } else {
      const response = await pilotRequest("anonymous/consent", { body: { enabled: true } });
      if (!response.ok) throw new Error("匿名观察暂时无法开启。");
      const { token } = await response.json();
      localStorage.setItem(pilotDeviceKey, JSON.stringify({ token, enabled: true, linked: false }));
      pilotStatus.textContent = "匿名观察已开启。";
    }
  } catch {
    if (pilotDevice()?.enabled !== false) pilotStatus.textContent = "没有保存变更，请稍后重试。";
  } finally {
    pilotBusy = false;
    showPilotControls();
  }
});
pilotLink.addEventListener("click", async () => {
  const device = pilotDevice();
  if (!device?.enabled) return;
  pilotLink.disabled = true;
  try {
    const response = await pilotRequest("link", { authenticated: true, body: { token: device.token, confirmed: true } });
    if (!response.ok) throw new Error("关联暂时无法完成。");
    const current = pilotDevice();
    if (current?.enabled && current.token === device.token) {
      localStorage.setItem(pilotDeviceKey, JSON.stringify({ ...current, linked: true }));
      pilotStatus.textContent = "已关联本机已有的观察记录。后续试玩继续按匿名设备统计。";
    }
  } catch {
    pilotStatus.textContent = "没有关联。请核对真实工作台的试点同意后再试。";
  } finally {
    pilotLink.disabled = false;
    showPilotControls();
  }
});
initialize();
readMotionPreference();
readSoundPreference();
try {
  cloudId = sessionStorage.getItem(cloudResumeKey);
} catch {
  cloudId = null;
}
render();
void refreshPilot();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/simulation-worker.mjs", { type: "module" }).catch(() => {
    if (navigator.onLine && !navigator.serviceWorker.controller) notification("本机可保存选择。离线重开需先成功加载演练页面。", true);
  });
}
window.addEventListener("offline", () => {
  if (screen === "cloud" || screen === "account-setup") show("story");
  notification("离线演练 · 选择继续保存在此设备");
  showPilotControls();
});
let hiddenCloud = null;
document.addEventListener("visibilitychange", () => {
  if (document.hidden && screen === "cloud") {
    hiddenCloud = cloud && { id: cloud.id, branchId: cloud.activeBranchId };
    cloud = null;
    compareCloud = null;
    renderCloud();
  } else if (!document.hidden && hiddenCloud) {
    const resume = hiddenCloud;
    hiddenCloud = null;
    if (navigator.onLine && screen === "cloud") reloadCloud(resume.id, resume.branchId);
  }
});
window.addEventListener("online", () => {
  notification("网络已恢复 · 仍可自选是否同步账户");
  void refreshPilot();
});
