import { randomUUID } from "node:crypto";
import { cards, choose, packRun, restoreRun, rewind, simulationBridge, startRun } from "../game.mjs";
import { businessDate, localDay, requiredText, ServiceError } from "./error.mjs";

const allowedSnapshotField = "opening_balance_minor";
const gameNamespace = "game-runs";
const snapshotNamespace = "game-snapshots";
const cardById = new Map(cards.map((item) => [item.id, item]));
const localId = /^[a-zA-Z0-9-]{1,48}$/;
const only = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const exactlySnapshotField = (fields) => Array.isArray(fields) && fields.length === 1 && fields[0] === allowedSnapshotField;

function verifiedAccounts(finance, actor, accountIds) {
  const response = finance.getBalances(actor, { accountIds, purpose: "simulation" });
  const accounts = response.accounts.filter(({ kind, currency }) => kind === "cash" && currency === "CNY");
  if (accounts.length !== accountIds.length || !accountIds.every((id) => accounts.some((account) => account.id === id))) {
    throw new ServiceError(403, "snapshot_scope_lost", "来源账户当前不可用于演练");
  }
  return { accounts, asOf: response.asOf };
}

function scopeRemains(finance, actor, record) {
  if (!record.snapshot) return true;
  try {
    verifiedAccounts(finance, actor, record.snapshot.accountIds);
    return true;
  } catch (error) {
    if (error.status === 403 || error.status === 404) return false;
    throw error;
  }
}

function translate(make) {
  try {
    return make();
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      throw new ServiceError(422, "invalid_game_state", error.message);
    }
    throw error;
  }
}

function summarize(record, unavailable = false, receipt = null) {
  if (unavailable) {
    return { id: record.id, world: "simulation", status: "snapshot_revoked", message: "来源授权已失效，可以另开纯演示。" };
  }
  const { id, version, startsOn, source, branches, activeBranchId, snapshot } = record;
  const branch = branches.find((entry) => entry.id === activeBranchId);
  return {
    id, world: "simulation", version, startsOn, source, activeBranchId, authorizedAsOf: snapshot?.asOf ?? null,
    run: restoreRun(branch.run), branches: branches.map(({ id, parentId, startAt, run }) => ({
      id, parentId, startAt, status: restoreRun(run).status,
    })), ...(receipt && { receipt }),
  };
}

function createInput(body, finance, actor, store, check, clock) {
  const source = body.mode === "adopt_local" ? "adopted" : body.snapshot_id ? "snapshot" : body.script_id ? "self-entry" : "demonstration";
  if (source === "adopted") {
    check(only(body, ["mode", "local_save_id", "script_id", "script_version", "starting_inputs", "choices", "start_on"]),
      422, "unsupported_game_fields", "只能关联演练留存字段");
    check(typeof body.local_save_id === "string" && localId.test(body.local_save_id),
      422, "invalid_local_save_id", "需要有效的本地演练编号");
    check(Array.isArray(body.choices) && body.choices.length <= 32 &&
      body.choices.every((item) => item && typeof item === "object" && Object.keys(item).length === 2 &&
        Object.hasOwn(item, "node_id") && Object.hasOwn(item, "option_id")),
    422, "invalid_adopted_choices", "只接受已有演练节点和选项的列表");
    check(body.starting_inputs && typeof body.starting_inputs === "object" && !Array.isArray(body.starting_inputs),
      422, "invalid_adopted_inputs", "本地起点资料无效");
    const startsOn = businessDate(body.start_on ?? localDay(clock()));
    const run = translate(() => body.choices.reduce((state, item) => choose(state, item.node_id, item.option_id),
      startRun(body.script_id, body.starting_inputs, body.script_version)));
    return { startsOn, source, snapshot: null, localSaveId: body.local_save_id, run };
  }

  check(only(body, ["demo_id", "script_id", "start_on", "income_minor", "payday", "opening_balance_minor", "snapshot_id", "allowed_fields", "wish", "goal_minor", "same_day_order"]),
    422, "unsupported_game_fields", "开局只接受已知的演练字段");
  check(!(body.demo_id && (body.script_id || body.snapshot_id)), 422, "ambiguous_game_source", "请选择一个开局来源");
  const script = body.demo_id ?? body.script_id;
  const entry = cardById.get(script);
  check(entry, 422, "unknown_game_script", "这个演练卡还没有开放");
  let snapshot = null;
  const setup = {
    ...(body.income_minor !== undefined && { incomeMinor: body.income_minor }),
    ...(body.payday !== undefined && { payday: body.payday }),
    ...(body.same_day_order !== undefined && { sameDayOrder: body.same_day_order }),
    ...(body.opening_balance_minor !== undefined && { openingMinor: body.opening_balance_minor }),
    ...(body.wish !== undefined && { wish: body.wish }),
    ...(body.goal_minor !== undefined && { goalMinor: body.goal_minor }),
  };

  if (source === "snapshot") {
    check(entry.custom, 422, "snapshot_not_supported", "这张练习卡使用独立演练数字");
    check(exactlySnapshotField(body.allowed_fields) && body.opening_balance_minor === undefined,
      422, "invalid_snapshot_fields", "可以授权带入的字段仅限开户可用余额");
    const snapshotId = requiredText(body.snapshot_id, "快照编号");
    snapshot = store.get(snapshotNamespace, actor, snapshotId);
    check(snapshot, 404, "game_snapshot_not_found", "没有可用的演练起点");
    verifiedAccounts(finance, actor, snapshot.accountIds);
    setup.openingMinor = snapshot.openingMinor;
  } else if (body.allowed_fields !== undefined) {
    throw new ServiceError(422, "invalid_snapshot_fields", "独立演练不引用真实账务字段");
  }
  const startsOn = businessDate(body.start_on ?? localDay(clock()));
  return { startsOn, source, snapshot, run: translate(() => startRun(script, setup)) };
}

export function validateGameBridge({ store, finance, actor, sourceKey }) {
  if (!sourceKey.startsWith("cloud-game:")) return null;
  const match = /^cloud-game:([a-f0-9-]{36}):([a-f0-9-]{36}):([a-z0-9-]{1,36})$/i.exec(sourceKey);
  if (!match) throw new ServiceError(422, "invalid_cloud_intent", "这个计划缺少应核验的云端演练来源");
  const [, runId, branchId, eventId] = match;
  const record = store.get(gameNamespace, actor, runId);
  const branch = record?.branches.find(({ id }) => id === branchId);
  if (!branch || !scopeRemains(finance, actor, record)) {
    throw new ServiceError(403, "game_snapshot_revoked", "演练分支或账号授权已失效");
  }
  return translate(() => simulationBridge(restoreRun(branch.run), eventId, sourceKey));
}

export function registerGameRoutes({ route, resource, store, check, finance, clock = () => new Date() }) {
  const runPath = `/v1/game/runs/${resource("id")}`;
  function getRun(actor, id) {
    const record = store.get(gameNamespace, actor, id);
    check(record, 404, "game_run_not_found", "没有可见的演练");
    return record;
  }

  route("GET", "/v1/game/snapshot-options", ({ actor }) => {
    const result = finance.getBalances(actor, { purpose: "simulation" });
    return { accounts: result.accounts.filter(({ kind, currency }) => kind === "cash" && currency === "CNY")
      .map(({ id, name, availableMinor }) => ({ id, name, known: availableMinor !== null })) };
  });

  route("POST", "/v1/game/snapshots", async ({ actor, data, key }) => {
    const body = await data();
    check(only(body, ["account_ids", "allowed_fields"]) && exactlySnapshotField(body.allowed_fields),
      422, "invalid_snapshot_fields", "演练只可复制选中账户的可用余额");
    check(Array.isArray(body.account_ids) && body.account_ids.length > 0 && body.account_ids.length <= 10 &&
      body.account_ids.every((id) => typeof id === "string" && localId.test(id)) && new Set(body.account_ids).size === body.account_ids.length,
    422, "invalid_snapshot_scope", "请选择 1–10 个不同的账户");
    const { accounts, asOf } = verifiedAccounts(finance, actor, body.account_ids);
    const amounts = accounts.map(({ availableMinor }) => availableMinor);
    const openingMinor = amounts.includes(null) ? null : amounts.reduce((sum, value) => sum + value, 0);
    check(openingMinor === null || Number.isSafeInteger(openingMinor) && openingMinor >= 0,
      422, "invalid_snapshot_opening", "实账可用额须先整理，再建立演练起点");
    const id = store.once(actor, "game-snapshot:" + key(), body, () => {
      const snapshot = { id: randomUUID(), accountIds: body.account_ids, asOf, openingMinor };
      store.put(snapshotNamespace, actor, snapshot.id, snapshot);
      return snapshot.id;
    });
    const version = store.get(snapshotNamespace, actor, id);
    check(version, 410, "snapshot_erased", "原授权快照已清除，请重新选择账户");
    return { id: version.id, world: "simulation", asOf: version.asOf, allowed_fields: [allowedSnapshotField] };
  }, { status: 201 });

  route("POST", "/v1/game/runs", async ({ actor, data, key }) => {
    const body = await data();
    const { startsOn, source, snapshot, run, localSaveId } = createInput(body, finance, actor, store, check, clock);
    const id = store.once(actor, "game-run:" + key(), body, () => {
      const previous = localSaveId ? store.get("adopted-game-runs", actor, localSaveId) : null;
      if (previous) return previous.runId;
      const branch = { id: randomUUID(), parentId: null, startAt: null, run: packRun(run) };
      const record = { id: randomUUID(), version: 1, startsOn, source, snapshot,
        activeBranchId: branch.id, branches: [branch] };
      store.put(gameNamespace, actor, record.id, record);
      if (localSaveId) store.put("adopted-game-runs", actor, localSaveId, { runId: record.id });
      return record.id;
    });
    const record = getRun(actor, id);
    return summarize(record, !scopeRemains(finance, actor, record));
  }, { status: 201 });

  route("GET", runPath, ({ actor, params, url }) => {
    const record = getRun(actor, params.id);
    const allowed = scopeRemains(finance, actor, record);
    if (!allowed) return summarize(record, true);
    const branchId = url.searchParams.get("branch_id");
    if (!branchId) return summarize(record);
    check(record.branches.some(({ id }) => id === branchId), 404, "game_branch_not_found", "这个分支不在本局");
    return summarize({ ...record, activeBranchId: branchId });
  });

  route("POST", runPath + "/bridge-intents", async ({ actor, params, data }) => {
    const body = await data();
    check(only(body, ["branch_id", "event_id"]), 422, "invalid_game_bridge", "只接受原演练分支和行动编号");
    const branch = requiredText(body.branch_id, "分支编号");
    const event = requiredText(body.event_id, "行动编号");
    return validateGameBridge({ store, finance, actor, sourceKey: `cloud-game:${params.id}:${branch}:${event}` });
  });

  async function act(context, command, operation) {
    const { actor, params, data, key } = context;
    const body = await data();
    const current = getRun(actor, params.id);
    check(scopeRemains(finance, actor, current), 403, "game_snapshot_revoked", "来源授权已失效，可以另开纯演示");
    const receipt = store.once(actor, "game-" + command + ":" + key(), [params.id, body], () => {
      const record = getRun(actor, params.id);
      check(Number.isSafeInteger(body.expected_version) && body.expected_version === record.version,
        409, "game_version_conflict", "另一台设备已保存，请先读取最新进度");
      const branchId = body.branch_id ?? record.activeBranchId;
      const selected = record.branches.find(({ id }) => id === branchId);
      check(selected, 404, "game_branch_not_found", "这个分支不在本局");
      const mutation = operation(body, record, selected);
      const next = { ...record, ...mutation, version: record.version + 1 };
      store.put(gameNamespace, actor, record.id, next);
      return { version: next.version, branchId: next.activeBranchId };
    });
    const record = getRun(actor, params.id);
    return summarize(record, !scopeRemains(finance, actor, record), receipt);
  }

  route("POST", runPath + "/choices", (ctx) => act(ctx, "choice", (body, record, selected) => {
    check(only(body, ["expected_version", "branch_id", "node_id", "option_id"]),
      422, "unsupported_game_fields", "选择需要节点号、选项号和当前版本");
    const run = translate(() => choose(restoreRun(selected.run), body.node_id, body.option_id));
    return { activeBranchId: selected.id, branches: record.branches.map((branch) =>
      branch.id === selected.id ? { ...branch, run: packRun(run) } : branch) };
  }));

  route("POST", runPath + "/branches", (ctx) => act(ctx, "branch", (body, record, selected) => {
    check(only(body, ["expected_version", "branch_id", "savepoint_id", "mode", "conditions"]) &&
      ["from_choice", "from_payday", "new_scenario"].includes(body.mode),
    422, "invalid_game_branch", "请选择一次旧决定、发薪日或另一个情景");
    const source = restoreRun(selected.run);
    let startAt = "payday";
    if (body.mode === "from_choice") {
      check(Object.hasOwn(source.selections, body.savepoint_id),
        404, "game_savepoint_not_found", "这个节点不在本局已走过的选择中");
      startAt = body.savepoint_id;
    }
    if (body.mode === "new_scenario") {
      check(body.conditions && typeof body.conditions === "object" && !Array.isArray(body.conditions) &&
        only(body.conditions, ["variant", "lessonDays", "payday", "incomeMinor", "sameDayOrder"]),
      422, "invalid_game_conditions", "只接受所选演练卡的外部情景字段");
      startAt = "condition";
    } else {
      check(body.conditions === undefined, 422, "invalid_game_conditions", "修改外部条件需要新建情景");
    }
    const run = translate(() => body.mode === "from_choice" ? rewind(source, body.savepoint_id) :
      startRun(source.cardId, { ...packRun(source).input, ...body.conditions }, source.packVersion));
    const fresh = { id: randomUUID(), parentId: selected.id, startAt, run: packRun(run) };
    return { activeBranchId: fresh.id, branches: [...record.branches, fresh] };
  }), { status: 201 });
}
