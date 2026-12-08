import { createHash, randomUUID } from "node:crypto";
import { check } from "./error.mjs";
import { readBody } from "./http.mjs";
import { applyRitual, modelContext, newRitual, visibleCount } from "../ritual-game.mjs";
import { ritualCatalog } from "../ritual-catalog.mjs";

const stateNamespace = "ritual-state";
const messagesNamespace = "ritual-requests";
const cookieName = "chicken_egg_orca_ritual";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

function knownOwner({ request, actor }, load) {
  if (actor) return "account:" + actor;
  const supplied = (request.headers.cookie ?? "").split(";").map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  if (/^[0-9a-f]{64}$/u.test(supplied ?? "")) {
    const owner = "guest:" + hash(supplied);
    if (load(owner)) return owner;
  }
  return null;
}

function localRequest(request) {
  const host = (request.headers.host ?? "").replace(/:\d{1,5}$/u, "").replace(/^\[(::1)\]$/u, "$1").toLowerCase();
  return ["localhost", "127.0.0.1", "::1"].includes(host) &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress);
}

export function clearRitualHistory(store, owner, { memoriesOnly = false } = {}) {
  const game = store.get(stateNamespace, owner, "active");
  if (!game) return null;
  game.profile = [];
  game.revision++;
  if (!memoriesOnly) {
    game.reviews = [];
    game.plans = [];
    game.vision = null;
    game.intent = null;
    game.active = null;
    game.proposals = null;
    game.modelReceipt = null;
    if (!game.wallet) {
      const fresh = newRitual(game.id);
      fresh.revision = game.revision;
      store.clear("ritual-model", owner);
      return store.put(stateNamespace, owner, "active", fresh);
    }
    game.intro = null;
    game.dialogue = [];
    game.phase = "market";
    game.decisions = game.decisions.map(({ summary, reviewCondition, ...choice }) =>
      reviewCondition ? { ...choice, label: "延后再看" } : choice);
    game.receipts = game.receipts.map(({ reviewCondition, ...receipt }) =>
      reviewCondition ? { ...receipt, label: "延后再看" } : receipt);
    store.clear("ritual-model", owner);
  }
  return store.put(stateNamespace, owner, "active", game);
}

export function ritualGameRoutes({ store, model, secure = false, clock = () => new Date() }) {
  const path = /^\/v1\/game\/ritual$/u;
  const message = /^\/v1\/game\/ritual\/messages$/u;
  const privacy = /^\/v1\/game\/ritual\/history$/u;
  const ongoing = new Map();

  const snapshot = (request, game, extra = {}) => ({ game, catalog: ritualCatalog, modelAvailable: model.enabled && localRequest(request), ...extra });
  const load = (owner) => store.get(stateNamespace, owner, "active");
  const requireGame = (game, id) => check(game?.id === id && game, 409, "journey_changed", "页面已经切换到另一局，请先读回当前进度");

  function activeOwner(ports) {
    const owner = knownOwner(ports, load);
    check(owner && load(owner), 401, "journey_session_required", "请先开始一局模拟演练");
    return owner;
  }

  async function turn(ports) {
    const owner = activeOwner(ports);
    const { runId, version, messageId, text: submitted, proposalId, allowModel } = await readBody(ports.request, 5000);
    check(typeof runId === "string" && typeof messageId === "string" && validId.test(runId) && validId.test(messageId) &&
      Number.isSafeInteger(version) && version >= 0 && (proposalId == null || typeof proposalId === "string" && /^\d{1,12}$/u.test(proposalId)),
    422, "invalid_message_request", "这条对话缺少回合编号，请读回后再试");
    const text = typeof submitted === "string" ? submitted.trim() : "";
    check(text && visibleCount(text) <= 500, 422, "invalid_message_text", "请发 1 到 500 字。较长的内容可以分几条说");
    const fingerprint = hash(JSON.stringify({ text, proposalId, runId, version }));
    const current = load(owner);
    requireGame(current, runId);
    const previous = store.get(messagesNamespace, owner, messageId);
    if (previous) {
      check(previous.fingerprint === fingerprint, 409, "message_id_used", "这条操作编号已用于另一条消息");
      return snapshot(ports.request, current, { replay: true, turnReceipt: previous.receipt ?? null });
    }
    check(current.revision === version, 409, "journey_advanced", "另一个窗口已推进这局，请先读回当前进度");
    const pending = ongoing.get(owner);
    if (pending) {
      if (pending.id === messageId && pending.fingerprint === fingerprint) return pending.result;
      check(false, 409, "journey_busy", "先等上一条对话读回，再发送新的消息");
    }
    const result = (async () => {
      const context = model.enabled && localRequest(ports.request) && allowModel === true ? modelContext(current, text) : null;
      const semantic = context ? await model.interpret(owner, messageId, context) : null;
      return store.transaction(() => {
        const latest = load(owner);
        requireGame(latest, runId);
        const prior = store.get(messagesNamespace, owner, messageId);
        if (prior) {
          check(prior.fingerprint === fingerprint, 409, "message_id_used", "这条操作编号已用于另一条消息");
          return snapshot(ports.request, latest, { replay: true, turnReceipt: prior.receipt ?? null });
        }
        check(latest.revision === version, 409, "journey_advanced", "另一个窗口已推进这局，请先读回当前进度");
        applyRitual(latest, text, proposalId, clock().valueOf(), semantic);
        const modelReceipt = semantic?.receipt ? { ...semantic.receipt, status: semantic.status } : null;
        if (modelReceipt) latest.dialogue.at(-1).modelReceipt = modelReceipt;
        const receipt = latest.dialogue.at(-1).receiptId;
        store.put(stateNamespace, owner, "active", latest);
        store.put(messagesNamespace, owner, messageId, { fingerprint, receipt });
        return snapshot(ports.request, latest, { turnReceipt: receipt ?? null });
      });
    })();
    ongoing.set(owner, { id: messageId, fingerprint, result });
    try { return await result; }
    finally { ongoing.delete(owner); }
  }

  return [
    { method: "GET", path, public: true, run(ports) {
      const owner = knownOwner(ports, load);
      const game = (owner && load(owner)) || null;
      return game ? snapshot(ports.request, game) : { game: null, catalog: [], modelAvailable: false };
    } },
    { method: "POST", path, public: true, run(ports) {
      const startId = ports.key().toLowerCase();
      check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(startId),
        422, "invalid_start_id", "请重新生成本轮开局编号后重试");
      const existing = knownOwner(ports, load);
      // Replaying the private random start ID returns the same guest session without storing the token.
      const token = existing ? null : hash("chicken-egg-orca-ritual-start:" + startId);
      const owner = existing || "guest:" + hash(token);
      const game = load(owner) ?? store.transaction(() => load(owner) ??
        store.put(stateNamespace, owner, "active", newRitual(randomUUID())));
      if (token) {
        ports.response.setHeader("Set-Cookie", cookieName + "=" + token +
          "; HttpOnly; SameSite=Strict; Path=/v1/game/ritual; Max-Age=31536000" + (secure ? "; Secure" : ""));
      }
      return snapshot(ports.request, game);
    } },
    { method: "POST", path: message, public: true, run: turn },
    { method: "DELETE", path: privacy, public: true, run(ports) {
      const owner = activeOwner(ports);
      check(!ongoing.has(owner), 409, "journey_busy", "请等当前对话完成后再清除");
      return store.transaction(() => {
        const game = load(owner);
        check(game && ports.request.headers["x-ritual-run"] === game.id, 409, "journey_changed", "请先读回当前进度");
        check(game.wallet, 409, "journey_not_funded", "请先完成或退出入场对话");
        return snapshot(ports.request, clearRitualHistory(store, owner));
      });
    } },
  ];
}
