import { randomUUID } from "node:crypto";
import { businessDate, check, ServiceError } from "./error.mjs";
import { clearRitualHistory } from "./ritual-game-routes.mjs";

const identifier = /^[A-Za-z0-9_-]{1,120}$/;
const ttlMinutes = 10;
const exportNamespace = "privacy-exports";
const erasureNamespace = "privacy-erasures";
const eraseRules = {
  simulation: { records: ["simulation-saves", "game-runs", "game-snapshots", "adopted-game-runs", "bridge-origins"] },
  memories: { records: ["memory"] },
  conversations: { records: ["conversations", "harness-tasks"] },
  statements: { records: ["statements"] },
};

function validFields(input, keys) {
  return input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).every((key) => keys.includes(key));
}

function exportInput(input) {
  check(validFields(input, ["include", "accountIds", "from", "to"]),
    422, "invalid_privacy_scope", "请选择获准的导出范围和日期");
  const { accountIds, from, to } = input;
  const scoped = accountIds != null || from != null || to != null;
  const include = input.include ?? (scoped ? ["finance"] : ["finance", "personal"]);
  check(Array.isArray(include) && include.length >= 1 && include.length <= 2 &&
    include.every((item) => item === "finance" || item === "personal") && new Set(include).size === include.length &&
    (!scoped || include.includes("finance")), 422, "invalid_privacy_scope", "请选择本人资料或获准账务");
  check(accountIds == null || Array.isArray(accountIds) && accountIds.length >= 1 && accountIds.length <= 100 &&
    accountIds.every((id) => typeof id === "string" && identifier.test(id)) && new Set(accountIds).size === accountIds.length,
  422, "invalid_export_accounts", "请选择一至一百个不同的获准账户");
  const first = from == null ? null : businessDate(from);
  const last = to == null ? null : businessDate(to);
  check(!first || !last || first <= last, 422, "invalid_date_range", "开始日期不能晚于结束日期");
  return { include: [...include].sort(), accountIds: accountIds == null ? null : [...accountIds].sort(), from: first, to: last };
}

function ownerId(actor) {
  check(typeof actor === "string" && identifier.test(actor), 401, "login_required", "请先进入个人空间");
  return actor;
}

function requestKey(key) {
  check(typeof key === "string" && /^[A-Za-z0-9:_-]{8,120}$/.test(key),
    422, "invalid_idempotency_key", "请保留原操作编号后重试");
  return key;
}

function fields(row, names) {
  return Object.fromEntries(names.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]));
}

function inPeriod(day, { from, to }) {
  return !from && !to || !!day && (!from || day >= from) && (!to || day <= to);
}

function permissionMissing(error) {
  return error.status === 403 || error.status === 404;
}

export function createPrivacyLifecycle({ store, finance, artifacts, clock = () => new Date() }) {
  function read(namespace, actor, id) {
    const who = ownerId(actor);
    const row = typeof id === "string" && identifier.test(id) ? store.get(namespace, who, id) : null;
    check(row, 404, "privacy_task_not_found", "找不到本人当前可以读取的任务");
    return row;
  }

  function authorizedAccounts(actor, selected = null) {
    try {
      const balances = finance.getBalances(actor, { accountIds: selected ?? undefined, purpose: "export" });
      return balances;
    } catch (error) {
      if (error.code === "no_household" && !selected?.length) return null;
      throw error;
    }
  }

  function captureScope(actor, input) {
    const balances = authorizedAccounts(actor, input.accountIds);
    if (!balances) return { accountIds: [], transactionAccounts: [] };
    const accountIds = balances.accounts.map(({ id }) => id).sort();
    check(accountIds.length <= 100, 422, "too_many_export_accounts", "单次最多导出一百个账户，请缩小范围");
    const { coverage } = finance.listTransactions(actor, { purpose: "export", limit: 1 });
    return { accountIds, transactionAccounts: coverage.accountIds.filter((id) => accountIds.includes(id)).sort() };
  }

  function verifyScope(actor, task) {
    try {
      const balances = authorizedAccounts(actor, task.accountIds);
      if (balances && task.transactionAccounts.length) {
        finance.listTransactions(actor, { accountIds: task.transactionAccounts, purpose: "export", limit: 1 });
      }
      return balances;
    } catch (error) {
      if (permissionMissing(error)) throw new ServiceError(404, "export_scope_lost", "账务授权已变化，请重新选择范围生成导出");
      throw error;
    }
  }

  function describe(task, state) {
    const url = "/v1/exports/" + task.id;
    return { id: task.id, state, createdAt: task.createdAt, expiresAt: task.expiresAt,
      statusUrl: url, ...(state === "ready" && { downloadUrl: url + "/download" }) };
  }

  function stateOf(actor, task) {
    if (task.expiresAt <= clock().toISOString()) return "expired";
    try {
      if (task.include.includes("finance")) verifyScope(actor, task);
      return "ready";
    } catch (error) {
      if (error.code === "export_scope_lost") return "restricted";
      throw error;
    }
  }

  function financialData(actor, task) {
    const balances = verifyScope(actor, task);
    if (!balances) return { status: "no_household", balances: null, transactions: [], drafts: [], plans: [], goals: [] };
    const { accountIds, transactionAccounts, from, to, accountRestricted } = task;
    const scope = new Set(accountIds);
    const detailScope = new Set(transactionAccounts);
    const exported = finance.exportFinance(actor, { accountIds: transactionAccounts, from, to });
    const drafts = finance.listDrafts(actor).drafts.filter(({ fields: value }) =>
      detailScope.has(value.accountId) && (!value.targetAccountId || detailScope.has(value.targetAccountId)) &&
      inPeriod(value.date, task)).map((row) => fields(row, ["id", "createdAt", "updatedAt", "status", "version", "fields", "receiptId"]));
    const receiptIds = new Set(exported.transactions.map(({ id }) => id));
    const plans = exported.plans.filter((row) => (row.accountId ? scope.has(row.accountId) : !accountRestricted) && inPeriod(row.date, task))
      .map((row) => row.actualReceiptIds.every((id) => receiptIds.has(id)) ? row :
        { ...row, actualReceiptIds: row.actualReceiptIds.filter((id) => receiptIds.has(id)), paidMinor: null, remainingMinor: null, review: null });
    const goals = from || to || accountRestricted ? [] : exported.goals.map((row) => ({
      ...fields(row, ["id", "name", "currency", "targetMinor", "deadline", "version", "updatedAt"]),
      allocations: row.allocations.filter(({ accountId }) => scope.has(accountId)).map((part) => ({
        ...fields(part, ["id", "goalId", "accountId", "amountMinor", "remainingMinor", "date", "at"]),
        sourceRef: receiptIds.has(part.sourceRef) ? part.sourceRef : null,
      })),
      hatches: row.hatches.filter(({ accountId }) => detailScope.has(accountId)).map((part) => ({
        ...fields(part, ["id", "goalId", "accountId", "amountMinor", "remainingMinor", "date", "at"]),
        reinvestmentReceiptId: receiptIds.has(part.reinvestmentReceiptId) ? part.reinvestmentReceiptId : null,
      })),
    }));
    const finalScope = verifyScope(actor, task);
    check(balances.version === exported.version && exported.version === finalScope?.version,
      409, "export_changed", "账务在生成期间变化，请保留编号重新下载");
    return { status: "available", coverage: { from, to, accountIds, transactionAccounts }, balances,
      transactions: exported.transactions, drafts, plans, goals };
  }

  function personalData(actor, task) {
    const profile = store.get("users", "auth", actor);
    const preferences = store.get("assistant-prefs", actor, "prefs") ?? { roleVoices: true, mediaConsent: false };
    const current = authorizedAccounts(actor);
    const allAuthorized = new Set(current?.accounts.map(({ id }) => id) ?? []);
    const allowed = task.include.includes("finance") ? new Set(task.accountIds.filter((id) => allAuthorized.has(id))) : allAuthorized;
    const statementScope = task.include.includes("finance") ? new Set(task.transactionAccounts) : new Set(
      current ? finance.listTransactions(actor, { purpose: "export", limit: 1 }).coverage.accountIds : [],
    );
    const accountScope = (accounts) => Array.isArray(accounts) && accounts.every((id) => allowed.has(id));
    const gameRuns = store.list("game-runs", actor).filter((row) => {
      if (!row.snapshot) return true;
      if (!accountScope(row.snapshot.accountIds)) return false;
      try {
        finance.getBalances(actor, { accountIds: row.snapshot.accountIds, purpose: "simulation" });
        return true;
      } catch (error) {
        if (permissionMissing(error)) return false;
        throw error;
      }
    })
      .map((row) => ({ ...fields(row, ["id", "version", "startsOn", "source", "activeBranchId"]),
        branches: row.snapshot ? row.branches.map((branch) => ({ ...fields(branch, ["id", "parentId", "startAt"]),
          run: fields(branch.run, ["cardId", "packVersion", "selections"]) })) : row.branches }));
    return {
      profile: profile ? fields(profile, ["id", "name", "email", "adult"]) : null,
      preferences: fields(preferences, ["roleVoices", "mediaConsent", "updatedAt"]),
      memories: store.list("memory", actor).map((row) => fields(row, ["id", "name", "value", "createdAt", "updatedAt"])),
      conversations: store.list("conversations", actor).map(({ id, version, turns }) => ({ id, version,
        turns: turns.map((turn) => fields(turn, ["id", "raw", "userText", "createdAt", "attachments"])) })),
      tasks: store.list("harness-tasks", actor).map((row) => ({ ...fields(row, ["id", "version", "createdAt", "status"]), text: row.input.text })),
      originals: artifacts?.list(actor).filter((row) => !row.accountId || statementScope.has(row.accountId)) ?? [],
      statementPreviews: store.list("statements", actor).filter((row) => !row.accountId || statementScope.has(row.accountId))
        .map((row) => fields(row, ["id", "createdAt", "accountId", "format", "rows", "totals"])),
      simulationSaves: store.list("simulation-saves", actor), gameRuns,
      ritualGame: store.get("ritual-state", "account:" + actor, "active") ?? null,
      mandates: store.list("mandates", actor).filter((row) => accountScope(row.accountIds))
        .map((row) => fields(row, ["id", "version", "status", "purposes", "accountIds", "schedule", "quietStart", "quietEnd", "expiresOn"])),
    };
  }

  return {
    createExport(actor, input = {}, key) {
      const who = ownerId(actor);
      const scope = exportInput(input);
      const id = store.once(who, "privacy-export:" + requestKey(key), scope, () => {
        const accountScope = scope.include.includes("finance") ? captureScope(who, scope) : { accountIds: [], transactionAccounts: [] };
        const start = clock();
        const task = { ...scope, ...accountScope, accountRestricted: scope.accountIds !== null, id: randomUUID(),
          createdAt: start.toISOString(), expiresAt: new Date(start.valueOf() + 60_000 * ttlMinutes).toISOString() };
        store.put(exportNamespace, who, task.id, task);
        return task.id;
      });
      return this.readExport(who, id);
    },

    readExport(actor, id) {
      const task = read(exportNamespace, actor, id);
      return describe(task, stateOf(actor, task));
    },

    downloadExport(actor, id) {
      return store.transaction(() => {
        const task = read(exportNamespace, actor, id);
        check(task.expiresAt > clock().toISOString(), 410, "export_expired", "导出下载已过期，请重新生成");
        const personal = task.include.includes("personal") ? personalData(actor, task) : undefined;
        const financial = task.include.includes("finance") ? financialData(actor, task) : undefined;
        return { formatVersion: 1, id: task.id, generatedAt: clock().toISOString(), expiresAt: task.expiresAt, financial, personal };
      });
    },

    requestErasure(actor, input, key) {
      const who = ownerId(actor);
      const scope = input?.scope;
      check(validFields(input, ["scope"]) && typeof scope === "string" && (Object.hasOwn(eraseRules, scope) || (scope === "artifacts" && artifacts)),
        422, "unsupported_erasure_scope", "请选择本人的演练、记忆、对话或账单预览资料");
      return store.once(who, "privacy-erasure:" + requestKey(key), { scope }, () => {
        const rule = eraseRules[scope];
        if (scope === "simulation") {
          for (const { id } of store.list("simulation-saves", who)) {
            store.put("deleted-simulation-saves", who, id, { id });
          }
        }
        const completed = scope === "artifacts" ? [{ namespace: "private-artifacts", removed: artifacts.eraseAll(who).length }] :
          rule.records.map((namespace) => ({ namespace, removed: store.clear(namespace, who) }));
        if (["simulation", "conversations", "memories"].includes(scope)) {
          const game = clearRitualHistory(store, "account:" + who, { memoriesOnly: scope === "memories" });
          if (game) completed.push({ namespace: "ritual-history", removed: 1 });
        }
        if (scope === "memories") store.scrubLegacyMemoryResponses(who);
        if (scope === "conversations") {
          for (const prefix of ["conversation:", "new-conversation:", "dialogue-turn:", "dialogue-new:"]) {
            store.removePrefix("requests", who, prefix);
          }
        }
          const removed = completed.reduce((total, row) => total + row.removed, 0);
        const receipt = { id: randomUUID(), scope, removed, state: "complete_locally", completed,
          completedAt: clock().toISOString(), retention: "已确认账务及其审计引用按账本规则保留",
          remaining: [{ scope: "backup", detail: "仅处理当前服务的数据，历史备份回放需独立核验。" }] };
        return store.put(erasureNamespace, who, receipt.id, receipt);
      });
    },

    readErasure(actor, id) { return read(erasureNamespace, actor, id); },
  };
}
