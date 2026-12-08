import { randomUUID } from "node:crypto";
import { check, ServiceError } from "./error.mjs";
import { digest } from "./store.mjs";

const jobs = "accounting-jobs";
const draftIndex = "accounting-job-drafts";
const activeJobs = "accounting-jobs-active";
const requestIndex = (key) => "accounting-confirm:" + key;
const jobKey = (job) => "accounting-job:" + job.id;
const closedStates = new Set(["posted", "blocked_authorization", "needs_review"]);
const accessStatuses = new Set([401, 403, 404]);
const reconciliationErrors = new Set(["sure_pending", "sure_attempt_replaced", "sure_unavailable", "sure_unreadable", "sure_list_shape"]);
const manualErrors = new Set(["sure_receipt_conflict", "sure_payload_changed", "sure_page_limit", "sure_key_unavailable", "sure_rejected"]);
const deniedErrors = new Set(["sure_not_connected", "sure_account_unbound", "sure_permission", "sure_write_closed", "sure_binding_changed", "sure_connection_changed"]);
const jobIdFormat = /^[a-zA-Z0-9_-]{1,120}$/u;
const requestKeyFormat = /^[A-Za-z0-9:_-]{8,120}$/u;

function confirmedInput({ draftId, version, confirmDigest, key } = {}) {
  check(typeof draftId === "string" && jobIdFormat.test(draftId) && Number.isSafeInteger(version) &&
    version >= 1 && typeof confirmDigest === "string" && /^[a-f0-9]{64}$/u.test(confirmDigest),
  422, "confirmation_required", "须核对并提交该草稿的版本与确认摘要");
  check(typeof key === "string" && requestKeyFormat.test(key), 422, "invalid_idempotency_key", "请保留原操作编号后重试");
  return { draftId, version, confirmDigest, key };
}

function transition(job, now, patch, kind = patch.state ?? job.state) {
  const revision = job.revision + 1;
  return { ...job, ...patch, revision, updatedAt: now, events: [...job.events, {
    cursor: revision, state: patch.state ?? job.state, kind, at: now,
    ...(patch.reason ? { reason: patch.reason } : {}),
  }] };
}

function issue(error) {
  if (manualErrors.has(error.code)) return { state: "needs_review", reason: error.code };
  if (deniedErrors.has(error.code) || accessStatuses.has(error.status)) {
    return { state: "blocked_authorization", reason: "authorization_changed" };
  }
  if (reconciliationErrors.has(error.code) || error.status === 429 || error.status >= 500 || error.code === "ERR_SQLITE_ERROR") {
    return { state: "reconciling", reason: error.code === "sure_pending" ? "previous_attempt_active" : "upstream_or_storage_temporarily_unavailable" };
  }
  return { state: "needs_review", reason: error.status === 409 ? "confirmation_conflict" : "processing_needs_review" };
}

export function createAccountingJobs({
  store, finance, sure, enabled = false, clock = Date.now,
  leaseMs = 90_000, retryMs = 2_000, maxAttempts = 6,
} = {}) {
  check(Number.isSafeInteger(leaseMs) && leaseMs > 0 && Number.isSafeInteger(retryMs) && retryMs > 0 &&
    Number.isSafeInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 20,
  500, "invalid_accounting_jobs_settings", "账务任务参数不合法");
  const available = enabled && !!sure;
  const point = () => clock().valueOf();
  const iso = (time = point()) => new Date(time).toISOString();

  function locate(actor, id) {
    const job = typeof id === "string" && jobIdFormat.test(id) ? store.get(jobs, actor, id) : null;
    check(job, 404, "accounting_job_missing", "找不到本人的入账任务");
    return job;
  }

  function isVisible(operation) {
    try {
      operation();
      return true;
    } catch (error) {
      if (!accessStatuses.has(error.status)) throw error;
      return false;
    }
  }

  function visibleJob(actor, job) {
    const permitted = isVisible(() => finance.getDraft(actor, { draftId: job.draftId }));
    const id = job.id;
    const statusURL = "/v1/tasks/" + id;
    const summary = {
      id, task_id: id, status_url: statusURL, events_url: statusURL + "/events", type: "accounting_confirmation",
      state: permitted ? job.state : "blocked_authorization", createdAt: job.createdAt, updatedAt: job.updatedAt,
      attempt: job.attempt, outcomeUnknown: job.outcomeUnknown, cursor: job.revision,
    };
    if (!permitted) return { ...summary, reason: "authorization_changed" };
    const result = { ...summary, draftId: job.draftId, reason: job.reason, nextAttemptAt: job.nextAt ? iso(job.nextAt) : null };
    if (job.state !== "posted" || !isVisible(() => finance.getTransaction(actor, { receiptId: job.receiptId }))) return result;
    return { ...result, receiptId: job.receiptId, upstreamReceipt: job.remote?.id ?? null, balanceStatus: "awaiting_verification" };
  }

  function approval(actor, accountId) {
    const grant = finance.listGrants(actor).grants.find((row) => row.userId === actor && row.accountId === accountId);
    return grant ? { id: grant.id, version: grant.version } : null;
  }

  function verifyApproval(actor, job) {
    const current = approval(actor, job.accountId);
    check(current?.id === job.approval?.id && current?.version === job.approval?.version, 403,
      "accounting_authorization_changed", "原确认的账户授权已变化");
  }

  function save(actor, job) {
    if (closedStates.has(job.state)) store.remove(activeJobs, actor, job.id);
    return store.put(jobs, actor, job.id, job);
  }

  function prepare(actor, job) {
    verifyApproval(actor, job);
    const prepared = finance.prepareConfirmation(actor, {
      draftId: job.draftId, version: job.version, confirmDigest: job.confirmDigest, key: jobKey(job),
    });
    check(prepared.account.source === "sure" && prepared.account.id === job.accountId,
      409, "accounting_job_source_changed", "原确认不属于已连接的 Sure 账户");
    check(!job.confirmationId || job.confirmationId === prepared.id, 409, "accounting_job_confirmation_changed", "原确认编号已变化，需人工核对");
    return prepared;
  }

  function currentLease(actor, id, generation, now = point()) {
    const current = locate(actor, id);
    check(current.generation === generation && current.leaseUntil > now && current.state === "reconciling", 409,
      "accounting_lease_expired", "入账任务已交由新的工人处理");
    return current;
  }

  function claim(actor, id) {
    return store.transaction(() => {
      const current = store.get(jobs, actor, id);
      const now = point();
      if (!current || closedStates.has(current.state) || current.leaseUntil > now || current.nextAt > now) return null;
      if (current.attempt >= maxAttempts) {
        save(actor, transition(current, iso(now), { state: "needs_review", reason: "retry_limit_reached", leaseUntil: 0, nextAt: null }));
        return null;
      }
      return save(actor, transition(current, iso(now), {
        state: "reconciling", reason: null, generation: current.generation + 1,
        leaseUntil: now + leaseMs, nextAt: null, attempt: current.attempt + 1,
      }, "claimed"));
    });
  }

  function updateLease(actor, job, patch, kind) {
    return store.transaction(() => {
      const now = point();
      const current = currentLease(actor, job.id, job.generation, now);
      return save(actor, transition(current, iso(now), patch, kind));
    });
  }

  function settle(actor, job, prepared, receipt) {
    return store.transaction(() => {
      const now = point();
      const current = currentLease(actor, job.id, job.generation, now);
      check(current.confirmationId == null || current.confirmationId === prepared.id, 409,
        "accounting_job_confirmation_changed", "原确认编号已变化，需人工核对");
      verifyApproval(actor, current);
      const verifiedReceipt = receipt ?? current.remote;
      const posted = finance.confirmDraft(actor, {
        draftId: current.draftId, version: current.version, confirmDigest: current.confirmDigest, key: jobKey(current),
        ...(verifiedReceipt ? { remoteReceipt: verifiedReceipt } : {}),
      });
      const remote = posted.transaction?.remoteReceipt ?? verifiedReceipt;
      check(remote && (!current.remote || current.remote.id === remote.id), 409, "sure_receipt_conflict", "本地与原账凭证不一致，需人工核对");
      return save(actor, transition(current, iso(now), {
        state: "posted", confirmationId: prepared.id, receiptId: posted.receiptId,
        remote: current.remote ?? remote ?? null, leaseUntil: 0, nextAt: null, reason: null, outcomeUnknown: false,
      }));
    });
  }

  function recordFailure(actor, job, error, triedRemote) {
    if (error.code === "accounting_lease_expired") return { id: job.id, state: "lease_replaced" };
    return store.transaction(() => {
      const now = point();
      const latest = locate(actor, job.id);
      if (latest.generation !== job.generation || latest.leaseUntil <= now || latest.state !== "reconciling") {
        return { id: job.id, state: "lease_replaced" };
      }
      const failure = issue(error);
      const uncertain = failure.state === "reconciling";
      if (uncertain && latest.attempt >= maxAttempts) {
        failure.state = "needs_review";
        failure.reason = "retry_limit_reached";
      }
      const canRetry = failure.state === "reconciling";
      const nextAt = canRetry ? now + Math.min(300_000, retryMs * 2 ** (latest.attempt - 1)) : null;
      const outcomeUnknown = latest.remote ? false : latest.outcomeUnknown || (triedRemote && uncertain);
      save(actor, transition(latest, iso(now), {
        ...failure, leaseUntil: 0, nextAt, outcomeUnknown,
      }));
      return { id: job.id, state: failure.state, reason: failure.reason };
    });
  }

  async function dispatch(actor, job) {
    let triedRemote = false;
    try {
      currentLease(actor, job.id, job.generation);
      const prepared = prepare(actor, job);
      if (prepared.receiptId) return settle(actor, job, prepared, null);
      let receipt = job.remote;
      if (!receipt) {
        triedRemote = true;
        const beforeRead = () => {
          const current = currentLease(actor, job.id, job.generation);
          prepare(actor, current);
        };
        const beforeWrite = ({ remoteAccountId, externalId }) => store.transaction(() => {
          const now = point();
          const current = currentLease(actor, job.id, job.generation, now);
          const currentConfirmation = prepare(actor, current);
          check(!currentConfirmation.receiptId, 409, "accounting_job_already_posted", "本地已有原回执，请按原任务核对");
          check(!current.remoteSourceId || current.remoteSourceId === externalId,
            409, "sure_binding_changed", "原账来源编号已变化，请按原任务核对");
          save(actor, transition(current, iso(now), {
            confirmationId: currentConfirmation.id, remoteAccountId, remoteSourceId: externalId, outcomeUnknown: true,
          }, "upstream_write_started"));
        });
        const remote = await sure.writeConfirmed(actor, { ...prepared.fields, id: prepared.draftId,
          sourceKey: prepared.sourceKey,
        }, { beforeWrite, beforeRead, verifyDetail: true, expectedRemoteAccountId: job.remoteAccountId ?? prepared.account.externalAccountId });
        check(typeof remote?.id === "string" && remote.id.trim().length > 0 && remote.id.length <= 160 &&
          (remote.entryId == null || typeof remote.entryId === "string" && remote.entryId.length <= 160),
        503, "sure_unreadable", "Sure 回执无法读取，保留待核对");
        receipt = { id: remote.id, entryId: remote.entryId ?? null };
        updateLease(actor, job, { confirmationId: prepared.id, remote: receipt, outcomeUnknown: false }, "upstream_verified");
      }
      return settle(actor, job, prepared, receipt);
    } catch (error) {
      return recordFailure(actor, job, error, triedRemote);
    }
  }

  return {
    enabled: available,
    has(actor, id) { return typeof id === "string" && jobIdFormat.test(id) && !!store.get(jobs, actor, id); },
    hasRequest(actor, key) { return typeof key === "string" && requestKeyFormat.test(key) &&
      !!store.get("requests", actor, requestIndex(key)); },
    forDraft(actor, draftId) {
      const ref = typeof draftId === "string" && jobIdFormat.test(draftId) ? store.get(draftIndex, actor, draftId) : null;
      return ref ? visibleJob(actor, locate(actor, ref.id)) : null;
    },
    readDraftConfirmation(actor, rawInput) {
      const { draftId, version, confirmDigest } = confirmedInput(rawInput);
      const index = store.get(draftIndex, actor, draftId);
      if (!index) return null;
      const job = locate(actor, index.id);
      check(job.version === version && job.confirmDigest === confirmDigest, 409,
        "idempotency_conflict", "原草稿已受理，请使用同一个确认版本和任务编号");
      return visibleJob(actor, job);
    },
    readRequest(actor, rawInput) {
      const { key, ...input } = confirmedInput(rawInput);
      const previous = store.get("requests", actor, requestIndex(key));
      if (!previous) return null;
      check(previous.fingerprint === digest(input), 409, "idempotency_conflict", "相同确认编号已用于其他内容");
      return visibleJob(actor, locate(actor, previous.response));
    },
    submit(actor, rawInput) {
      check(available, 503, "accounting_jobs_disabled", "此环境尚未启用异步账务确认");
      const { key, ...input } = confirmedInput(rawInput);
      // Commit the recoverable intent before touching the separately stored finance draft.
      let created = false;
      function recordIntent() {
        const previous = store.get(draftIndex, actor, input.draftId);
        if (previous) {
          const prior = locate(actor, previous.id);
          check(prior.confirmDigest === input.confirmDigest && prior.version === input.version, 409,
            "idempotency_conflict", "原草稿已受理，请使用同一个确认版本和任务编号");
          return prior.id;
        }
        const status = sure.status(actor);
        check(status.writeEnabled, 403, "sure_write_closed", "当前环境的 Sure 写入未开启");
        check(status.connected, 409, "sure_not_connected", "请先连接本人的 Sure 账本");
        const draft = finance.getDraft(actor, { draftId: input.draftId });
        check(draft.version === input.version && draft.confirmDigest === input.confirmDigest, 409,
          "stale_confirmation", "原草稿已变化，请重新核对");
        if (finance.confirmationSource) {
          check(finance.confirmationSource(actor, input) === "sure", 422, "accounting_jobs_sure_only", "此路径仅用于已连接的 Sure 账户");
        }
        const timestamp = iso();
        const { accountId } = draft.fields;
        const job = { id: randomUUID(), ...input, accountId, approval: approval(actor, accountId), state: "queued", revision: 1, attempt: 0,
          generation: 0, outcomeUnknown: false, leaseUntil: 0, nextAt: null, reason: null,
          createdAt: timestamp, updatedAt: timestamp, events: [{ cursor: 1, state: "queued", kind: "queued", at: timestamp }],
        };
        store.put(jobs, actor, job.id, job);
        store.put(activeJobs, actor, job.id, { id: job.id });
        store.put(draftIndex, actor, input.draftId, { id: job.id });
        created = true;
        return job.id;
      }
      let id;
      try {
        id = store.once(actor, requestIndex(key), input, recordIntent);
      } catch (error) {
        if (error.code === "different_request") {
          throw new ServiceError(409, "idempotency_conflict", "相同确认编号已用于其他内容");
        }
        throw error;
      }
      if (created) {
        const intent = locate(actor, id);
        try {
          const frozen = prepare(actor, intent);
          store.transaction(() => {
            const current = locate(actor, id);
            if (current.state === "queued") {
              save(actor, transition(current, iso(), { confirmationId: frozen.id }, "confirmation_frozen"));
            }
          });
        } catch (error) {
          if (!(error.status < 500) || error.status === 429) return visibleJob(actor, locate(actor, id));
          store.transaction(() => {
            const current = locate(actor, id);
            if (current.state === "queued") {
              save(actor, transition(current, iso(), issue(error)));
            }
          });
          throw error;
        }
      }
      return visibleJob(actor, locate(actor, id));
    },
    read(actor, id) {
      return visibleJob(actor, locate(actor, id));
    },
    events(actor, id, { after = 0, limit = 40 } = {}) {
      after = after === "" || after === null ? 0 : Number(after);
      check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100,
        422, "invalid_task_cursor", "入账任务游标无效");
      const job = locate(actor, id);
      const allowed = isVisible(() => finance.getDraft(actor, { draftId: job.draftId }));
      if (!allowed) {
        return { events: after >= job.revision ? [] : [{ cursor: job.revision, state: "blocked_authorization", kind: "access_restricted", at: job.updatedAt }],
          cursor: job.revision, hasMore: false };
      }
      const subsequent = job.events.filter(({ cursor }) => cursor > after);
      const events = subsequent.slice(0, limit);
      return { events, cursor: events.at(-1)?.cursor ?? after, hasMore: subsequent.length > events.length };
    },
    async tick({ limit = 20 } = {}) {
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 422, "invalid_queue_limit", "每轮最多处理 100 项入账任务");
      if (!available) return { claimed: 0, posted: 0, unresolved: [] };
      const now = point();
      const runnable = store.owners(activeJobs).flatMap((actor) => store.list(activeJobs, actor)
        .map(({ id }) => store.get(jobs, actor, id))
        .filter((job) => job && !closedStates.has(job.state) && job.leaseUntil <= now && !(job.nextAt > now))
        .map(({ id, updatedAt }) => ({ actor, id, updatedAt })))
        .sort((first, second) => first.updatedAt.localeCompare(second.updatedAt));
      const result = { claimed: 0, posted: 0, unresolved: [] };
      for (const { actor, id } of runnable) {
        if (result.claimed >= limit) break;
        const job = claim(actor, id);
        if (!job) continue;
        result.claimed += 1;
        const outcome = await dispatch(actor, job);
        if (outcome.state === "posted") result.posted += 1;
        else result.unresolved.push({ id, state: outcome.state, reason: outcome.reason ?? null });
      }
      return result;
    },
  };
}
