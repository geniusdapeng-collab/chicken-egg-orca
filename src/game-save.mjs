import { amount, choose, compareRuns, packRun, restoreRun, rewind, startRun } from "./game.mjs";

export const SAVE_KEY = "chicken-egg.practice.v1";
export const STAMPS = Object.freeze({
  one: "第一次看懂账",
  two: "我还可以再选一次",
  three: "小鸡吃了第一口",
  four: "这枚蛋可以留下",
  family: "我家有主意",
});
const ID = /^[A-Za-z0-9-]{1,48}$/;
const id = () => crypto.randomUUID();

function record(value) {
  return value && Object.getPrototypeOf(value) === Object.prototype;
}

function fields(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const validId = (value) => typeof value === "string" && ID.test(value);
const isMinor = (value) => Number.isSafeInteger(value) && value > 0;

export function newSave() {
  return { schema: 1, revision: 0, activeId: null, runs: [], stamps: [], allocations: [], preferences: { roles: true } };
}

function update(save, patch) {
  return { ...save, ...patch, revision: save.revision + 1 };
}

export function validateSave(value) {
  if (!fields(value, ["schema", "revision", "activeId", "runs", "stamps", "allocations", "preferences"]) ||
    value.schema !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
    !Array.isArray(value.runs) || !Array.isArray(value.stamps) || !Array.isArray(value.allocations) ||
    !fields(value.preferences, ["roles"]) || typeof value.preferences.roles !== "boolean") {
    throw new TypeError("此文件不是第 1 版演练存档");
  }
  if (new Set(value.stamps).size !== value.stamps.length ||
      value.stamps.some((key) => !Object.hasOwn(STAMPS, key))) throw new TypeError("故事印章记录无效");

  const runs = new Map();
  const allBranchIds = new Set();
  for (const trial of value.runs) {
    if (!fields(trial, ["id", "active", "branches"]) || !validId(trial.id) || runs.has(trial.id) ||
        !Array.isArray(trial.branches) || trial.branches.length === 0) throw new TypeError("演练编号无效");
    const branches = new Map();
    for (const branch of trial.branches) {
      if (!fields(branch, ["id", "parentId", "startAt", "run"]) || !validId(branch.id) || allBranchIds.has(branch.id) ||
        !fields(branch.run, ["cardId", "packVersion", "input", "selections"]) ||
        ![null, "payday", "condition"].includes(branch.startAt) && !validId(branch.startAt)) {
        throw new TypeError("重生分支记录无效");
      }
      if (branches.size === 0) {
        if (branch.parentId !== null || branch.startAt !== null) throw new TypeError("演练的首局缺少起点");
      } else if (!branches.has(branch.parentId) || branch.startAt === null) {
        throw new TypeError("重生分支找不到来源");
      }
      const restored = restoreRun(branch.run);
      if (branches.size > 0) {
        const previous = branches.get(branch.parentId);
        if (previous.cardId !== restored.cardId || previous.packVersion !== restored.packVersion) {
          throw new TypeError("不能把不同演练卡拼成一个分支");
        }
        if (branch.startAt !== "condition") {
          const sameInput = JSON.stringify(packRun(previous).input) === JSON.stringify(packRun(restored).input);
          if (!sameInput) throw new TypeError("改盘面需要新建情景");
          if (branch.startAt !== "payday") {
            const prefix = rewind(previous, branch.startAt).selections;
            if (Object.entries(prefix).some(([key, option]) => restored.selections[key] !== option)) {
              throw new TypeError("分支修改了复活点之前的选项");
            }
          }
        }
      }
      branches.set(branch.id, restored);
      allBranchIds.add(branch.id);
    }
    if (!branches.has(trial.active)) throw new TypeError("演练缺少当前分支");
    runs.set(trial.id, branches);
  }
  if (value.activeId !== null && !runs.has(value.activeId)) throw new TypeError("无法找回上一次的演练");
  const allocations = new Map();
  let practiceUsed = 0;
  const allocationIds = new Set();
  for (const entry of value.allocations) {
    if (!fields(entry, ["id", "runId", "branchId", "minor"]) || !validId(entry.id) || !isMinor(entry.minor) ||
        allocationIds.has(entry.id)) throw new TypeError("模拟鸡舍的留存记录无效");
    allocationIds.add(entry.id);
    if (entry.runId === null && entry.branchId === null) {
      practiceUsed += entry.minor;
      if (practiceUsed > 6000) throw new RangeError("模拟练习金的分配额超过 60 元");
      continue;
    }
    const from = runs.get(entry.runId)?.get(entry.branchId);
    const spent = (allocations.get(entry.branchId) ?? 0) + entry.minor;
    if (from?.status !== "settled" || spent > from.balanceMinor) throw new RangeError("演练本金份额超过来源余额");
    allocations.set(entry.branchId, spent);
  }
  return value;
}

export function selectedRun(save, runId = save.activeId) {
  const group = save.runs.find((trial) => trial.id === runId);
  if (!group) return null;
  const active = group.branches.find((branch) => branch.id === group.active);
  return { group, active, run: restoreRun(active.run) };
}

export function addRun(save, cardId, input = {}, packVersion) {
  const root = { id: id(), parentId: null, startAt: null, run: packRun(startRun(cardId, input, packVersion)) };
  const trial = { id: id(), active: root.id, branches: [root] };
  return update(save, { activeId: trial.id, runs: [...save.runs, trial] });
}

function editTrial(save, active, fn) {
  return update(save, { runs: save.runs.map((trial) => trial.id === active ? fn(trial) : trial) });
}

export function selectRun(save, runId) {
  if (!save.runs.some((item) => item.id === runId)) throw new RangeError("这个演练已不在存档中");
  return save.activeId === runId ? save : update(save, { activeId: runId });
}

export function selectBranch(save, branchId) {
  const context = selectedRun(save);
  if (!context?.group.branches.some((branch) => branch.id === branchId)) throw new RangeError("这个重生分支已不在存档中");
  return editTrial(save, context.group.id, (group) => ({ ...group, active: branchId }));
}

export function chooseInSave(save, choiceId, optionId) {
  const { group, active, run } = selectedRun(save);
  const next = choose(run, choiceId, optionId);
  let result = editTrial(save, group.id, (trial) => ({ ...trial,
    branches: trial.branches.map((branch) => branch.id === active.id ? { ...branch, run: packRun(next) } : branch),
  }));
  // Existing family choices all count equally once the user sees and answers a settled decision.
  if (["F01", "F02", "F04", "F05"].includes(next.cardId) && ["settled", "shortfall"].includes(next.status)) {
    result = stamp(result, "family");
  }
  if (next.cardId === "Y01" && choiceId === "coat" && optionId === "reserve" && next.status === "settled") {
    const minor = Math.min(next.input.goalMinor ?? 0, next.balanceMinor ?? 0);
    if (minor > 0) {
      // The same choice on two devices retains one allocation per simulation branch.
      const entry = { id: active.id, runId: group.id, branchId: active.id, minor };
      result = update(result, { allocations: [...result.allocations, entry] });
    }
  }
  return result;
}

export function branchRun(save, startAt, settings = {}) {
  const { group, active, run } = selectedRun(save);
  const reset = startAt === "condition" || startAt === "payday";
  const setup = Object.fromEntries(Object.entries({ ...packRun(run).input, ...settings }).filter(([, value]) => value !== undefined));
  const branch = { id: id(), parentId: active.id, startAt,
    run: packRun(reset ? startRun(run.cardId, setup, run.packVersion) : rewind(run, startAt)) };
  return editTrial(save, group.id, (trial) => ({ ...trial, active: branch.id, branches: [...trial.branches, branch] }));
}

function stamp(save, key) {
  return save.stamps.includes(key) ? save : update(save, { stamps: [...save.stamps, key] });
}

export function openEvidence(save, kind, baseBranchId) {
  const context = selectedRun(save);
  if (kind === "allocation") {
    if (save.allocations.length > 0) return stamp(save, "three");
    return save;
  }
  if (!context || !["settled", "shortfall"].includes(context.run.status)) return save;
  const { group, run } = context;
  if (kind === "replay") return stamp(save, "one");
  if (kind !== "comparison") return save;
  const base = group.branches.find((branch) => branch.id === baseBranchId);
  if (!base) return save;
  const previous = restoreRun(base.run);
  if (!["settled", "shortfall"].includes(previous.status)) return save;
  const comparison = compareRuns(previous, run);
  if (!comparison.sameConditions || comparison.changes.length === 0) return save;
  const updated = stamp(save, "two");
  const dispositions = [run.selections.egg, previous.selections.egg];
  return run.cardId === "L01" && dispositions.includes("keep") && dispositions.includes("hatch")
    ? stamp(updated, "four") : updated;
}

export function allocationAvailable(save, practice = false, runId = save.activeId) {
  if (practice) {
    return 6000 - save.allocations.filter(({ runId }) => runId === null).reduce((sum, entry) => sum + entry.minor, 0);
  }
  const context = selectedRun(save, runId);
  if (!context || context.run.status !== "settled") return 0;
  const { active, run } = context;
  return run.balanceMinor - save.allocations.filter(({ branchId }) => branchId === active.id).reduce((sum, entry) => sum + entry.minor, 0);
}

export function allocateSimulation(save, minor, practice = false, runId = save.activeId) {
  const available = allocationAvailable(save, practice, runId);
  if (!isMinor(minor) || minor > available) {
    throw new RangeError("留给小鸡的金额必须在可分配的 " + amount(available) + " 内");
  }
  const context = selectedRun(save, runId);
  const entry = { id: id(), runId: practice ? null : context.group.id, branchId: practice ? null : context.active.id, minor };
  return update(save, { allocations: [...save.allocations, entry] });
}

export function setRoles(save, enabled) {
  return update(save, { preferences: { roles: Boolean(enabled) } });
}

export function mergeSaves(remote, local) {
  validateSave(remote);
  validateSave(local);
  const runs = remote.runs.map((trial) => ({ ...trial, branches: [...trial.branches] }));
  const branchMap = new Map();
  for (const incoming of local.runs) {
    const group = runs.find((trial) => trial.id === incoming.id);
    if (!group) {
      runs.push(incoming);
      for (const branch of incoming.branches) branchMap.set(branch.id, branch.id);
      continue;
    }
    const same = JSON.stringify(group.branches[0].run.input) === JSON.stringify(incoming.branches[0].run.input);
    if (!same) throw new TypeError("两个存档使用了同一编号，但开局资料不同");
    for (const source of incoming.branches) {
      const matches = group.branches.find((branch) => branch.id === source.id);
      if (matches && JSON.stringify(matches.run) === JSON.stringify(source.run)) {
        branchMap.set(source.id, source.id);
        continue;
      }
      if (matches) {
        const fork = { ...source, id: id(), parentId: group.branches[0].id, startAt: "payday" };
        group.branches.push(fork);
        branchMap.set(source.id, fork.id);
        continue;
      }
      group.branches.push({ ...source, parentId: branchMap.get(source.parentId) ?? source.parentId });
      branchMap.set(source.id, source.id);
    }
  }
  const merged = { ...remote, revision: Math.max(remote.revision, local.revision) + 1, runs,
    activeId: remote.activeId ?? local.activeId, stamps: [...new Set([...remote.stamps, ...local.stamps])] };
  const allocations = new Map(remote.allocations.map((item) => [item.id, item]));
  for (const source of local.allocations) {
    const branchId = branchMap.get(source.branchId) ?? source.branchId;
    const allocationId = source.id === source.branchId ? branchId : source.id;
    if (allocations.has(allocationId)) continue;
    const item = { ...source, id: allocationId, branchId };
    const sum = [...allocations.values()].filter(({ runId, branchId }) =>
      runId === item.runId && branchId === item.branchId).reduce((a, next) => a + next.minor, 0);
    const trial = runs.find(({ id: runId }) => runId === item.runId);
    const branch = trial?.branches.find(({ id: branchId }) => branchId === item.branchId);
    const limit = branch ? restoreRun(branch.run).balanceMinor : 6000;
    // Duplicate disjoint allocations from two devices must never overstate the available source.
    if (sum + item.minor <= limit) allocations.set(item.id, item);
  }
  merged.allocations = [...allocations.values()];
  return validateSave(merged);
}
