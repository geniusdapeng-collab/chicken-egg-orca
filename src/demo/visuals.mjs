const locations = Object.freeze(["start", "bills", "choice", "end"]);

function shape(name, ...children) {
  const node = document.createElement("span");
  node.className = name;
  node.append(...children);
  return node;
}

function art(name, className) {
  const img = document.createElement("img");
  img.src = "/art/" + name + ".webp";
  img.alt = "";
  img.className = className;
  img.decoding = "async";
  img.draggable = false;
  return img;
}

export function character(kind, pose) {
  const face = shape("scene-character", art(kind, "character-portrait"), shape("character-mark"));
  face.dataset.character = kind;
  if (pose) face.dataset.pose = pose;
  face.setAttribute("aria-hidden", "true");
  return face;
}

function traveler() {
  return shape("scene-traveler", shape("chick-wing"), art("chick", "scene-chick"));
}

export function gameScene(kind, { stop = "start", from = stop, effect, state, tempting = false } = {}) {
  const scene = document.createElement("div");
  scene.className = "game-scene";
  scene.dataset.scene = kind;
  scene.dataset.stop = stop;
  scene.dataset.from = from;
  if (effect) scene.dataset.motionEffect = effect;
  if (state) scene.dataset.sceneState = state;
  scene.setAttribute("aria-hidden", "true");
  scene.append(art(kind === "egg" ? "coop" : kind, "scene-backdrop"));

  if (kind === "care") return scene;
  if (kind === "welcome") {
    scene.append(shape("scene-glints"));
    return scene;
  }
  if (kind === "coop") {
    scene.append(shape("scene-bowl"), traveler());
    if (state === "half" || state === "ready") scene.append(shape("scene-wish"));
    return scene;
  }
  if (kind === "egg") {
    if (state !== "hatched") scene.append(art("egg", "scene-egg"));
    if (state === "hatched") {
      scene.append(traveler());
      if (effect === "hatch") scene.append(shape("scene-egg-shell scene-egg-shell-left", art("egg", "shell-art")),
        shape("scene-egg-shell scene-egg-shell-right", art("egg", "shell-art")), shape("scene-glints"));
    }
    return scene;
  }

  scene.append(shape("scene-route"));
  for (const location of locations) {
    const marker = shape("scene-marker");
    marker.dataset.landmark = location;
    scene.append(marker);
  }
  scene.append(traveler());
  if (effect === "settle") scene.append(shape("scene-glints"));
  if (tempting) scene.append(character("weasel"));
  return scene;
}

export function storyStop(run) {
  if (!run?.nextChoice) return run ? "end" : "start";
  if (run.timeline.some(({ choiceId }) => choiceId)) return "choice";
  return run.timeline.some(({ required }) => required) ? "bills" : "start";
}

export function storyMotion(previous, next, changedBranch = false) {
  const from = storyStop(previous);
  const stop = storyStop(next);
  if (!next || next.cardId === "F03") return { from, stop };
  if (changedBranch) return { from, stop, effect: "rewind" };
  if (next.cardId === "L01") {
    if (next.selections.egg !== previous?.selections.egg) {
      return { from, stop, effect: next.selections.egg === "hatch" ? "hatch" : "egg" };
    }
    if (!previous) return { from, stop, effect: "egg" };
  }
  if (next.status === "settled" && previous?.status === "playing") return { from, stop, effect: "settle" };
  return { from, stop, effect: "travel" };
}
