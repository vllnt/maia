import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestProject } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";
const later = "2026-10-03T11:00:00.000Z";
const agentId = `agent_${"a".repeat(32)}`;
const digest = `sha256:${"b".repeat(64)}`;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertAgent = (database: DatabaseSync, id = agentId): void => {
  seedSessionTestProject(database, "project_01");
  database
    .prepare(
      "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, 'project_01', ?)",
    )
    .run(id, now);
};

const insertRevision = (
  database: DatabaseSync,
  input: {
    readonly id?: string;
    readonly revision: number;
    readonly state?: string;
    readonly updatedAt?: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO agent_revisions(agent_id, revision, state, spec_json,
         content_digest, updated_at) VALUES (?, ?, ?, '{}', ?, ?)`,
    )
    .run(
      input.id ?? agentId,
      input.revision,
      input.state ?? "active",
      digest,
      input.updatedAt ?? now,
    );

describe("migration 63: Agent definitions", () => {
  it("adds the Agent tables to a database at version 62", () => {
    const database = openAt(62);
    expect(() => database.prepare("SELECT 1 FROM agents").get()).toThrow(
      /no such table/u,
    );
    applyMigrations(database, 63, now);
    ["agents", "agent_revisions", "agent_previews", "session_agents"].forEach(
      (table) => {
        expect(
          database.prepare(`SELECT 1 FROM ${table}`).get(),
        ).toBeUndefined();
      },
    );
  });

  it("keeps one open preview per actor and command and one per proof", () => {
    const database = openAt(63);
    const open = (actor: string, command: string, proof: string) =>
      database
        .prepare(
          `INSERT INTO agent_previews(actor_id, command_id, proof_digest, preview_json, expires_at)
           VALUES (?, ?, ?, '{}', ?)`,
        )
        .run(actor, command, proof, later);
    open("actor_a", "command_1", "proof_1");
    open("actor_b", "command_1", "proof_2");
    open("actor_a", "command_2", "proof_3");
    expect(() => open("actor_a", "command_1", "proof_4")).toThrow(
      /UNIQUE constraint failed/u,
    );
    expect(() => open("actor_b", "command_3", "proof_1")).toThrow(
      /UNIQUE constraint failed/u,
    );
  });

  it("refuses an Agent id that is not agent_ and 32 lowercase hex digits", () => {
    const database = openAt(63);
    [
      "agent_short",
      `agent_${"A".repeat(32)}`,
      `hold_${"a".repeat(32)}`,
    ].forEach((id) => {
      expect(() => {
        insertAgent(database, id);
      }).toThrow(/CHECK constraint failed/u);
    });
  });

  it("appends revisions one at a time, starting active", () => {
    const database = openAt(63);
    insertAgent(database);
    expect(() => insertRevision(database, { revision: 2 })).toThrow(
      /advance by one/u,
    );
    expect(() =>
      insertRevision(database, { revision: 1, state: "disabled" }),
    ).toThrow(/CHECK constraint failed/u);
    insertRevision(database, { revision: 1 });
    expect(() => insertRevision(database, { revision: 1 })).toThrow(
      /advance by one|UNIQUE|PRIMARY KEY/u,
    );
    insertRevision(database, { revision: 2, updatedAt: later });
    expect(() =>
      insertRevision(database, {
        revision: 3,
        updatedAt: "2026-10-03T09:00:00.000Z",
      }),
    ).toThrow(/cannot predate the Agent/u);
  });

  it("keeps a disabled Agent disabled", () => {
    const database = openAt(63);
    insertAgent(database);
    insertRevision(database, { revision: 1 });
    insertRevision(database, {
      revision: 2,
      state: "disabled",
      updatedAt: later,
    });
    expect(() =>
      insertRevision(database, { revision: 3, updatedAt: later }),
    ).toThrow(/stays disabled/u);
  });

  it("never rewrites or deletes an Agent or one of its revisions", () => {
    const database = openAt(63);
    insertAgent(database);
    insertRevision(database, { revision: 1 });
    expect(() =>
      database.prepare("UPDATE agent_revisions SET state = 'disabled'").run(),
    ).toThrow(/immutable/u);
    expect(() => database.prepare("DELETE FROM agent_revisions").run()).toThrow(
      /immutable/u,
    );
    expect(() =>
      database.prepare("UPDATE agents SET project_id = 'project_02'").run(),
    ).toThrow(/immutable/u);
    expect(() => database.prepare("DELETE FROM agents").run()).toThrow(
      /never deleted/u,
    );
  });

  it("binds a Session to one existing Agent revision", () => {
    const database = openAt(63);
    insertAgent(database);
    insertRevision(database, { revision: 1 });
    database.exec("PRAGMA foreign_keys = ON");
    const bind = (revision: number) =>
      database
        .prepare(
          `INSERT INTO session_agents(session_id, agent_id, agent_revision)
           VALUES ('session_1', ?, ?)`,
        )
        .run(agentId, revision);
    database.exec("BEGIN");
    // The revision check is immediate; the Session check waits for commit.
    expect(() => bind(2)).toThrow(/FOREIGN KEY constraint failed/u);
    expect(() => bind(1)).not.toThrow();
    database.exec("ROLLBACK");
  });
});
