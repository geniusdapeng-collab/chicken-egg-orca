import { check, localDay } from "./error.mjs";

const namespace = "reminder-preferences";
const timeZone = "Asia/Shanghai";
const baseChannel = "in_app";
const externalChannel = "wechat_subscription";
const purposes = ["due", "followup", "daily", "weekly", "monthly", "annual", "low-balance"];
const channels = [baseChannel, externalChannel];
const frequencies = ["as_due", "daily", "weekly"];
const preferenceFields = ["channels", "quiet_hours", "timezone", "frequency", "purposes"];
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function authenticated(actor) {
  check(typeof actor === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(actor), 401, "login_required", "请先进入个人空间");
}

function recognizedList(value, supported) {
  return Array.isArray(value) && value.length <= supported.length && new Set(value).size === value.length &&
    value.every((name) => supported.includes(name));
}

function normalizedList(value, supported) {
  return supported.filter((name) => value.includes(name));
}

function quietWindow(value) {
  if (value === null) return null;
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 2 &&
    typeof value.start === "string" && typeof value.end === "string" && timePattern.test(value.start) && timePattern.test(value.end),
  422, "invalid_quiet_hours", "安静时段需要 HH:MM 格式的起止时间");
  return { start: value.start, end: value.end };
}

function localTime(point) {
  const parts = timeFormat.formatToParts(point);
  const hour = parts.find(({ type }) => type === "hour").value;
  const minute = parts.find(({ type }) => type === "minute").value;
  return { day: localDay(point, timeZone), time: `${hour}:${minute}` };
}

function isQuiet(window, time) {
  if (!window || window.start === window.end) return false;
  return window.start < window.end ? time >= window.start && time < window.end : time >= window.start || time < window.end;
}

function weekStart(day) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

function denies(reason) { return { allowed: false, reason }; }

export function createReminderPreferences({ store, finance, clock = () => new Date(), providerGate = () => false }) {
  function prior(actor) {
    authenticated(actor);
    return store.get(namespace, actor, "prefs") ?? {
      subscriber: actor, version: 0, timezone: timeZone, channels: [baseChannel], quiet_hours: null,
      frequency: "as_due", purposes: null, updatedAt: null,
    };
  }

  function externalAvailable(actor) {
    try {
      return providerGate({ actor, channel: externalChannel }) === true;
    } catch (error) {
      if (error instanceof Error) return false;
      throw error;
    }
  }

  function describe(preferences) {
    const eligible = externalAvailable(preferences.subscriber);
    return { ...preferences, availableChannels: eligible ? [...channels] : [baseChannel] };
  }

  function ownNotificationAccounts(actor) {
    try {
      return new Set(finance.getBalances(actor, { purpose: "notification" }).accounts.map(({ id }) => id));
    } catch (error) {
      if (error.code === "no_household") return new Set();
      throw error;
    }
  }

  function allowedPurposes(actor, point) {
    const day = localDay(point, timeZone);
    const accounts = ownNotificationAccounts(actor);
    return new Set(store.list("mandates", actor).filter((row) => row.status === "active" && row.expiresOn >= day &&
      row.accountIds.some((id) => accounts.has(id))).flatMap((row) => row.purposes));
  }

  function rejects(preferences, channel, purpose, local) {
    if (!preferences.channels.includes(channel)) return "channel_opted_out";
    if (preferences.purposes && !preferences.purposes.includes(purpose)) return "purpose_opted_out";
    if (isQuiet(preferences.quiet_hours, local.time)) return "quiet_window";
    return null;
  }

  function limited(actor, purpose, day, frequency) {
    // Bills due today still each need their own reminder. Other purposes can be capped independently.
    if (frequency === "as_due" || purpose === "due") return false;
    const first = frequency === "daily" ? day : weekStart(day);
    return store.list("reminder-items", actor).some((row) => row.kind === purpose && row.day >= first && row.day <= day);
  }

  return {
    get(actor) { return describe(prior(actor)); },

    update(actor, input) {
      authenticated(actor);
      check(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).every((key) =>
        key === "expected_version" || key === "subscriber" || preferenceFields.includes(key)) &&
        Number.isSafeInteger(input.expected_version) && input.expected_version >= 0 &&
        preferenceFields.some((key) => Object.hasOwn(input, key)), 422, "invalid_reminder_preferences", "请提交偏好字段和当前版本");
      check(!Object.hasOwn(input, "subscriber") || input.subscriber === actor,
        404, "subscriber_not_found", "只能修改本人通知偏好");
      return store.transaction(() => {
        const current = prior(actor);
        check(current.version === input.expected_version, 409, "stale_version", "通知偏好已经更新，请重新读取");
        const next = { ...current };
        const point = clock();
        if (Object.hasOwn(input, "timezone")) {
          check(input.timezone === timeZone, 422, "unsupported_timezone", "此版本使用上海业务日");
        }
        if (Object.hasOwn(input, "channels")) {
          check(recognizedList(input.channels, channels), 422, "invalid_reminder_channels", "请选择支持的通知渠道");
          check(!input.channels.includes(externalChannel) || externalAvailable(actor),
            403, "channel_not_authorized", "站外渠道还没有有效的本人订阅授权");
          next.channels = normalizedList(input.channels, channels);
        }
        if (Object.hasOwn(input, "quiet_hours")) next.quiet_hours = quietWindow(input.quiet_hours);
        if (Object.hasOwn(input, "frequency")) {
          check(frequencies.includes(input.frequency), 422, "invalid_reminder_frequency", "请选择按事项、每日或每周频率");
          next.frequency = input.frequency;
        }
        if (Object.hasOwn(input, "purposes")) {
          const selected = input.purposes;
          check(selected === null || recognizedList(selected, purposes), 422, "invalid_reminder_purposes", "请选择现有提醒用途");
          if (selected?.length) {
            const authorized = allowedPurposes(actor, point);
            check(selected.every((purpose) => authorized.has(purpose)), 403, "reminder_purpose_not_authorized", "新用途需要单独取得持续委托");
          }
          next.purposes = selected === null ? null : normalizedList(selected, purposes);
        }
        next.version += 1;
        next.updatedAt = point.toISOString();
        return describe(store.put(namespace, actor, "prefs", next));
      });
    },

    allowsInApp(actor, purpose, point = clock(), { existing = false } = {}) {
      check(purposes.includes(purpose), 422, "invalid_reminder_purposes", "请选择受支持的提醒用途");
      const preference = prior(actor);
      if (preference.version === 0) return true;
      const local = localTime(point);
      return !rejects(preference, baseChannel, purpose, local) && (existing || !limited(actor, purpose, local.day, preference.frequency));
    },

    externalDecision(actor, itemId) {
      const preference = prior(actor);
      if (typeof itemId !== "string" || !/^[A-Za-z0-9:_-]{1,260}$/.test(itemId)) return denies("notification_unavailable");
      const item = store.get("reminder-items", actor, itemId);
      if (!item || item.state !== "unread") return denies("notification_unavailable");
      const local = localTime(clock());
      const stopped = rejects(preference, externalChannel, item.kind, local);
      if (stopped) return denies(stopped);
      if (!externalAvailable(actor)) return denies("provider_unavailable");
      const candidates = (item.mandateIds ?? [item.mandateId]).map((id) => store.get("mandates", actor, id))
        .filter((mandate) => mandate?.status === "active" && mandate.expiresOn >= local.day && item.day === local.day &&
          mandate.purposes.includes(item.kind) && item.accountIds.length && item.accountIds.every((id) => mandate.accountIds.includes(id)));
      if (!candidates.length) return denies("mandate_unavailable");
      if (!candidates.some((mandate) =>
        local.time >= mandate.schedule && !isQuiet({ start: mandate.quietStart, end: mandate.quietEnd }, local.time))) return denies("quiet_window");
      const accounts = ownNotificationAccounts(actor);
      if (!item.accountIds.every((id) => accounts.has(id))) return denies("scope_revoked");
      if (item.kind === "due" || item.kind === "followup") {
        const plan = finance.listPlans(actor, { to: local.day, purpose: "notification" }).plans.find(({ id }) => id === item.targetId);
        const eligible = plan && (!item.dueOn || plan.date === item.dueOn) &&
          item.accountIds.includes(plan.accountId) && !plan.muted && plan.status === "scheduled" &&
          (item.kind === "due" ? plan.date === local.day && plan.remainingMinor > 0 : !plan.review && (plan.remainingMinor === 0 || plan.date < local.day));
        if (!eligible) return denies("notification_unavailable");
      }
      const intention = { allowed: true, channel: externalChannel, message: "有一件事项待查看", path: "/finance#reports" };
      if (preference.frequency === "as_due" || item.kind === "due") return intention;
      const first = preference.frequency === "daily" ? local.day : weekStart(local.day);
      return { ...intention, rateWindow: `${item.kind}:${first}` };
    },
  };
}
