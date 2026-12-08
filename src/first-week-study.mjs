import { businessDay } from "./first-week.mjs";

export const STUDY_KEY = "chicken-egg.h5-first-week.study.v1";
const allowed = {
  opened: { fresh: [true, false], day: "number" },
  offer_ready: { slot: "number", affordable: [true, false] },
  choice: { slot: "number", action: ["buy", "skip", "affordable-next", "close"] },
  feedback: { action: ["buy", "skip", "affordable-next", "close"] },
  reward_visible: { milestone: ["first", "third"] },
  growth: { part: ["grass-nest", "wood-sign"] },
  growth_visible: { part: ["grass-nest", "wood-sign"] },
  task_visible: { task: ["breakfast", "group-buy", "atlas"] },
  task_done: { task: ["breakfast", "group-buy", "atlas"] },
  comparison: {},
  return_action: { day: "number" },
  hidden: {},
  resumed: {},
  ad_option_shown: {},
  ad_option_selected: { answer: ["video", "decline", "stories"] },
};
const maxRows = 4000;
const secureId = () => globalThis.crypto.randomUUID();
const defaultClock = () => new Date();
const defaultTimer = () => performance.now();

function validFields(type, detail) {
  if (!Object.hasOwn(allowed, type) || !detail || Object.getPrototypeOf(detail) !== Object.prototype) return false;
  const fields = Object.entries(allowed[type]);
  return Object.keys(detail).length === fields.length && fields.every(([key, options]) => Object.hasOwn(detail, key) &&
    (options === "number" ? Number.isSafeInteger(detail[key]) && detail[key] >= 0 && detail[key] <= 100000 : options.includes(detail[key])));
}

export function createWeekStudy({ storage, id = secureId, clock = defaultClock, timer = defaultTimer } = {}) {
  const sessionId = id();
  const seen = new Set();
  let started = timer();
  function read() {
    try {
      const data = JSON.parse(storage?.getItem(STUDY_KEY) ?? "null");
      if (data?.version === 1 && typeof data.participant === "string" && Array.isArray(data.events) &&
          data.events.length <= maxRows && data.events.every((event) => validFields(event.type, event.detail))) return data;
    } catch { /* Leave the stored record available for explicit withdrawal. */ }
    return null;
  }
  function write(data) {
    if (!storage) return false;
    try { storage.setItem(STUDY_KEY, JSON.stringify(data)); return true; }
    catch { return false; }
  }
  function enable() {
    if (read()) return true;
    started = timer();
    seen.clear();
    return write({ version: 1, participant: id(), consentDay: businessDay(clock()), events: [] });
  }
  function revoke() {
    try {
      storage?.removeItem(STUDY_KEY);
      seen.clear();
      return Boolean(storage);
    } catch { return false; }
  }
  function record(type, detail = {}, { runId = null, once = null } = {}) {
    if (!validFields(type, detail)) throw new TypeError("事件字段不在试玩记录范围内");
    const sessionKey = once && JSON.stringify([type, once]);
    if (sessionKey && seen.has(sessionKey)) return false;
    const data = read();
    if (!data || data.events.length >= maxRows) return false;
    const recordDate = businessDay(clock());
    const last = data.events.at(-1);
    const date = last?.date > recordDate ? last.date : recordDate;
    const event = { id: id(), sessionId, runId, seq: (last?.seq ?? 0) + 1,
      elapsedMs: Math.max(0, Math.floor(timer() - started)), date, type, detail: { ...detail } };
    if (!write({ ...data, events: [...data.events, event] })) return false;
    if (sessionKey) seen.add(sessionKey);
    return true;
  }
  function answered() {
    const data = read();
    const today = businessDay(clock());
    return data?.events.some((event) => event.type === "ad_option_selected" && event.date >= today) ?? false;
  }
  return { read, enable, revoke, record, answered };
}
