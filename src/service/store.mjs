import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, openSync, closeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ServiceError } from "./error.mjs";

function initFile(file) {
  if (file === ":memory:") return;
  mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 });
  const descriptor = openSync(file, "a", 0o600);
  closeSync(descriptor);
  chmodSync(file, 0o600);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function digest(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export class Store {
  #db;
  #read;
  #list;
  #put;
  #remove;
  #owners;
  #clear;
  #removePrefix;
  #scrubLegacyMemoryResponses;
  #writing = false;

  constructor(file) {
    initFile(file);
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS product_records (
        namespace TEXT NOT NULL,
        owner TEXT NOT NULL,
        id TEXT NOT NULL,
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        PRIMARY KEY (namespace, owner, id)
      ) WITHOUT ROWID, STRICT;
    `);
    this.#read = this.#db.prepare("SELECT payload FROM product_records WHERE namespace=? AND owner=? AND id=?");
    this.#list = this.#db.prepare("SELECT payload FROM product_records WHERE namespace=? AND owner=? ORDER BY id");
    this.#put = this.#db.prepare(`INSERT INTO product_records(namespace, owner, id, payload)
      VALUES (?,?,?,?) ON CONFLICT(namespace,owner,id) DO UPDATE SET payload=excluded.payload`);
    this.#owners = this.#db.prepare("SELECT DISTINCT owner FROM product_records WHERE namespace=? ORDER BY owner");
    this.#clear = this.#db.prepare("DELETE FROM product_records WHERE namespace=? AND owner=?");
    this.#removePrefix = this.#db.prepare("DELETE FROM product_records WHERE namespace=? AND owner=? AND substr(id, 1, length(?))=?");
    this.#remove = this.#db.prepare("DELETE FROM product_records WHERE namespace=? AND owner=? AND id=?");
    this.#scrubLegacyMemoryResponses = this.#db.prepare(`UPDATE product_records
      SET payload=json_set(payload,'$.response',json_extract(payload,'$.response.id'))
      WHERE namespace='requests' AND owner=? AND id LIKE 'memory:%' AND json_type(payload,'$.response')='object'`);

  }

  get(namespace, owner, id) {
    const row = this.#read.get(namespace, owner, id);
    return row ? JSON.parse(row.payload) : undefined;
  }

  list(namespace, owner) {
    return this.#list.all(namespace, owner).map(({ payload }) => JSON.parse(payload));
  }

  owners(namespace) { return this.#owners.all(namespace).map(({ owner }) => owner); }

  put(namespace, owner, id, value) {
    this.#put.run(namespace, owner, id, JSON.stringify(value));
    return value;
  }

  remove(namespace, owner, id) {
    return this.#remove.run(namespace, owner, id).changes === 1;
  }

  clear(namespace, owner) { return this.#clear.run(namespace, owner).changes; }
  removePrefix(namespace, owner, prefix) { return this.#removePrefix.run(namespace, owner, prefix, prefix).changes; }

  transaction(callback) {
    if (this.#writing) return callback();
    this.#db.exec("BEGIN IMMEDIATE");
    this.#writing = true;
    try {
      const result = callback();
      if (result && typeof result.then === "function") throw new TypeError("SQLite transactions require synchronous callbacks");
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#writing = false;
    }
  }

  once(owner, key, input, callback) {
    if (typeof key !== "string" || !/^[A-Za-z0-9:_-]{8,160}$/.test(key)) {
      throw new ServiceError(422, "invalid_idempotency_key", "写入需要请求编号");
    }
    return this.transaction(() => {
      const fingerprint = digest(input);
      const existing = this.get("requests", owner, key);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new ServiceError(409, "different_request", "同一请求编号对应的内容已变化");
        }
        return existing.response;
      }
      const response = callback();
      this.put("requests", owner, key, { fingerprint, response });
      return response;
    });
  }

  scrubLegacyMemoryResponses(owner) { return this.#scrubLegacyMemoryResponses.run(owner).changes; }

  close() { this.#db.close(); }
}
