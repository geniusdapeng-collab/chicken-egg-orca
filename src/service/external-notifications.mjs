import { randomUUID } from "node:crypto";
import { check } from "./error.mjs";
import { digest } from "./store.mjs";

export const externalNotificationChannel = "wechat_subscription";
const channel = externalNotificationChannel;
const deliveries = "external-reminder-deliveries";
const windows = "external-reminder-windows";
const consentUses = "external-reminder-consent-use";
const reminderItems = "reminder-items";
const actorPattern = /^[A-Za-z0-9_-]{1,120}$/u;
const itemPattern = /^[A-Za-z0-9:_-]{1,260}$/u;
const receiptPattern = /^[A-Za-z0-9_.:/-]{1,120}$/u;
const ratePattern = /^(?:followup|daily|weekly|monthly|annual|low-balance):\d{4}-\d{2}-\d{2}$/u;
const terminal = new Set(["accepted", "failed", "unknown"]);
const deferredReasons = new Set(["quiet_window", "provider_unavailable", "decision_unavailable"]);
const stoppedReasons = new Set(["notification_unavailable", "channel_opted_out", "purpose_opted_out", "mandate_unavailable", "scope_revoked"]);
const template = Object.freeze({ message: "有一件事项待查看", path: "/finance#reports" });

function validateScope(actor, itemId) {
  check(typeof actor === "string" && actorPattern.test(actor), 401, "login_required", "请进入本人空间");
  check(typeof itemId === "string" && itemPattern.test(itemId), 404, "notification_unavailable", "找不到待发通知");
}

function publicStatus(row) {
  if (!row) return null;
  const { id, itemId, state, queuedAt, attemptAt, acceptedAt, failedAt, unknownAt, reason, providerReceipt } = row;
  return { id, itemId, channel, state, queuedAt, attemptAt, acceptedAt, failedAt, unknownAt, reason, providerReceipt };
}

function safeBatch(limit) {
  check(Number.isInteger(limit) && limit >= 1 && limit <= 100, 422, "invalid_external_batch", "站外通知需分批处理");
  return limit;
}

function outcome(response, recipient) {
  if (response?.status === "accepted") {
    const receipt = typeof response.receiptId === "string" && receiptPattern.test(response.receiptId) && response.receiptId !== recipient ?
      response.receiptId : undefined;
    return { state: "accepted", providerReceipt: receipt };
  }
  if (response?.status === "rejected") return { state: "failed", reason: "provider_rejected" };
  return { state: "unknown", reason: "provider_result_unknown" };
}

// Only the server-side binding verifier may translate an actor ID into a provider recipient.
export function createExternalNotifications({ store, preferences, provider, bindingFor, clock = () => new Date(),
  sendTimeoutMs = 8_000, attemptLeaseMs = 60_000 } = {}) {
  if (!store || typeof preferences?.externalDecision !== "function" ||
      !Number.isSafeInteger(sendTimeoutMs) || sendTimeoutMs < 1 || sendTimeoutMs > 30_000 ||
      !Number.isSafeInteger(attemptLeaseMs) || attemptLeaseMs <= sendTimeoutMs || attemptLeaseMs > 300_000) {
    throw new TypeError("站外通知配置无效");
  }

  function providerReady() {
    return provider?.approved === true && typeof provider.send === "function" && typeof bindingFor === "function";
  }

  function binding(actor, point) {
    if (!providerReady()) return null;
    try {
      const found = bindingFor(actor);
      if (found?.actor !== actor || found.channel !== channel || found.consented !== true ||
          typeof found.id !== "string" || !actorPattern.test(found.id) ||
          !Number.isSafeInteger(found.version) || found.version < 1 ||
          typeof found.recipient !== "string" || !actorPattern.test(found.recipient) ||
          typeof found.expiresAt !== "string" || !(Date.parse(found.expiresAt) > point.valueOf())) return null;
      const { id, version, recipient, consentId } = found;
      const singleUse = provider.singleUse === true;
      if (singleUse && (typeof consentId !== "string" || !actorPattern.test(consentId))) return null;
      return { recipient, fingerprint: digest([id, version, recipient, singleUse ? consentId : null]),
        useKey: singleUse ? digest(consentId) : null };
    } catch {
      return null;
    }
  }

  function consumed(target) {
    return target.useKey && !!store.get(consentUses, channel, target.useKey);
  }

  function decision(actor, itemId) {
    try {
      const current = preferences.externalDecision(actor, itemId);
      if (current?.allowed === true && current.channel === channel &&
          (current.rateWindow === undefined || typeof current.rateWindow === "string" && ratePattern.test(current.rateWindow))) return current;
      return { allowed: false, reason: stoppedReasons.has(current?.reason) || deferredReasons.has(current?.reason) ?
        current.reason : "decision_unavailable" };
    } catch {
      return { allowed: false, reason: "decision_unavailable" };
    }
  }

  function get(actor, itemId) {
    return store.get(deliveries, actor, itemId);
  }

  function save(actor, row) {
    return store.put(deliveries, actor, row.itemId, row);
  }

  function finish(actor, row, result, point) {
    const stamp = { accepted: "acceptedAt", failed: "failedAt", unknown: "unknownAt" }[result.state];
    if (result.state === "failed" && row.rateWindow && store.get(windows, actor, row.rateWindow)?.id === row.id) {
      store.remove(windows, actor, row.rateWindow);
    }
    const { leaseUntil, ...previous } = row;
    return save(actor, { ...previous, ...result, [stamp]: point.toISOString() });
  }

  function queue(actor, itemId) {
    validateScope(actor, itemId);
    return store.transaction(() => {
      const existing = get(actor, itemId);
      if (existing) return { created: false, row: existing };
      const point = clock();
      const target = binding(actor, point);
      if (!target || consumed(target) || !decision(actor, itemId).allowed) return { created: false, row: null };
      return { created: true, row: save(actor, {
        id: randomUUID(), itemId, state: "queued", queuedAt: point.toISOString(), bindingFingerprint: target.fingerprint,
      }) };
    });
  }

  function claim(actor, itemId) {
    return store.transaction(() => {
      const row = get(actor, itemId);
      if (!row || terminal.has(row.state)) return { row };
      const point = clock();
      if (row.state === "sending") {
        if (Date.parse(row.leaseUntil) > point.valueOf()) return { row };
        return { row: finish(actor, row, { state: "unknown", reason: "send_interrupted" }, point) };
      }
      if (!providerReady()) return { row };
      const target = binding(actor, point);
      if (!target || target.fingerprint !== row.bindingFingerprint) {
        return { row: finish(actor, row, { state: "failed", reason: "recipient_binding_changed" }, point) };
      }
      if (consumed(target)) {
        return { row: finish(actor, row, { state: "failed", reason: "subscription_consumed" }, point) };
      }
      const current = decision(actor, itemId);
      if (!current.allowed) {
        if (deferredReasons.has(current.reason)) return { row };
        return { row: finish(actor, row, { state: "failed", reason: current.reason }, point) };
      }
      if (current.rateWindow && store.get(windows, actor, current.rateWindow)) {
        return { row: finish(actor, row, { state: "failed", reason: "frequency_limit" }, point) };
      }
      if (current.rateWindow) store.put(windows, actor, current.rateWindow, { id: row.id });
      if (target.useKey) store.put(consentUses, channel, target.useKey, { id: row.id });
      const started = save(actor, { ...row, state: "sending", rateWindow: current.rateWindow, attemptAt: point.toISOString(),
        leaseUntil: new Date(point.valueOf() + attemptLeaseMs).toISOString() });
      return { row: started, recipient: target.recipient };
    });
  }

  async function send(row, recipient) {
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ state: "unknown", reason: "provider_timeout" });
        }, sendTimeoutMs);
      });
      const response = provider.send({ recipient, requestId: row.id, ...template }, { signal: controller.signal });
      return await Promise.race([
        Promise.resolve(response).then((value) => outcome(value, recipient),
          () => ({ state: "unknown", reason: "provider_result_unknown" })),
        timeout,
      ]);
    } catch {
      return { state: "unknown", reason: "provider_result_unknown" };
    } finally {
      clearTimeout(timer);
    }
  }

  function discover({ limit = 20 } = {}) {
    safeBatch(limit);
    let queued = 0;
    if (!providerReady()) return { queued };
    for (const actor of store.owners(reminderItems)) {
      for (const item of store.list(reminderItems, actor)) {
        if (item.state !== "unread" || typeof item.id !== "string" || !itemPattern.test(item.id)) continue;
        if (queue(actor, item.id).created && ++queued >= limit) return { queued };
      }
    }
    return { queued };
  }

  async function dispatch(actor, itemId) {
    validateScope(actor, itemId);
    const { row, recipient } = claim(actor, itemId);
    if (!recipient) return publicStatus(row);
    const result = await send(row, recipient);
    return store.transaction(() => {
      const current = get(actor, itemId);
      // A restarted process may already have recorded the same attempt as unknown.
      if (current?.id !== row.id || current.state !== "sending") return publicStatus(current);
      return publicStatus(finish(actor, current, result, clock()));
    });
  }

  return {
    get enabled() { return providerReady(); },
    providerGate({ actor, channel: selected }) {
      if (selected !== channel || typeof actor !== "string" || !actorPattern.test(actor)) return false;
      const target = binding(actor, clock());
      return !!target && !consumed(target);
    },
    schedule(actor, itemId) { return publicStatus(queue(actor, itemId).row); },
    status(actor, itemId) {
      validateScope(actor, itemId);
      return publicStatus(get(actor, itemId));
    },
    discover,
    dispatch,
    async tick({ limit = 20 } = {}) {
      const { queued } = discover({ limit });
      const deliveriesNow = [];
      for (const actor of store.owners(deliveries)) {
        for (const row of store.list(deliveries, actor)) {
          if (terminal.has(row.state)) continue;
          const updated = await dispatch(actor, row.itemId);
          if (updated && updated.state !== row.state) deliveriesNow.push(updated);
          if (deliveriesNow.length >= limit) return { queued, deliveries: deliveriesNow };
        }
      }
      return { queued, deliveries: deliveriesNow };
    },
  };
}

// HTTPS transport for an approved one-time WeChat template limited to a generic thing field.
// https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-message-management/subscribe-message/api_sendmessage.md
export function createWeChatNotificationProvider({ approved = false, templateId, templateField,
  miniProgramState = "formal", getAccessToken, request } = {}) {
  if (approved !== true) return Object.freeze({ approved: false });
  if (typeof templateId !== "string" || !actorPattern.test(templateId) ||
      typeof templateField !== "string" || !/^thing\d{1,3}$/u.test(templateField) ||
      !["developer", "trial", "formal"].includes(miniProgramState) ||
      typeof getAccessToken !== "function" || typeof request !== "function") {
    throw new TypeError("微信通知需要启用已批准的通用模板、凭据来源和服务器传输");
  }
  const rejected = new Set([40001, 40003, 40014, 40037, 43101, 43107, 47003]);
  return Object.freeze({
    approved: true, singleUse: true,
    async send({ recipient }, { signal } = {}) {
      if (typeof recipient !== "string" || !actorPattern.test(recipient)) return { status: "rejected" };
      let token;
      try { token = await getAccessToken({ signal }); } catch { return { status: "rejected" }; }
      if (typeof token !== "string" || !token.trim() || token.length > 2_048 || signal?.aborted) return { status: "rejected" };
      const url = new URL("https://api.weixin.qq.com/cgi-bin/message/subscribe/send");
      url.searchParams.set("access_token", token);
      const result = await request(url, {
        method: "POST", redirect: "error", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          touser: recipient, template_id: templateId, page: "pages/finance/index?view=inbox",
          miniprogram_state: miniProgramState, lang: "zh_CN", data: { [templateField]: { value: template.message } },
        }),
      });
      if (!result?.ok) return { status: "unknown" };
      const { errcode } = await result.json();
      if (errcode === 0) return { status: "accepted" };
      return { status: rejected.has(errcode) ? "rejected" : "unknown" };
    },
  });
}
