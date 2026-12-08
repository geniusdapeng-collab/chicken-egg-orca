import { amount } from "/game.mjs";
import { character } from "/visuals.mjs";

const evidenceKey = "chicken-egg.market-evidence.v1";
const merchantEndpoint = "/v1/game/shop-mentor";
const ephemeralEvidence = new Map();

function node(tag, text = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

function control(text, clicked, className = "") {
  const button = node("button", text, className);
  button.type = "button";
  button.addEventListener("click", clicked);
  return button;
}

function evidenceJournal(key) {
  let selected = ephemeralEvidence.get(key) ?? null;
  try { selected = sessionStorage.getItem(evidenceKey + "." + key) ?? selected; }
  catch { /* Keep this page's selection if storage is unavailable. */ }
  return {
    get: () => selected,
    select(id) {
      selected = selected === id ? null : id;
      ephemeralEvidence.set(key, selected);
      try {
        if (selected) sessionStorage.setItem(evidenceKey + "." + key, selected);
        else sessionStorage.removeItem(evidenceKey + "." + key);
      } catch { /* The choice remains usable in this page. */ }
    },
  };
}

const artByScene = Object.freeze({ trial: "/art/pastoral-trial.webp", "group-buy": "/art/pastoral-group.webp" });

function illustration(scene) {
  const image = node("img", "", "market-illustration");
  image.src = artByScene[scene] ?? "/art/pastoral-market.webp";
  image.alt = "";
  image.width = 1140;
  image.height = 760;
  image.decoding = "async";
  return image;
}

function roleLine(text, seller) {
  const row = node("div", "", "market-role");
  const words = node("div");
  words.append(node("strong", seller ? "黄鼠狼" : "节俭老丈人"), node("p", text));
  row.append(character(seller ? "weasel" : "father"), words);
  return row;
}

function mentor(cardId) {
  const panel = node("details", "", "market-mentor");
  panel.append(node("summary", "请摊主和老丈人一起看看"));
  const controls = node("div", "", "actions");
  controls.hidden = true;
  const status = node("p", "", "muted market-model-status");
  status.setAttribute("role", "status");
  const lines = node("div", "", "market-mentor-lines");
  panel.append(controls, status, lines);
  const buttons = [];
  let checking = false;
  panel.addEventListener("toggle", async () => {
    if (!panel.open || checking || panel.dataset.checked) return;
    checking = true;
    status.textContent = "正在查看两位是否在摊位。";
    try {
      const response = await fetch(merchantEndpoint, { signal: AbortSignal.timeout(3500) });
      if (!response.ok || !(await response.json()).enabled) {
        controls.hidden = true;
        status.textContent = "现在可以先看下方的预置对白。";
      } else {
        controls.hidden = false;
        status.textContent = "";
      }
      panel.dataset.checked = "1";
    } catch {
      controls.hidden = true;
      status.textContent = "角色暂时连不上。结算明细和预置对白仍可查看。";
    } finally {
      checking = false;
    }
  });
  for (const [question, prompt] of [["cost", "这笔钱会怎么扣？"], ["next-step", "我该先核对哪一项？"]]) {
    const button = control(prompt, async () => {
      if (buttons.some((item) => item.disabled)) return;
      for (const item of buttons) item.disabled = true;
      status.textContent = "两位正在看同一份明细…";
      lines.replaceChildren();
      try {
        const response = await fetch(merchantEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cardId, question, attemptId: crypto.randomUUID() }),
          signal: AbortSignal.timeout(11000),
        });
        if (!response.ok) throw new Error("mentor-unavailable");
        const result = await response.json();
        if (!Array.isArray(result.lines)) throw new Error("mentor-invalid");
        for (const line of result.lines) lines.append(roleLine(line.text, line.role === "seller"));
        status.dataset.source = result.source;
        status.textContent = result.source === "deepseek" ? "DeepSeek 参与解读 · 金额来自本关明细" : "已切换为预置对白";
      } catch {
        status.dataset.source = "offline";
        status.textContent = "这次没连上。可以打开下方的预置对白，或直接作决定。";
      } finally {
        for (const item of buttons) item.disabled = false;
      }
    });
    buttons.push(button);
    controls.append(button);
  }
  return panel;
}

export function marketEntrance(start, transfer, shopCards) {
  const section = node("section", "", "pastoral-market-entry");
  section.setAttribute("aria-labelledby", "market-title");
  const image = illustration();
  image.loading = "lazy";
  const top = node("div", "", "market-entry-art");
  top.append(image);
  const intro = node("div", "", "market-entry-intro");
  const title = node("h2", "田埂小集", "pastoral-section-title");
  title.id = "market-title";
  intro.append(title, node("p", "收银台刚开张。先选一笔想查清的账。", "muted"));
  const cards = node("div", "", "market-lane");
  for (const [id, price, title, detail] of shopCards) {
    const button = control("", () => start(id), "market-entry-card");
    button.dataset.cardId = id;
    const first = node("span", price, "market-entry-price");
    button.append(first, node("strong", title), node("small", detail), node("span", "进摊看看 →", "market-entry-arrow"));
    cards.append(button);
  }
  const goTransfer = control("换一道题，看看还会不会", transfer, "market-transfer-link");
  section.append(top, intro, cards, goTransfer);
  return section;
}

function renderEvidence(scene, journal, { interactive, open } = {}) {
  const details = node("details", "", "market-evidence");
  details.open = Boolean(open);
  details.append(node("summary", "看结算明细"));
  const caption = node("p", interactive ? "点一下，标出影响你决定的那一条。" : "这笔账取自下面这份明细。", "muted");
  const rows = node("ul", "", "market-evidence-list");
  const controls = [];
  for (const evidence of scene.evidence) {
    const row = node("li");
    const child = interactive ? control("", () => {
      journal.select(evidence.id);
      controls.forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.evidenceId === journal.get())));
    }, "market-evidence-row") : node("div", "", "market-evidence-row");
    child.dataset.evidenceId = evidence.id;
    if (interactive) {
      child.setAttribute("aria-pressed", String(journal.get() === evidence.id));
      controls.push(child);
    }
    child.append(node("strong", evidence.label), node("span", evidence.detail));
    row.append(child);
    rows.append(row);
  }
  details.append(caption, rows);
  if (scene.termsComplete === false) details.append(node("p", "资料待核对。补齐前可以先放回商品，或选明细完整的方案。", "warning"));
  return details;
}

export function marketDecision({ run, scene, branchId, roles, actions, previousReceipt }) {
  const section = node("section", "", "market-decision");
  section.dataset.market = scene.art;
  if (previousReceipt) section.append(previousReceipt);
  const head = node("div", "", "market-hero");
  head.append(illustration(scene.art));
  const copy = node("div", "", "market-hero-copy");
  copy.append(node("span", scene.tag, "market-tag"), node("h2", scene.product), node("p", scene.pitch));
  head.append(copy);
  section.append(head);
  const journal = evidenceJournal(branchId + "." + scene.choiceId);
  const details = renderEvidence(scene, journal, { interactive: true });
  section.append(details, actions);
  if (roles) {
    const notes = node("details", "", "market-local-roles");
    notes.append(node("summary", "看看两位各怎么说"));
    scene.roles.forEach(({ id, line }, index) => notes.append(roleLine(line, id === "weasel" || id === "seller" || index === 0)));
    if (scene.termsComplete !== false) section.append(mentor(run.cardId));
    section.append(notes);
  }
  return section;
}

function figure(label, count) {
  const item = node("div", "", "market-receipt-cell");
  item.append(node("dt", label), node("dd", count === null || count === undefined ? "待核对" : amount(count)));
  return item;
}

export function marketReceipt(receipt, scene, { wish, branchId, final = false, onRewind } = {}) {
  const section = node("section", "", "market-receipt");
  section.dataset.settlement = final ? "final" : "step";
  const bill = node("div", "", "market-receipt-paper");
  if (final) {
    const header = node("div", "", "market-receipt-head");
    header.append(node("div", scene?.product ?? "集市订单", "market-receipt-product"), illustration(scene?.art));
    bill.append(header);
  }
  const caption = node("h2", final ? "这笔账走完了" : "上一步的小票");
  bill.append(node("p", receipt.decisionDay + " · 模拟小票", "market-tag"), caption);
  if (receipt.choiceLabel) bill.append(node("p", receipt.choiceLabel, "market-receipt-choice"));
  const figures = node("dl", "", "market-receipt-figures");
  figures.append(figure("当天模拟扣款", receipt.todayPaidMinor), figure("当天可用余额", receipt.todayBalanceMinor),
    figure(final ? "随后模拟扣款" : "目前已推进的后续扣款", receipt.futurePaidMinor));
  if (final) figures.append(figure("本次选择及后续合计", receipt.totalPaidMinor), figure("本局结余", receipt.endingBalanceMinor));
  bill.append(figures);
  if (final && wish) bill.append(node("p", "愿望「" + wish + "」可参考本局剩余的模拟余额。", "market-wish"));
  if (receipt.conditional?.length) {
    const future = node("ul", "", "market-dates");
    for (const item of receipt.conditional) future.append(node("li", item.label));
    bill.append(future);
  }
  if (receipt.future?.length) {
    const dates = node("details", "", "market-scheduled");
    dates.append(node("summary", "打开逐笔扣款日历"));
    const rows = node("ul", "", "market-dates");
    for (const item of receipt.future) rows.append(node("li", item.day + " · " + item.label + " · " + amount(item.amountMinor)));
    dates.append(rows);
    bill.append(dates);
  }
  if (scene) {
    const saved = branchId && evidenceJournal(branchId + "." + scene.choiceId).get();
    const cited = scene.evidence.find((item) => item.id === saved);
    const details = renderEvidence(scene, evidenceJournal(branchId + "." + scene.choiceId), {});
    details.querySelector("summary").textContent = "回看这笔账的原条款";
    bill.append(details);
    if (cited) bill.append(node("p", "你当时标了「" + cited.label + "」。", "muted"));
  }
  if (onRewind) bill.append(control("回到这一步", onRewind, "market-rewind"));
  section.append(bill);
  return section;
}

export function evidenceLink(scene) {
  const relevant = scene.evidence.filter(({ id }) => scene.evidenceIds.includes(id));
  const details = renderEvidence({ ...scene, evidence: relevant.length ? relevant : scene.evidence }, null, {});
  details.querySelector("summary").textContent = "看对应条款";
  return details;
}
