import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-23T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const sha = "a".repeat(64);
const digest = "b".repeat(64);

/** One plan and the active authorization it produced, as `integration apply` leaves them. */
const insertAuthorization = (database: DatabaseSync, revision: number) => {
  database
    .prepare(
      `INSERT INTO integration_authorization_plans(
        plan_id, integration, target_count, target_adapter, executable_path,
        executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, plan_json, plan_digest,
        plan_bytes, created_at, created_at_ms, expires_at, expires_at_ms
      ) VALUES ('plan_a', 'codex', 1, 'codex', '/opt/vendor/bin/cli', ?,
        'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', '{}', ?, 2, ?, 1000, ?,
        301000)`,
    )
    .run(sha, digest, now, now);
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        executable_path, executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
      ) VALUES (?, 'codex', 'active', 'plan_a', ?, '/opt/vendor/bin/cli', ?,
        'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', ?, ?)`,
    )
    .run(revision, digest, sha, now, now);
};

const policyOf = (database: DatabaseSync, revision: number) =>
  database
    .prepare(
      `SELECT update_policy AS policy, update_policy_revision AS policyRevision
       FROM integration_authorization_revisions WHERE authorization_revision = ?`,
    )
    .get(revision);

describe("migration 61: harness update policy", () => {
  it("gives every earlier authorization the default notify policy at revision 0", () => {
    const before = openAt(60);
    insertAuthorization(before, 1);
    applyMigrations(before, 61, now);
    expect(policyOf(before, 1)).toEqual({
      policy: "notify",
      policyRevision: 0,
    });
  });

  it("stores a policy name of lowercase letters and refuses anything else", () => {
    const database = openAt(61);
    insertAuthorization(database, 1);
    const set = (policy: string) =>
      database
        .prepare(
          `UPDATE integration_authorization_revisions
           SET update_policy = ? WHERE authorization_revision = 1`,
        )
        .run(policy);
    set("off");
    expect(policyOf(database, 1)).toEqual({ policy: "off", policyRevision: 0 });
    expect(() => set("")).toThrow(/CHECK constraint failed/u);
    expect(() => set("Auto")).toThrow(/CHECK constraint failed/u);
    expect(() => set("a;b")).toThrow(/CHECK constraint failed/u);
  });

  it("refuses a negative policy revision", () => {
    const database = openAt(61);
    insertAuthorization(database, 1);
    expect(() =>
      database
        .prepare(
          `UPDATE integration_authorization_revisions
           SET update_policy_revision = -1 WHERE authorization_revision = 1`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/u);
  });
});
