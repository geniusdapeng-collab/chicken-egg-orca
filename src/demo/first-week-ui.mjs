function el(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function button(label, callback) {
  const node = el("button", label);
  node.type = "button";
  node.addEventListener("click", callback);
  return node;
}
const amount = (minor) => "¥" + (minor / 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 });

function art(name, className) {
  const img = el("img", "", className);
  img.src = "/art/" + name + ".webp";
  img.alt = "";
  img.decoding = "async";
  return img;
}

async function saveYard(scene) {
  const background = scene.querySelector(".week-yard-background");
  const nest = scene.querySelector(".week-grass-nest");
  const sign = scene.querySelector(".week-wood-sign");
  const chick = scene.querySelector(".week-chick");
  for (const image of [background, nest, sign, chick]) if (image) await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 480;
  const drawing = canvas.getContext("2d");
  if (!drawing) throw new Error("无法生成小院图");
  drawing.drawImage(background, 0, 0, 720, 480);
  const layer = (image, x, y, width) => {
    if (!image) return;
    const height = width * image.naturalHeight / image.naturalWidth;
    drawing.drawImage(image, x, y - height, width, height);
  };
  layer(nest, 241, 419, 240);
  layer(sign, 532, 420, 108);
  layer(chick, 287, 401, 142);
  const file = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!file) throw new Error("无法生成小院图");
  const url = URL.createObjectURL(file);
  const link = el("a");
  link.href = url;
  link.download = "我的小院.png";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function weekYard(view, { pose, onAction } = {}) {
  const section = el("section", "", "week-yard");
  section.dataset.weekYard = "";
  const scene = el("div", "", "week-scene");
  scene.dataset.pose = pose || "idle";
  scene.setAttribute("aria-hidden", "true");
  scene.append(art("week-yard", "week-yard-background"));
  for (const item of view.decorations.filter((item) => item.placed)) {
    const img = art(item.id === "grass-nest" ? "week-straw" : "week-sign", "week-layer week-" + item.id);
    img.dataset.weekGrowth = item.id;
    scene.append(img);
  }
  scene.append(art("chick", "week-chick"));
  const status = el("div", "", "week-status");
  const title = el("h2", "我家的小院");
  title.id = "first-week-yard";
  title.tabIndex = -1;
  const current = view.decorations.find((item) => item.next);
  const countText = current ? view.stamps + " 枚摊印" : "草窝和木牌已布置";
  const count = el("p", countText, "week-stamps");
  if (view.dailyEarned) count.dataset.weekReward = view.dailyEarned === 2 ? "third" : "first";
  status.append(title, count);
  if (current?.ready) {
    const action = button(current.label + " · " + current.cost + " 枚摊印", () => onAction({ type: "place-decoration", id: current.id }));
    action.className = "week-decor-button";
    action.dataset.place = current.id;
    status.append(action);
  } else if (current) {
    const left = current.cost - view.stamps;
    const text = !view.started ? "买下或换一件，先盖一枚摊印。" :
      (view.dailyEarned < 2 && view.visits < 3 ? "今天已逛 " + view.visits + "/3 摊。再看几摊可以盖章。" : current.name + "还差 " + left + " 枚摊印，下次赶集接着攒。");
    status.append(el("p", text, "week-yard-note"));
  }
  if (view.decorations[0].placed) {
    const save = button("保存小院图", async () => {
      save.disabled = true;
      try { await saveYard(scene); }
      catch { save.textContent = "未生成，点此重试"; }
      finally { save.disabled = false; }
    });
    save.className = "week-save-picture";
    status.append(save);
  }
  section.append(scene, status);
  return section;
}

export function weekCalendar(view, { open, onToggle, onAction } = {}) {
  const details = el("details", "", "week-calendar");
  details.open = Boolean(open);
  details.dataset.weekCalendar = "";
  const pending = view.visitors.filter((order) => order.open && !order.selected).length;
  const available = pending + Number(view.atlas.open && !view.atlas.claimed && view.atlas.count === view.atlas.entries.length);
  details.append(el("summary", "来客与摊位图册" + (available ? " · 待看 " + available : "")));
  details.addEventListener("toggle", () => onToggle?.(details.open));
  const cards = el("div", "", "week-calendar-cards");
  const intro = view.started ? "从第一次赶集起，第 " + view.day + " 天。已经开放的内容可以补做。" : "第一次买或换以后开始记日子。";
  cards.append(el("p", intro, "week-calendar-intro"));
  for (const order of view.visitors) {
    const section = el("section", "", "week-visitor");
    if (order.open) section.dataset.weekTask = order.id;
    const title = el("h3", order.title);
    const badge = el("span", order.selected ? "已完成" : order.open ? "可以接单" : "第 " + order.unlock + " 天开张", "week-label");
    section.append(art(order.id === "breakfast" ? "market-stall-jam" : "pastoral-group", "week-visitor-art"), title, badge);
    if (order.selected) {
      section.append(el("p", order.selected.answer, "week-visitor-answer"));
    } else if (order.open) {
      section.append(el("p", order.prompt));
      const actions = el("div", "", "week-visitor-options");
      for (const option of order.options) {
        const action = button(option.label + " · " + amount(option.cost), () =>
          onAction({ type: "complete-visitor", id: order.id, optionId: option.id }));
        action.dataset.visitor = order.id;
        action.dataset.option = option.id;
        actions.append(action);
      }
      section.append(actions);
    }
    cards.append(section);
  }
  const atlas = el("section", "", "week-atlas");
  if (view.atlas.open) atlas.dataset.weekTask = "atlas";
  atlas.append(el("h3", "周末摊位图册"), el("p", view.atlas.claimed ? "三类摊位已收进周末图册。" :
    (view.atlas.open ? "已记下 " + view.atlas.count + "/3 类摊位。" : "第 7 天打开。已在路上记下 " + view.atlas.count + "/3 类摊位。")));
  const list = el("ul", "", "week-atlas-items");
  for (const item of view.atlas.entries) {
    const entry = el("li", "", item.seen ? "seen" : "");
    entry.append(art("market-stall-" + item.art, "week-atlas-art"), el("strong", item.name), el("span", item.seen ? "已逛到" : "等你遇见"));
    list.append(entry);
  }
  atlas.append(list);
  if (view.atlas.open && !view.atlas.claimed && view.atlas.count === view.atlas.entries.length) {
    const action = button("收好这本周末图册", () => onAction({ type: "claim-atlas" }));
    action.dataset.claimAtlas = "";
    atlas.append(action);
  }
  cards.append(atlas);
  details.append(cards);
  return details;
}
