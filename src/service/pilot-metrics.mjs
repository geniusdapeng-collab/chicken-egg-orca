import { createHash, createHmac, randomBytes } from "node:crypto";
import { businessDate, check, localDay } from "./error.mjs";

export const PILOT_GOALS = Object.freeze({
  weekFourActionRate: 0.5, activationMedianMs: 180_000, confirmationMedianMs: 10_000,
  confirmationImprovement: 0.4, reconciliationImprovement: 0.5,
  lowBalanceMinimumEpisodes: 30, precision: 0.8, recall: 0.7, medianLeadDays: 2, falsePositivesPerHouseholdWeek: 0.5,
});
const releaseStops = [
  "duplicated_posting", "duplicated_reward", "unauthorized_display", "role_advertising",
  "care_forced_debate", "care_forced_wait", "care_forced_approval", "child_data_sent_outside",
];
const funnel = ["sim_started", "sim_settled", "sim_replayed", "bridge_confirmed", "decision_reviewed"];
const simulationEvents = new Set(funnel.slice(0, 3));
const observedEvents = new Set([...simulationEvents, "bridge_previewed", "bridge_abandoned", "direct_ledger"]);
const trustedEvents = new Set(["bridge_confirmed", "decision_reviewed", "direct_plan"]);
const tracks = ["young", "family", "mixed"];
const parentChoices = ["original", "more-costly", "less-costly", "delay", "decline"];
const parentPressure = ["more-confident", "unchanged", "more-pressure", "skip"];
const routeOf = (name) => name.startsWith("sim_") ? "simulation" : "real";
const scopePurpose = "report";
const dates = (value, by) => new Date(new Date(value).valueOf() + by * 86_400_000).toISOString().slice(0, 10);
const span = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const digestOf = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const keyPattern = /^[A-Za-z0-9:_-]{8,110}$/;
const opaque = (value) => typeof value === "string" && keyPattern.test(value);
const subset = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const ratio = (a, b) => b ? a / b : null;
const integer = (value) => Number.isSafeInteger(value);
const nearestRank = (sorted, p) => sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null;
const median = (sorted) => sorted.length ?
  (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2 : null;

function halfOpenReview(start, cutoff, review) {
  return dates(start, 7) <= cutoff && review && review >= start && review <= dates(start, 7);
}

function episode(dayList) {
  const grouped = [];
  for (const day of [...new Set(dayList)].sort()) {
    const previous = grouped.at(-1);
    if (previous && dates(previous.last, 1) === day) previous.last = day;
    else grouped.push({ first: day, last: day });
  }
  return grouped;
}

function timeSort(a, b) {
  return a.at.localeCompare(b.at) || a.sequence - b.sequence;
}

function funnelTotals(events, subjectFor) {
  const players = new Map();
  for (const event of events) {
    const subject = subjectFor(event);
    if (!subject) continue;
    if (!players.has(subject)) players.set(subject, []);
    players.get(subject).push(event);
  }
  const steps = Object.fromEntries(funnel.map((step) => [step, 0]));
  const observedSides = ["bridge_previewed", "bridge_abandoned", "direct_ledger", "direct_plan"];
  const sideNames = [...observedSides, "bridge_without_replay", "simulation_saves"];
  const sides = Object.fromEntries(sideNames.map((step) => [step, 0]));
  for (const rows of players.values()) {
    rows.sort(timeSort);
    let stage = 0;
    const values = new Set(rows.map(({ name }) => name));
    const simulations = new Set();
    let passedReplay = false;
    let bridgeWithoutReplay = false;
    for (const { name, object } of rows) {
      if (name === "sim_started" && object) simulations.add(object);
      if (name === "sim_replayed") passedReplay = true;
      if (name === "bridge_confirmed" && !passedReplay) bridgeWithoutReplay = true;
      if (name === funnel[stage]) {
        steps[name]++;
        stage++;
      }
    }
    for (const key of observedSides) sides[key] += Number(values.has(key));
    sides.bridge_without_replay += Number(bridgeWithoutReplay);
    sides.simulation_saves += simulations.size;
  }
  return {
    subjects: players.size, flow: funnel.map((step, index) => ({
      step, subjects: steps[step],
      previousDenominator: index === 0 ? null : steps[funnel[index - 1]],
      relativeRate: index === 0 ? null : ratio(steps[step], steps[funnel[index - 1]]),
      fromStartRate: ratio(steps[step], steps[funnel[0]]),
    })), sideFlows: sides,
  };
}

function observationTotals(households, decisions, cutoff) {
  const cutoffByWeek = [];
  for (let week = 1; week <= 4; week++) {
    let eligible = 0;
    let completed = 0;
    let due = 0;
    let notYetObserved = 0;
    for (const record of households) {
      if (!record.activatedOn || record.enrolledOn > cutoff) continue;
      const start = dates(record.enrolledOn, (week - 1) * 7);
      const end = dates(start, 6);
      if (record.activatedOn > end) continue;
      if (end > cutoff) { notYetObserved++; continue; }
      eligible++;
      const current = decisions.filter((row) => row.household === record.id && row.due >= start && row.due <= end);
      due += current.length;
      if (current.some((row) => row.proofOn && row.proofOn >= record.activatedOn && row.proofOn <= row.due)) completed++;
    }
    cutoffByWeek.push({ week, eligible, completed, due, notYetObserved, completionRate: ratio(completed, eligible) });
  }
  const enrolled = households.filter((row) => row.enrolledOn <= cutoff);
  const activated = enrolled.filter(({ activatedOn }) => activatedOn && activatedOn <= cutoff).length;
  const withFinishedReviewWindow = decisions.filter(({ due }) => dates(due, 7) <= cutoff);
  const reviewed = withFinishedReviewWindow.filter(({ due, reviewedOn }) => halfOpenReview(due, cutoff, reviewedOn));
  const lateEvidence = decisions.filter(({ due, sawLateEvidence }) => due <= cutoff && sawLateEvidence).length;
  return {
    enrolled: enrolled.length, activated, unactivated: enrolled.length - activated,
    routes: Object.fromEntries(tracks.map((track) => [track, enrolled.filter(({ route }) => route === track).length])),
    weeks: cutoffByWeek, weekFour: cutoffByWeek[3],
    reviews: { eligible: withFinishedReviewWindow.length, inSevenDays: reviewed.length,
      rate: ratio(reviewed.length, withFinishedReviewWindow.length) }, lateEvidence,
  };
}

function familyAutonomy(rows, cutoff, minimumCell) {
  const completedWindows = rows.filter(({ due }) => dates(due, 7) <= cutoff);
  const classified = parentChoices.map((choice) => {
    const cohort = completedWindows.filter((row) => row.choice === choice);
    const reviewed = cohort.filter(({ due, reviewedOn }) => halfOpenReview(due, cutoff, reviewedOn)).length;
    return { choice, due: cohort.length, reviewed, rate: ratio(reviewed, cohort.length) };
  });
  const rare = classified.filter(({ due }) => due < minimumCell);
  const groupRare = {
    choice: "other", due: rare.reduce((a, row) => a + row.due, 0), reviewed: rare.reduce((a, row) => a + row.reviewed, 0),
  };
  const pressure = Object.fromEntries(parentPressure.map((key) => {
    const number = completedWindows.filter((row) => row.pressure === key).length;
    return [key, number >= minimumCell || number === 0 ? number : null];
  }));
  return { observed: completedWindows.length, choices: [
    ...classified.filter(({ due }) => due >= minimumCell),
    ...(groupRare.due >= minimumCell ? [{ ...groupRare, rate: ratio(groupRare.reviewed, groupRare.due) }] : []),
  ], pressure };
}

function performance(rows) {
  const cohorts = new Map();
  for (const row of rows) {
    const key = [row.task, row.system, row.complexity].join("/");
    if (!cohorts.has(key)) cohorts.set(key, []);
    cohorts.get(key).push(row);
  }
  return [...cohorts].map(([key, group]) => {
    const successful = group.filter(({ outcome }) => outcome === "success");
    const sorted = successful.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
    return {
      group: key, sample: group.length, comparable: successful.filter(({ qualityMatched }) => qualityMatched).length,
      comparisonMedianMs: median(successful.filter(({ qualityMatched }) => qualityMatched).map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b)),
      success: successful.length, failed: group.filter(({ outcome }) => outcome === "failed").length,
      abandoned: group.filter(({ outcome }) => outcome === "abandoned").length,
      medianMs: median(sorted), p95Ms: nearestRank(sorted, 0.95),
    };
  });
}

function matchRisk(predictionRows, observationRows, tolerance, cutoff, minimumEpisodes) {
  const pairs = new Map();
  for (const row of [...predictionRows, ...observationRows]) {
    if (!pairs.has(row.scope)) pairs.set(row.scope, { forecasts: [], observed: new Map(), household: row.household });
    const item = pairs.get(row.scope);
    if (row.type === "forecast") item.forecasts.push(row);
    else item.observed.set(row.day, row.low);
  }
  let actualCount = 0;
  let alertCount = 0;
  let hits = 0;
  const leads = [];
  const householdWeeks = new Set();
  for (const { forecasts, observed, household } of pairs.values()) {
    const actual = episode([...observed].filter(([day, low]) => day <= cutoff && low === true).map(([day]) => day))
      .filter(({ first, last }) => observed.get(dates(first, -1)) === false && observed.get(dates(last, 1)) === false);
    actualCount += actual.length;
    const verifiedWeeks = new Map();
    for (const [day, low] of observed) {
      if (day > cutoff || low === null) continue;
      const week = dates(day, -((new Date(day).getUTCDay() + 6) % 7));
      verifiedWeeks.set(week, (verifiedWeeks.get(week) ?? 0) + 1);
    }
    for (const [week, count] of verifiedWeeks) if (count === 7) householdWeeks.add(household + ":" + week);
    const emitted = [];
    for (const row of forecasts.sort((a, b) => a.day.localeCompare(b.day))) {
      for (const alert of row.alerts) {
        const first = dates(alert.first, -tolerance);
        const last = dates(alert.last, tolerance + 1);
        if (last > cutoff) continue;
        let covered = true;
        for (let day = first; day <= last; day = dates(day, 1)) {
          if (!observed.has(day) || observed.get(day) === null) { covered = false; break; }
        }
        if (!covered || emitted.some((saved) => saved.first <= dates(alert.last, 1) && alert.first <= dates(saved.last, 1))) continue;
        emitted.push({ ...alert, issuedOn: row.day });
      }
    }
    alertCount += emitted.length;
    const claimed = new Set();
    for (const alert of emitted) {
      const index = actual.findIndex(({ first, last }, i) =>
        !claimed.has(i) && alert.issuedOn <= first && first <= dates(alert.last, tolerance) && dates(last, tolerance) >= alert.first);
      if (index >= 0) {
        hits++;
        claimed.add(index);
        leads.push(span(alert.issuedOn, actual[index].first));
      }
    }
  }
  const readyToEvaluate = actualCount >= minimumEpisodes;
  const raw = {
    actualEpisodes: actualCount, verifiedAlerts: alertCount, matched: hits,
    precision: ratio(hits, alertCount), recall: ratio(hits, actualCount),
    medianLeadDays: median(leads.sort((a,b) => a - b)),
    applicableHouseholdWeeks: householdWeeks.size,
    falsePositivesPerHouseholdWeek: ratio(alertCount - hits, householdWeeks.size),
  };
  return {
    ...raw, readyToEvaluate, qualifiesForExpansion: readyToEvaluate &&
      raw.precision !== null && raw.precision >= PILOT_GOALS.precision &&
      raw.recall !== null && raw.recall >= PILOT_GOALS.recall &&
      raw.medianLeadDays !== null && raw.medianLeadDays >= PILOT_GOALS.medianLeadDays &&
      raw.falsePositivesPerHouseholdWeek !== null && raw.falsePositivesPerHouseholdWeek <= PILOT_GOALS.falsePositivesPerHouseholdWeek,
  };
}

export function createPilotMetrics({
  store, finance, clock = () => new Date(), analystActors = [], pseudonymKey,
  minimumCell = 5, cohort = "p0", tolerances = { days: 14, match: 1, floorMinor: 0 },
} = {}) {
  check(typeof cohort === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(cohort) && integer(minimumCell) && minimumCell >= 5,
    422, "invalid_pilot_config", "试点配置无效");
  check(pseudonymKey === undefined || (typeof pseudonymKey === "string" && pseudonymKey.length >= 16),
    422, "invalid_pilot_config", "观察批次需要有效的保护密钥");
  check(Array.isArray(analystActors) && integer(tolerances?.days) && tolerances.days >= 7 && tolerances.days <= 30 &&
    integer(tolerances.match) && tolerances.match >= 0 && tolerances.match <= 3 &&
    integer(tolerances.floorMinor) && tolerances.floorMinor >= 0, 422, "invalid_pilot_config", "观察窗或告警阈值无效");
  const analyst = new Set(analystActors);
  const config = { ...tolerances, minimumCell };
  const namespace = (name) => "pilot-" + cohort + "-" + name;
  const secret = store.transaction(() => {
    const ns = namespace("configuration");
    const policy = store.get(ns, "all", "risk-policy");
    check(!policy || policy.fingerprint === digestOf(config), 409, "pilot_policy_frozen", "请用独立批次评估新的告警口径");
    if (!policy) store.put(ns, "all", "risk-policy", { fingerprint: digestOf(config) });
    const fingerprint = pseudonymKey ? digestOf(pseudonymKey) : null;
    const saved = store.get(ns, "all", "pseudonym-config");
    if (saved) {
      check(saved.fingerprint === fingerprint, 409,
        "pilot_key_frozen", "观察批次的保护密钥已经固定");
      return pseudonymKey ?? saved.localKey;
    }
    const localKey = pseudonymKey ? null : randomBytes(32).toString("base64url");
    store.put(ns, "all", "pseudonym-config", { fingerprint, localKey });
    return pseudonymKey ?? localKey;
  });
  const hash = (...parts) => createHmac("sha256", secret).update(JSON.stringify([cohort, ...parts])).digest("hex");
  const userKey = (actor) => hash("person", actor);
  const anonKey = (token) => hash("device", token);
  const houseKey = (id) => hash("household", id);
  const dayNow = () => localDay(clock());
  const read = (name, owner, id) => store.get(namespace(name), owner, id);
  const put = (name, owner, id, data) => store.put(namespace(name), owner, id, data);
  const list = (name, owner = "all") => store.list(namespace(name), owner);
  const allowed = (actor) => read("consents", "all", userKey(actor))?.active === true;
  const ownerView = (actor) => finance.dashboard(actor, { purpose: scopePurpose });
  const facts = (actor) => {
    const data = ownerView(actor);
    return { household: houseKey(data.household.id), administrator: data.member.role === "owner" && !data.member.removedAt, data };
  };
  const device = (token) => {
    check(typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token), 401, "invalid_pilot_device", "请先同意演练观察");
    const key = anonKey(token);
    const record = read("devices", "all", key);
    check(record?.active, 401, "invalid_pilot_device", "这台设备未启用演练观察");
    return record;
  };
  const cutoffDate = (raw) => {
    const date = businessDate(raw ?? dates(dayNow(), -1), "观察截止日");
    check(date < dayNow(), 422, "observation_not_complete", "只统计已完整经过的业务日");
    return date;
  };
  const afterConsent = (actor) => check(allowed(actor), 403, "pilot_consent_needed", "试点观察需要额外同意");
  const enrollRecord = (actor) => {
    if (!allowed(actor)) return null;
    const view = facts(actor);
    const row = read("households", "all", view.household);
    return row?.active && !view.data.member.removedAt ? { ...view, record: row } : null;
  };

  function event(subject, payload, permittedNames, trusted = false) {
    check(subset(payload, ["name", "eventId", "objectId", "route", "stage", "rulesVersion"]) &&
      permittedNames.has(payload.name) && opaque(payload.eventId) && tracks.includes(payload.route ?? "mixed") &&
      (payload.objectId == null || opaque(payload.objectId)) &&
      ["shown", "accepted", "completed"].includes(payload.stage ?? "completed") &&
      (payload.rulesVersion === undefined || (typeof payload.rulesVersion === "string" && /^(?:v)?[0-9]{1,4}(?:\.[0-9]{1,4}){0,2}$/.test(payload.rulesVersion))),
      422, "pilot_invalid_event", "只接受试点白名单中的行为类别和不透明编号");
    const id = hash("event", payload.eventId);
    const marker = {
      name: payload.name, world: routeOf(payload.name), stage: payload.stage ?? "completed",
      route: payload.route ?? "mixed", object: payload.objectId ? hash("object", payload.objectId) : null,
      rulesVersion: payload.rulesVersion ?? "1", source: trusted ? "canonical" : "orientation",
    };
    return store.transaction(() => {
      const previous = read("events", subject, id);
      check(!previous || previous.fingerprint === digestOf(marker), 409, "pilot_conflicting_event", "同一行为编号不能用于其他用途");
      if (!previous) {
        const sequence = (read("configuration", "all", "event-order")?.sequence ?? 0) + 1;
        put("configuration", "all", "event-order", { sequence });
        put("events", subject, id, {
          ...marker, subject, at: clock().toISOString(), day: dayNow(), sequence, fingerprint: digestOf(marker),
        });
      }
      return { accepted: true, replayed: Boolean(previous) };
    });
  }

  function activate(actor, forecast) {
    const enrolled = enrollRecord(actor);
    if (!enrolled || enrolled.record.activatedOn) return { counted: false };
    // Read the opening and its two confirmed scheduled facts from the ledger, even when a browser
    // just happened to run a good-looking hypothetical scenario.
    const today = dayNow();
    const end = dates(today, 13);
    const canonical = finance.forecast(actor, { startDate: today, days: 14, purpose: scopePurpose });
    const { plans } = enrolled.data;
    const upcoming = plans.filter((plan) => !plan.shared && plan.date >= today && plan.date <= end &&
      plan.certainty === "confirmed" && plan.status === "scheduled");
    const oneIncome = upcoming.some(({ kind, amountMinor }) => kind === "income" && integer(amountMinor) && amountMinor >= 0);
    const oneBill = upcoming.some(({ kind, mandatory, amountMinor }) => kind === "expense" && mandatory === true && integer(amountMinor) && amountMinor > 0);
    if ((forecast && (forecast.coverage?.source !== "ledger" || forecast.days !== 14)) ||
        canonical.coverage?.source !== "ledger" || !canonical.coverage.complete ||
        !integer(canonical.baseline.openingMinor) || !oneIncome || !oneBill) return { counted: false };
    return store.transaction(() => {
      const old = read("households", "all", enrolled.household);
      if (!allowed(actor) || !old?.active || old.activatedOn) return { counted: false };
      put("households", "all", enrolled.household, { ...old, activatedOn: today });
      return { counted: true };
    });
  }

  function observeDecision(actor, planId) {
    const enrolled = enrollRecord(actor);
    if (!enrolled) return { counted: false };
    const plan = enrolled.data.plans.find(({ id }) => id === planId);
    if (!plan || plan.shared || plan.kind !== "expense" || plan.certainty !== "confirmed") return { counted: false };
    const receipts = (plan.actualReceiptIds ?? []).map((receiptId) => finance.getTransaction(actor, { receiptId }))
      .filter((row) => row.kind === "expense" && integer(row.amountMinor) && row.amountMinor > 0)
      .map((row) => ({ amountMinor: row.amountMinor, on: [row.date, localDay(new Date(row.recordedAt))].sort().at(-1) }))
      .sort((a, b) => a.on.localeCompare(b.on));
    const needed = plan.amountMinor ?? 1;
    const gross = receipts.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n);
    const net = integer(plan.paidMinor) ? BigInt(plan.paidMinor) : 0n;
    // Deduct corrections conservatively from the earliest possible payment. The ledger supplies
    // the net settled amount, so an early gross payment cannot mask a late replacement payment.
    let paid = net < gross ? net - gross : 0n;
    let proofOn = null;
    if ((plan.paidMinor ?? 0) >= needed) {
      for (const row of receipts) {
        paid += BigInt(row.amountMinor);
        if (paid >= BigInt(needed)) { proofOn = row.on; break; }
      }
    }
    const id = hash("decision", plan.id);
    const reviewedOn = plan.review ? businessDate(plan.review.reviewedOn) : null;
    const evidence = { id, household: enrolled.household, subject: userKey(actor),
      due: businessDate(plan.date), proofOn, reviewedOn, sawLateEvidence: Boolean(proofOn && proofOn > plan.date),
      version: plan.version };
    return store.transaction(() => {
      if (!allowed(actor) || !read("households", "all", enrolled.household)?.active) return { counted: false };
      const existing = read("decisions", "all", id);
      if (existing?.version > evidence.version || (existing && digestOf(existing) === digestOf(evidence))) return { counted: false };
      put("decisions", "all", id, evidence);
      return { counted: true };
    });
  }

  function riskScope(actor, accountIds, freeze = false) {
    const state = enrollRecord(actor);
    check(state, 403, "pilot_consent_needed", "尚未加入本轮试点");
    check(Array.isArray(accountIds) && accountIds.length >= 1 && accountIds.length <= 8 &&
      accountIds.every(opaque) && new Set(accountIds).size === accountIds.length,
      422, "invalid_pilot_risk_scope", "请选择当前有授权的账户范围");
    const access = finance.getBalances(actor, { accountIds, purpose: scopePurpose });
    check(access.accounts.length === accountIds.length && access.accounts.every(({ id, currency, kind }) =>
      accountIds.includes(id) && currency === "CNY" && kind === "cash"), 403, "invalid_pilot_risk_scope", "账户范围授权已变化");
    const accounts = accountIds.toSorted();
    const scope = hash("risk", state.household, accounts);
    return store.transaction(() => {
      check(allowed(actor) && read("households", "all", state.household)?.active,
        403, "pilot_consent_needed", "试点观察需要额外同意");
      const previous = read("risk-scope", "all", state.household);
      check(!previous || previous.scope === scope, 409, "pilot_scope_frozen", "本轮观察的账户范围已固定");
      const frozenOn = previous?.frozenOn ?? dayNow();
      if (!previous) {
        check(freeze, 409, "pilot_scope_not_frozen", "先按已授权账户保存首次低余额观察范围");
        check(state.administrator, 403, "pilot_owner_only", "须由当前家庭管理员确定观察范围");
        put("risk-scope", "all", state.household, { scope, frozenOn });
      }
      return { household: state.household, accounts, scope, frozenOn };
    });
  }

  return {
    status(actor) { return { deviceLinkAllowed: true, metricsConsent: allowed(actor), goals: PILOT_GOALS }; },
    consent(actor, enabled) {
      check(typeof enabled === "boolean", 422, "invalid_pilot_consent", "试点同意必须明确选择");
      const id = userKey(actor);
      return store.transaction(() => {
        put("consents", "all", id, { active: enabled });
        if (!enabled) {
          store.clear(namespace("events"), id);
          for (const item of list("devices")) {
            if (item.actor === id) put("devices", "all", item.id, { ...item, actor: null, linkedThrough: null });
          }
          for (const record of list("households")) {
            if (record.owner === id) {
              store.remove(namespace("households"), "all", record.id);
              store.remove(namespace("risk-scope"), "all", record.id);
              for (const name of ["decisions", "risk-forecast", "risk-realized", "duration", "incident", "parent-outcomes"]) {
                for (const row of list(name)) if (row.household === record.id) store.remove(namespace(name), "all", row.id);
              }
            }
          }
          for (const name of ["decisions", "risk-forecast", "risk-realized", "duration", "incident", "parent-outcomes"]) {
            for (const item of list(name)) if (item.subject === id) store.remove(namespace(name), "all", item.id);
          }
        }
        return { metricsConsent: enabled };
      });
    },
    consentDevice() {
      const token = randomBytes(32).toString("base64url");
      const id = anonKey(token);
      put("devices", "all", id, { id, active: true, actor: null, linkedThrough: null });
      return { token, active: true };
    },
    revokeDevice(token) {
      return store.transaction(() => {
        const row = device(token);
        store.clear(namespace("events"), row.id);
        store.remove(namespace("devices"), "all", row.id);
        return { active: false };
      });
    },
    linkDevice(actor, token) {
      afterConsent(actor);
      const current = userKey(actor);
      return store.transaction(() => {
        afterConsent(actor);
        const row = device(token);
        check(!row.actor || row.actor === current, 409, "linked_pilot_device", "该设备已主动关联其他观察主体");
        if (!row.actor) {
          const linkedThrough = read("configuration", "all", "event-order")?.sequence ?? 0;
          put("devices", "all", row.id, { ...row, actor: current, linkedThrough });
        }
        return { linked: true };
      });
    },
    enroll(actor, route) {
      afterConsent(actor);
      const status = facts(actor);
      check(status.administrator, 403, "pilot_owner_only", "须由当前家庭管理员自愿入组");
      check(tracks.includes(route), 422, "invalid_pilot_route", "请选择实际招募路线");
      return store.transaction(() => {
        afterConsent(actor);
        const previous = read("households", "all", status.household);
        check(!previous || previous.owner === userKey(actor), 403, "pilot_owner_only", "此家庭已有入组记录");
        const current = previous ?? { id: status.household, owner: userKey(actor), active: true,
          enrolledOn: dayNow(), route, activatedOn: null };
        if (!previous) put("households", "all", status.household, current);
        return { enrolledOn: current.enrolledOn, route: current.route, activatedOn: current.activatedOn };
      });
    },
    recordClient(actor, payload) {
      return store.transaction(() => {
        afterConsent(actor);
        return event(userKey(actor), payload, observedEvents);
      });
    },
    recordDevice(token, payload) {
      return store.transaction(() => event(device(token).id, payload, simulationEvents));
    },
    recordTrusted(actor, payload) {
      return store.transaction(() => allowed(actor) ? event(userKey(actor), payload, trustedEvents, true) : { accepted: false });
    },
    observeCalendar: activate,
    observeDecision,
    observeDueDecisions(actor, input = {}) {
      if (!enrollRecord(actor)) return { checked: 0 };
      const from = businessDate(input.from ?? dates(dayNow(), -28));
      const to = businessDate(input.to ?? dates(dayNow(), 14));
      check(from <= to && span(from, to) <= 90, 422, "invalid_pilot_window", "每次只接受 91 个业务日");
      const { plans } = finance.listPlans(actor, { from, to, purpose: scopePurpose });
      let checked = 0;
      for (const plan of plans) if (observeDecision(actor, plan.id).counted) checked++;
      return { checked };
    },
    observeParent(actor, { planId, choice, pressure }) {
      const enrolled = enrollRecord(actor);
      check(enrolled, 403, "pilot_consent_needed", "尚未加入本轮试点");
      check(["family", "mixed"].includes(enrolled.record.route) && opaque(planId) &&
        parentChoices.includes(choice) && parentPressure.includes(pressure),
      422, "invalid_pilot_parent_observation", "只接受照护选择和本人自评类别");
      const plan = enrolled.data.plans.find(({ id }) => id === planId);
      check(plan && !plan.shared && plan.kind === "expense", 403, "invalid_pilot_parent_observation", "仅限本人的已保存决定");
      const due = businessDate(plan.date);
      check(dayNow() >= due, 422, "observation_not_complete", "等这件事到期，再记录实际选择");
      const id = hash("parent", plan.id);
      const review = plan.review;
      const row = { id, household: enrolled.household, subject: userKey(actor), due, choice, pressure,
        day: dayNow(), reviewedOn: review ? businessDate(review.reviewedOn) : null };
      return store.transaction(() => {
        afterConsent(actor);
        const previous = read("parent-outcomes", "all", id);
        if (!previous || digestOf(previous) !== digestOf(row)) put("parent-outcomes", "all", id, row);
        return { accepted: true, source: "self-selected" };
      });
    },
    forecastRisk(actor, accountIds) {
      const state = riskScope(actor, accountIds, true);
      const day = dayNow();
      const id = hash("forecast", state.scope, day);
      if (read("risk-forecast", "all", id)) return { accepted: true, replayed: true };
      const forecast = finance.forecast(actor, { accountIds: state.accounts, startDate: day, days: config.days,
        purpose: scopePurpose, floorMinor: config.floorMinor });
      const eligible = forecast.coverage?.complete === true && forecast.coverage.source === "ledger";
      const alerts = eligible ? episode(forecast.baseline.days.filter(({ floorGapMinor }) => floorGapMinor > 0).map(({ date }) => date)) : [];
      return store.transaction(() => {
        afterConsent(actor);
        check(read("households", "all", state.household)?.active, 403, "pilot_consent_needed", "尚未加入本轮试点");
        const previous = read("risk-forecast", "all", id);
        if (!previous) put("risk-forecast", "all", id, {
          id, type: "forecast", scope: state.scope, household: state.household, subject: userKey(actor), day, alerts, eligible,
        });
        return { accepted: true, replayed: Boolean(previous) };
      });
    },
    realizeRisk(actor, { accountIds, startOn, endOn }) {
      const last = cutoffDate(endOn);
      const start = businessDate(startOn);
      check(start <= last && span(start, last) <= 90, 422, "invalid_pilot_window", "每次只接受已完成的 91 个业务日");
      const state = riskScope(actor, accountIds);
      check(start >= dates(state.frozenOn, -1), 422, "invalid_pilot_window", "从账户范围固定前一日开始记录");
      const observations = [];
      for (let day = start; day <= last; day = dates(day, 1)) {
        const result = finance.getBalances(actor, { accountIds: state.accounts, purpose: scopePurpose, on: day });
        const verified = result.accounts.length === state.accounts.length && result.accounts.every(({ availableMinor }) => integer(availableMinor));
        // Compare verified same-scope closing facts. Absent an account balance never becomes zero.
        const low = verified ? result.totalAvailableMinor < config.floorMinor : null;
        observations.push({ id: hash("closing", state.scope, day), type: "realized", scope: state.scope,
          household: state.household, subject: userKey(actor), day, low: verified && integer(result.totalAvailableMinor) ? low : null });
      }
      return store.transaction(() => {
        afterConsent(actor);
        check(read("households", "all", state.household)?.active, 403, "pilot_consent_needed", "尚未加入本轮试点");
        let updated = 0;
        for (const row of observations) {
          const previous = read("risk-realized", "all", row.id);
          if (!previous || previous.low !== row.low) {
            put("risk-realized", "all", row.id, row);
            updated++;
          }
        }
        return { scannedDays: observations.length, updated };
      });
    },
    recordDuration(actor, value) {
      const state = enrollRecord(actor);
      if (!state) return { accepted: false };
      check(subset(value, ["id", "task", "system", "complexity", "outcome", "elapsedMs", "qualityMatched"]) && opaque(value.id) &&
        ["activation", "confirmation", "reconciliation", "return_after_gap", "weekly_backlog"].includes(value.task) &&
        ["previous", "candidate"].includes(value.system) && ["clear", "ambiguous"].includes(value.complexity) &&
        ["success", "failed", "abandoned"].includes(value.outcome) && integer(value.elapsedMs) &&
        value.elapsedMs >= 0 && value.elapsedMs <= 7 * 86_400_000 && typeof value.qualityMatched === "boolean",
        422, "invalid_pilot_measurement", "计时记录缺少同范围和结果字段");
      const { id: ref, ...details } = value;
      const id = hash("duration", actor, ref);
      return store.transaction(() => {
        afterConsent(actor);
        check(read("households", "all", state.household)?.active, 403, "pilot_consent_needed", "尚未加入本轮试点");
        const previous = read("duration", "all", id);
        check(!previous || previous.fingerprint === digestOf(details), 409, "pilot_conflicting_event", "计时编号已对应其他记录");
        if (!previous) put("duration", "all", id, { ...details, id, fingerprint: digestOf(details), household: state.household, subject: userKey(actor), day: dayNow() });
        return { accepted: true, replayed: Boolean(previous) };
      });
    },
    recordIncident(actor, name, ref) {
      const state = enrollRecord(actor);
      if (!state) return { accepted: false };
      check(releaseStops.includes(name) && opaque(ref), 422, "invalid_pilot_incident", "只接受规定的阻断事件类别");
      const id = hash("incident", name, state.household, ref);
      return store.transaction(() => {
        afterConsent(actor);
        check(read("households", "all", state.household)?.active, 403, "pilot_consent_needed", "尚未加入本轮试点");
        const previous = read("incident", "all", id);
        if (!previous) put("incident", "all", id, { name, id, household: state.household, subject: userKey(actor), day: dayNow() });
        return { accepted: true, replayed: Boolean(previous) };
      });
    },
    report(actor, options = {}) {
      check(analyst.has(actor), 403, "pilot_analyst_only", "试点汇总仅供获准评估人员");
      const cutoff = cutoffDate(options.cutoff);
      const households = list("households").filter(({ active, owner }) => active && read("consents", "all", owner)?.active);
      const enrolled = new Set(households.map(({ id }) => id));
      const subjectFor = ({ subject: id, sequence }) => {
        if (read("consents", "all", id)?.active) return id;
        const dev = read("devices", "all", id);
        if (!dev?.active) return null;
        if (dev.actor && sequence <= (dev.linkedThrough ?? 0) && read("consents", "all", dev.actor)?.active) return dev.actor;
        return id;
      };
      const allEvents = store.owners(namespace("events")).flatMap((id) => list("events", id))
        .filter(({ day, stage }) => day <= cutoff && stage === "completed");
      const rows = (name) => list(name).filter((row) => enrolled.has(row.household) && (row.day ?? row.due ?? cutoff) <= cutoff);
      const outcomes = observationTotals(households, rows("decisions"), cutoff);
      const distribution = Object.fromEntries(Object.entries(outcomes.routes)
        .map(([route, count]) => [route, count >= config.minimumCell ? count : null]));
      const releaseEvidence = Object.fromEntries(releaseStops.map((name) => [name, rows("incident").filter((row) => row.name === name).length]));
      if (households.filter(({ enrolledOn }) => enrolledOn <= cutoff).length < config.minimumCell) {
        return { scope: "p0-private", cutoff, goals: PILOT_GOALS, suppressed: true, minimumHouseholds: config.minimumCell };
      }
      const flow = funnelTotals(allEvents, subjectFor);
      const latency = performance(rows("duration")).filter(({ sample }) => sample >= config.minimumCell);
      const improvements = latency.filter(({ group, comparable }) => group.split("/")[1] === "candidate" && comparable >= config.minimumCell)
        .flatMap(({ group, comparisonMedianMs }) => {
          const [task, , complexity] = group.split("/");
          const before = latency.find((item) => item.group === [task, "previous", complexity].join("/"));
          return before?.comparable >= config.minimumCell && before.comparisonMedianMs > 0 ? [{
            task, complexity, reduction: (before.comparisonMedianMs - comparisonMedianMs) / before.comparisonMedianMs,
          }] : [];
        });
      const suppress = (count) => count === 0 || count >= config.minimumCell ? count : null;
      return {
        scope: "p0-private", cutoff, goals: PILOT_GOALS, suppressed: false, enrolled: { ...outcomes, routes: distribution },
        parentAutonomy: familyAutonomy(rows("parent-outcomes"), cutoff, config.minimumCell),
        flow: flow.subjects >= config.minimumCell ? flow : null, latency, improvements,
        lowBalance: matchRisk(rows("risk-forecast"), rows("risk-realized"), config.match, cutoff, PILOT_GOALS.lowBalanceMinimumEpisodes),
        blockers: Object.fromEntries(Object.entries(releaseEvidence).map(([name, count]) => [name, suppress(count)])),
        observedBlockingIncident: Object.values(releaseEvidence).some((count) => count > 0),
        evidenceStatus: "collected private pilot observations",
      };
    },
  };
}

export function registerPilotMetricsRoutes({ route, pilot }) {
  route("GET", "/v1/pilot/consent", ({ actor }) => pilot.status(actor));
  route("PUT", "/v1/pilot/consent", async ({ actor, data }) => {
    const input = await data();
    check(subset(input, ["enabled"]), 422, "invalid_pilot_consent", "只接受同意状态");
    return pilot.consent(actor, input.enabled);
  });
  route("POST", "/v1/pilot/enrollment", async ({ actor, data }) => {
    const body = await data();
    check(subset(body, ["route"]), 422, "invalid_pilot_route", "只接受招募路线");
    return pilot.enroll(actor, body.route);
  }, { status: 201 });
  route("POST", "/v1/pilot/events", async ({ actor, data }) => pilot.recordClient(actor, await data()), { status: 201 });
  route("POST", "/v1/pilot/anonymous/consent", async ({ data }) => {
    const body = await data();
    check(body.enabled === true && subset(body, ["enabled"]), 422, "invalid_pilot_consent", "请主动启用演练观察");
    return pilot.consentDevice();
  }, { status: 201, public: true });
  route("POST", "/v1/pilot/anonymous/events", async ({ data }) => {
    const { token, ...event } = await data();
    return pilot.recordDevice(token, event);
  }, { status: 201, public: true });
  route("DELETE", "/v1/pilot/anonymous/consent", async ({ data }) => pilot.revokeDevice((await data()).token), { public: true });
  route("POST", "/v1/pilot/link", async ({ actor, data }) => {
    const body = await data();
    check(body.confirmed === true && subset(body, ["token", "confirmed"]), 422, "invalid_pilot_consent", "关联需要本人明确同意");
    return pilot.linkDevice(actor, body.token);
  });
  route("POST", "/v1/pilot/evidence/calendar", ({ actor }) => pilot.observeCalendar(actor));
  route("POST", "/v1/pilot/evidence/decision", async ({ actor, data }) => {
    const body = await data();
    check(subset(body, ["planId"]) && opaque(body.planId), 422, "invalid_pilot_evidence", "只接受已保存的真实计划编号");
    return pilot.observeDecision(actor, body.planId);
  });
  route("POST", "/v1/pilot/evidence/decisions", async ({ actor, data }) => pilot.observeDueDecisions(actor, await data()));
  route("POST", "/v1/pilot/evidence/parent-outcome", async ({ actor, data }) => {
    const body = await data();
    check(subset(body, ["planId", "choice", "pressure"]), 422, "invalid_pilot_parent_observation", "只接受自评选择和计划引用");
    return pilot.observeParent(actor, body);
  });
  route("POST", "/v1/pilot/evidence/risk-forecast", async ({ actor, data }) => pilot.forecastRisk(actor, (await data()).accountIds));
  route("POST", "/v1/pilot/evidence/risk-observed", async ({ actor, data }) => pilot.realizeRisk(actor, await data()));
  route("GET", "/v1/pilot/report", ({ actor, url }) => pilot.report(actor, { cutoff: url.searchParams.get("cutoff") ?? undefined }));
}
