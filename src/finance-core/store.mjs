import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fail } from "./common.mjs";

export class FinanceStore {
  #db;
  #select;
  #write;
  #insert;
  #map;
  #invite;
  #unmap;
  #uninvite;
  #selectTeam;
  #selectClub;
  #createTeam;
  #updateTeam;

  constructor(filename) {
    this.#db = new DatabaseSync(filename, { timeout: 5000 });
    if (filename !== ":memory:") chmodSync(filename, 0o600);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS finance_households (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL CHECK (json_valid(payload))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS finance_memberships (
        user_id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES finance_households(id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS finance_household_member
        ON finance_memberships(household_id);
      CREATE TABLE IF NOT EXISTS finance_teams (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL CHECK (json_valid(payload))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS finance_invitations (
        invite_hash TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES finance_households(id)
      ) STRICT;
    `);
    this.#select = this.#db.prepare("SELECT payload FROM finance_households WHERE id = ?");
    this.#write = this.#db.prepare("UPDATE finance_households SET payload = ? WHERE id = ?");
    this.#insert = this.#db.prepare("INSERT INTO finance_households (id, payload) VALUES (?, ?)");
    this.#map = this.#db.prepare("INSERT INTO finance_memberships (user_id, household_id) VALUES (?, ?)");
    this.#unmap = this.#db.prepare("DELETE FROM finance_memberships WHERE user_id = ? AND household_id = ?");
    this.#invite = this.#db.prepare("INSERT INTO finance_invitations (invite_hash, household_id) VALUES (?, ?)");
    this.#uninvite = this.#db.prepare("DELETE FROM finance_invitations WHERE invite_hash = ?");
    this.#selectTeam = this.#db.prepare("SELECT payload FROM finance_teams WHERE id = ?");
    this.#selectClub = this.#db.prepare("SELECT payload FROM finance_teams WHERE json_extract(payload, '$.inviteHash') = ?");
    this.#createTeam = this.#db.prepare("INSERT INTO finance_teams (id, payload) VALUES (?, ?)");
    this.#updateTeam = this.#db.prepare("UPDATE finance_teams SET payload = ? WHERE id = ?");
  }

  close() { this.#db.close(); }

  householdFor(userId) {
    return this.#db.prepare("SELECT household_id FROM finance_memberships WHERE user_id = ?").get(userId)?.household_id;
  }

  householdForInvitation(hash) {
    return this.#db.prepare("SELECT household_id FROM finance_invitations WHERE invite_hash = ?").get(hash)?.household_id;
  }

  household(id) {
    return JSON.parse(this.#select.get(id)?.payload ?? "null");
  }

  save(state) { this.#write.run(JSON.stringify(state), state.household.id); }
  insert(state) { this.#insert.run(state.household.id, JSON.stringify(state)); }
  addMember(userId, householdId) { this.#map.run(userId, householdId); }
  removeMember(userId, householdId) { this.#unmap.run(userId, householdId); }
  addInvitation(hash, householdId) { this.#invite.run(hash, householdId); }
  removeInvitation(hash) { this.#uninvite.run(hash); }

  team(id) { return JSON.parse(this.#selectTeam.get(id)?.payload ?? "null"); }
  teamForInvite(hash) { return JSON.parse(this.#selectClub.get(hash)?.payload ?? "null"); }
  insertTeam(team) { this.#createTeam.run(team.id, JSON.stringify(team)); }
  saveTeam(team) { this.#updateTeam.run(JSON.stringify(team), team.id); }

  transaction(write, apply) {
    try {
      this.#db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const result = apply();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      if ([5, 6].includes(error.errcode & 0xff)) {
        fail("ledger_unavailable", "账本正在处理另一笔操作，请保留原编号重试", 503);
      }
      throw error;
    }
  }
}
