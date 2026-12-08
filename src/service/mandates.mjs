import { randomUUID } from "node:crypto";
import { businessDate, check, localDay, minorAmount, ServiceError } from "./error.mjs";

const reminderTypes = new Set(["due", "followup", "daily", "weekly", "monthly", "annual", "low-balance"]);
const dateShift = (value, offset) => new Date(new Date(value).valueOf() + offset * 86_400_000).toISOString().slice(0, 10);

function validClock(value) { return typeof value === "string" && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value); }

function safeBoundary(zone, clock) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", weekday: "short",
  }).formatToParts(clock).map(({ type, value }) => [type, value]));
  return { day: localDay(clock, zone), minute: `${parts.hour}:${parts.minute}`, weekday: parts.weekday };
}

function period(type, { day, weekday }) {
  if (type === "daily") return { key: day, first: day, last: day };
  if (type === "weekly" && weekday === "Mon") {
    return { key: day, first: dateShift(day, -7), last: dateShift(day, -1) };
  }
  if (type === "monthly" && day.endsWith("-01")) {
    const last = dateShift(day, -1);
    return { key: last.slice(0, 7), first: last.slice(0, 7) + "-01", last };
  }
  if (type === "annual" && day.endsWith("-01-01")) {
    const year = Number(day.slice(0, 4)) - 1;
    return { key: String(year), first: year + "-01-01", last: year + "-12-31" };
  }
  return null;
}

function deskAccounts(finance, actor, purpose) {
  const result = finance.getBalances(actor, { purpose });
  return (result.accounts ?? []).map((account) => account.id ?? account.accountId);
}

function allowedAccounts(finance, actor, values, purpose = "notification") {
  const allowed = new Set(deskAccounts(finance, actor, purpose));
  return values.filter((id) => allowed.has(id));
}

function safeReport(finance, actor, current, first, last) {
  const scoped = new Set(finance.listTransactions(actor, { purpose: "report", limit: 1 }).coverage.accountIds);
  const valid = current.filter((id) => scoped.has(id));
  const allowed = new Set(valid);
  let incoming = 0;
  let outgoing = 0;
  let completed = 0;
  let records = 0;
  let cursor;
  const seen = new Set();
  if (!valid.length) return { first, last, visibleAccounts: valid, incoming, outgoing, completed, records, coverage: "无当前授权账户" };
  do {
    const data = finance.listTransactions(actor, { accountIds: valid, from: first, to: last, cursor, limit: 100, purpose: "report" });
    for (const record of data.transactions ?? []) {
      if (!allowed.has(record.accountId)) continue;
      const amount = record.amountMinor;
      if (!Number.isSafeInteger(amount)) continue;
      if (["income", "yield", "interest", "dividend", "refund"].includes(record.kind)) incoming += amount;
      if (record.kind === "expense") outgoing += amount;
      records += 1;
    }
    cursor = data.nextCursor;
    check(!cursor || !seen.has(cursor), 503, "report_cursor_stalled", "流水分页无法向前推进");
    if (cursor) seen.add(cursor);
  } while (cursor);
  const rows = finance.listPlans(actor, { from: first, to: last, purpose: "report" }).plans;
  completed = (rows ?? []).filter((plan) => allowed.has(plan.accountId) && ["paid", "completed", "reviewed"].includes(plan.status)).length;
  return { first, last, visibleAccounts: valid, incoming, outgoing, completed, records, coverage: "当前可见账户的已核实记录" };
}

export function createMandates(store, finance, { clock = () => new Date(), preferences } = {}) {
  function validate(actor, fields) {
    const { accountIds, purposes, expiresOn } = fields;
    check(Array.isArray(accountIds) && accountIds.length > 0 && accountIds.length <= 32 &&
      accountIds.every((id) => typeof id === "string"), 422, "invalid_account_scope", "请选择可阅读的账户");
    const ids = [...new Set(accountIds)];
    check(allowedAccounts(finance, actor, ids).length === ids.length,
      403, "account_scope_changed", "账户授权已变化，请重新选择");
    check(Array.isArray(purposes) && purposes.length > 0 && purposes.every((purpose) => reminderTypes.has(purpose)),
      422, "invalid_purpose", "请选择提醒用途");
    const timeZone = fields.timeZone ?? "Asia/Shanghai";
    check(timeZone === "Asia/Shanghai", 422, "unsupported_timezone", "此版本使用上海业务日");
    const schedule = fields.schedule ?? "08:30";
    check(validClock(schedule), 422, "invalid_schedule", "提醒时间应为 HH:MM");
    const quietStart = fields.quietStart ?? "22:00";
    const quietEnd = fields.quietEnd ?? "07:00";
    check(validClock(quietStart) && validClock(quietEnd), 422, "invalid_quiet_hours", "安静时段需要合法时间");
    const expires = businessDate(expiresOn, "授权截止日");
    check(expires >= localDay(clock(), timeZone), 422, "mandate_expired", "授权截止日不能早于今天");
    const floorMinor = minorAmount(fields.floorMinor ?? 0, "现金警戒线", { zero: true });
    return { accountIds: ids, purposes: [...new Set(purposes)], schedule, quietStart, quietEnd, timeZone, expiresOn: expires, floorMinor };
  }

  function visibleMandate(actor, id) {
    const mandate = store.get("mandates", actor, id);
    check(mandate, 404, "mandate_not_found", "未找到提醒授权");
    return mandate;
  }

  function state(actor, id, input, callback) {
    return store.transaction(() => {
      const item = visibleMandate(actor, id);
      check(item.version === input.version, 409, "stale_version", "授权已更新，请重新读取");
      return store.put("mandates", actor, id, { ...item, ...callback(item), version: item.version + 1 });
    });
  }

  function canSend(when, mandate) {
    if (when.day > mandate.expiresOn || when.minute < mandate.schedule || mandate.status !== "active") return false;
    const { quietStart, quietEnd } = mandate;
    const quiet = quietStart < quietEnd ?
      when.minute >= quietStart && when.minute < quietEnd :
      quietStart > quietEnd && (when.minute >= quietStart || when.minute < quietEnd);
    return !quiet;
  }

  function emit(actor, id, item, point) {
    if (store.get("reminder-items", actor, id)) return false;
    const occurrence = item.targetId ? [item.kind, item.targetId, item.dueOn].join(":") : null;
    if (occurrence) {
      const original = store.get("reminder-occurrences", actor, occurrence);
      // Historic rows predate the occurrence index but include the same due date in their ID.
      const prior = original ? store.get("reminder-items", actor, original.id) : store.list("reminder-items", actor).find((row) =>
        row.targetId === item.targetId && row.kind === item.kind && (row.dueOn ?? row.id.split(":").at(-1)) === item.dueOn);
      if (prior) {
        if (preferences && !preferences.allowsInApp(actor, item.kind, point, { existing: true })) return false;
        const ids = prior.mandateIds ?? [prior.mandateId];
        if (!ids.includes(item.mandateId)) store.put("reminder-items", actor, prior.id, { ...prior, mandateIds: [...ids, item.mandateId] });
        if (!original) store.put("reminder-occurrences", actor, occurrence, { id: prior.id });
        return false;
      }
    }
    if (preferences && !preferences.allowsInApp(actor, item.kind, point)) return false;
    if (occurrence) store.put("reminder-occurrences", actor, occurrence, { id });
    store.put("reminder-items", actor, id, { id, ...item, state: "unread" });
    return true;
  }

  function registerTick(actor, mandate, when, point) {
    const valid = allowedAccounts(finance, actor, mandate.accountIds);
    if (!valid.length) return 0;
    const accountSet = new Set(valid);
    let count = 0;
    for (const type of mandate.purposes) {
      if (type === "due" || type === "followup") {
        const items = finance.listPlans(actor, { from: type === "followup" ? dateShift(when.day, -7) : when.day,
          to: when.day, purpose: "notification" }).plans ?? [];
        for (const plan of items) {
          if (!accountSet.has(plan.accountId) || !planEligible(type, plan, when.day)) continue;
          const id = `${mandate.id}:${type}:${plan.id}:${plan.date}`;
          count += Number(emit(actor, id, { kind: type, mandateId: mandate.id, accountIds: [plan.accountId], targetId: plan.id,
            day: when.day, dueOn: plan.date, label: type === "due" ? "有一项到期事项" : "有一项决定可回访" }, point));
        }
      } else if (type === "low-balance") {
        const projected = finance.forecast(actor, { accountIds: valid, startDate: when.day, days: 14,
          floorMinor: mandate.floorMinor, purpose: "notification", knownObligationsOnly: true });
        const base = projected.baseline;
        if (projected.coverage.complete && Number.isSafeInteger(base?.minimumMinor) && base.minimumMinor < mandate.floorMinor) {
          const id = `${mandate.id}:low-balance:${base.minimumOn}`;
          count += Number(emit(actor, id, { kind: type, mandateId: mandate.id, accountIds: valid,
            day: when.day, label: "按已知必付款日历低于你设置的警戒线" }, point));
        }
      } else {
        const due = period(type, when);
        if (!due) continue;
        const id = `${mandate.id}:${type}:${due.key}`;
        count += Number(emit(actor, id, { kind: type, mandateId: mandate.id, accountIds: valid,
          day: when.day, first: due.first, last: due.last, label: "你的财务报告可查看" }, point));
      }
    }
    return count;
  }

  function planEligible(type, plan, day) {
    if (!plan || plan.muted || plan.status !== "scheduled") return false;
    if (type === "due") return plan.date === day && plan.remainingMinor > 0;
    return !plan.review && (plan.remainingMinor === 0 || plan.date < day);
  }

  function permitted(actor, item) {
    const day = localDay(clock());
    const survives = (item.mandateIds ?? [item.mandateId]).some((id) => {
      const mandate = store.get("mandates", actor, id);
      return mandate?.status === "active" && day <= mandate.expiresOn && mandate.purposes.includes(item.kind) &&
        item.accountIds.every((accountId) => mandate.accountIds.includes(accountId));
    });
    if (!survives || allowedAccounts(finance, actor, item.accountIds).length !== item.accountIds.length) return false;
    if (item.targetId) {
      const plans = finance.listPlans(actor, { to: day, purpose: "notification" }).plans ?? [];
      const plan = plans.find(({ id }) => id === item.targetId);
      const due = item.dueOn ?? item.id.split(":").at(-1);
      if (!plan || plan.date !== due || !item.accountIds.includes(plan.accountId) || !planEligible(item.kind, plan, day)) return false;
    }
    return true;
  }

  return {
    create(actor, fields, key) {
      return store.once(actor, "mandate:" + key, fields, () => {
        const value = { id: randomUUID(), version: 1, status: "active", ...validate(actor, fields) };
        return store.put("mandates", actor, value.id, value);
      });
    },
    list(actor) { return store.list("mandates", actor); },
    get: visibleMandate,
    update(actor, id, fields) {
      return state(actor, id, fields, (prior) => {
        check(prior.status !== "revoked", 409, "mandate_revoked", "撤回后需要新建授权");
        if (fields.status === "paused") return { status: "paused" };
        return { ...validate(actor, { ...prior, ...fields }), status: "active" };
      });
    },
    revoke(actor, id, fields) { return state(actor, id, fields, () => ({ status: "revoked" })); },

    tick() {
      let emitted = 0;
      const failures = [];
      const point = clock();
      for (const actor of store.owners("mandates")) {
        for (const row of store.list("mandates", actor)) {
          try {
            emitted += store.transaction(() => {
              const mandate = visibleMandate(actor, row.id);
              const now = safeBoundary(mandate.timeZone, point);
              return canSend(now, mandate) ? registerTick(actor, mandate, now, point) : 0;
            });
          } catch (error) {
            failures.push({ mandateId: row.id, code: error.code ?? "worker_failed" });
          }
        }
      }
      return { emitted, failures };
    },

    inbox(actor) {
      return store.list("reminder-items", actor).filter((item) => permitted(actor, item) && item.state !== "dismissed");
    },
    details(actor, id) {
      const item = store.get("reminder-items", actor, id);
      check(item && permitted(actor, item), 404, "notification_not_found", "未找到当前可见的提醒");
      return item.first ? { ...item, report: safeReport(finance, actor, item.accountIds, item.first, item.last) } : item;
    },
    acknowledge(actor, id, action) {
      const states = ["unread", "read", "resolved", "dismissed"];
      check(states.indexOf(action) >= 1, 422, "invalid_notification_state", "请选择有效处理状态");
      return store.transaction(() => {
        const { report, ...item } = this.details(actor, id);
        if (states.indexOf(action) <= states.indexOf(item.state)) return item;
        return store.put("reminder-items", actor, id, { ...item, state: action });
      });
    },
    report: (actor, { accountIds, from, to }) => {
      check(Array.isArray(accountIds) && accountIds.length > 0 && accountIds.length <= 32 &&
        accountIds.every((id) => typeof id === "string") && new Set(accountIds).size === accountIds.length,
      422, "missing_account_scope", "请选择最多 32 个不同的报告账户");
      const first = businessDate(from), last = businessDate(to);
      if (first > last) throw new ServiceError(422, "invalid_period", "结束日期不能早于开始日期");
      return safeReport(finance, actor, accountIds, first, last);
    },
  };
}
