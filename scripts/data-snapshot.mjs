#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const format = "chicken-egg-sqlite-pair-v1";
const manifestName = "snapshot.json";
const files = new Map([
  ["product.sqlite", ["product_records"]],
  ["finance.sqlite", ["finance_households", "finance_memberships", "finance_invitations", "finance_teams"]],
]);

async function entry(path) {
  try { return await lstat(path); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

async function existingDirectory(path) {
  const info = await lstat(path);
  if (!info.isDirectory()) throw new Error(`需要实际目录 ${path}`);
  return realpath(path);
}

async function fileDigest(path) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error(`需要实际文件 ${path}`);
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return { bytes: info.size, sha256: hash.digest("hex") };
}

async function sync(path) {
  const handle = await open(path, "r");
  try { await handle.sync(); }
  finally { await handle.close(); }
}

function assertDatabase(path, requiredTables, { normalize = false } = {}) {
  const reader = new DatabaseSync(path, { readOnly: !normalize });
  try {
    if (normalize) {
      const row = reader.prepare("PRAGMA journal_mode=DELETE").get();
      if (row.journal_mode !== "delete") throw new Error(`无法生成不依赖 WAL 的快照 ${path}`);
    }
    const integrity = reader.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error(`SQLite 完整性检查失败 ${path}`);
    const table = reader.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?");
    if (!requiredTables.every((name) => table.get(name))) throw new Error(`SQLite 数据表与产品不符 ${path}`);
  } finally { reader.close(); }
}

async function publish(source, destination, build) {
  const requested = resolve(destination);
  const parent = await realpath(dirname(requested));
  const target = join(parent, basename(requested));
  if (source === target || source.startsWith(target + sep) || target.startsWith(source + sep)) {
    throw new Error("备份来源与新目标需要使用互不包含的目录");
  }
  if (await entry(target)) throw new Error(`目标已经存在 ${target}`);
  const lockPath = join(parent, `.${basename(target)}.publish-lock`);
  const lock = await open(lockPath, "wx", 0o600);
  let stage;
  try {
    if (await entry(target)) throw new Error(`目标已经存在 ${target}`);
    stage = await mkdtemp(join(parent, `.${basename(target)}.staging-`));
    await chmod(stage, 0o700);
    const manifest = await build(stage);
    await sync(stage);
    if (await entry(target)) throw new Error(`目标已经存在 ${target}`);
    await rename(stage, target);
    stage = undefined;
    await sync(parent);
    return { directory: target, ...manifest };
  } finally {
    try { if (stage) await rm(stage, { recursive: true, force: true }); }
    finally {
      await lock.close();
      await rm(lockPath);
    }
  }
}

export async function createSnapshot(source, destination, { sourceStopped } = {}) {
  if (sourceStopped !== true) throw new Error("请先停止使用来源目录的产品服务和工人，再指定 --source-stopped");
  const origin = await existingDirectory(source);
  const guards = [];
  try {
    for (const name of files.keys()) {
      const path = join(origin, name);
      if (!(await lstat(path)).isFile()) throw new Error(`需要实际文件 ${path}`);
      const guard = new DatabaseSync(path);
      guards.push(guard);
      // Both write locks stay held for the complete pair. Operators also stop the application
      // so a logical product/finance operation cannot be in between its two SQLite commits.
      guard.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    }
    return await publish(origin, destination, async (stage) => {
      const manifest = { format, capturedAt: new Date().toISOString(), files: [] };
      for (const [name, tables] of files) {
        const from = join(origin, name);
        const to = join(stage, name);
        const placeholder = await open(to, "wx", 0o600);
        await placeholder.close();
        const sourceDb = new DatabaseSync(from, { readOnly: true });
        try { await backup(sourceDb, to); }
        finally { sourceDb.close(); }
        await chmod(to, 0o600);
        assertDatabase(to, tables, { normalize: true });
        manifest.files.push({ name, ...await fileDigest(to) });
        await sync(to);
      }
      const path = join(stage, manifestName);
      await writeFile(path, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      await sync(path);
      return manifest;
    });
  } finally {
    for (const guard of guards.reverse()) guard.close();
  }
}

async function verifiedManifest(origin) {
  const path = join(origin, manifestName);
  const info = await lstat(path);
  if (!info.isFile() || info.size > 8_000) throw new Error("快照清单无效");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (manifest?.format !== format || !Number.isFinite(Date.parse(manifest.capturedAt)) || !Array.isArray(manifest.files) ||
      manifest.files.length !== files.size || new Set(manifest.files.map((row) => row?.name)).size !== files.size ||
      manifest.files.some((row) => !files.has(row?.name) || !Number.isSafeInteger(row.bytes) || row.bytes < 1 ||
        typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.sha256))) throw new Error("快照清单无效");
  return manifest;
}

export async function restoreSnapshot(snapshot, destination) {
  const origin = await existingDirectory(snapshot);
  const manifest = await verifiedManifest(origin);
  return publish(origin, destination, async (stage) => {
    for (const record of manifest.files) {
      const file = join(origin, record.name);
      if (!(await lstat(file)).isFile()) throw new Error(`快照文件无效 ${record.name}`);
      const target = join(stage, record.name);
      await copyFile(file, target);
      await chmod(target, 0o600);
      const copied = await fileDigest(target);
      if (copied.bytes !== record.bytes || copied.sha256 !== record.sha256) throw new Error(`快照的字节数或 SHA-256 不符 ${record.name}`);
      assertDatabase(target, files.get(record.name));
      await sync(target);
    }
    return { format, capturedAt: manifest.capturedAt, restoredAt: new Date().toISOString(), files: manifest.files };
  });
}

async function main(args) {
  const [action, source, destination, flag, ...rest] = args;
  if (!source || !destination || rest.length || !(action === "backup" && flag === "--source-stopped" || action === "restore" && !flag)) {
    throw new Error("用法\nnode scripts/data-snapshot.mjs backup <数据目录> <新快照目录> --source-stopped\n" +
      "node scripts/data-snapshot.mjs restore <快照目录> <新恢复目录>");
  }
  const result = action === "backup" ? await createSnapshot(source, destination, { sourceStopped: true }) :
    await restoreSnapshot(source, destination);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
}
