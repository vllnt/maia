import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/migrations.js";

import { makeProviderCredentialLeaseAuthority } from "./lease-authority.js";
import type { PrivateProviderPoolFile } from "./pool-file.js";
import { makeProviderPoolService } from "./service.js";

const now = Date.now();
const credential = (credentialId: string, available = true) => ({
  auth: {
    access: `access-${credentialId}`,
    accountId: `account-${credentialId}`,
    expires: now + 86_400_000,
    refresh: `refresh-${credentialId}`,
    type: "oauth" as const,
  },
  available,
  credentialId,
});
const pool = (
  credentials = [credential("credential_a")],
): PrivateProviderPoolFile => ({
  credentials,
  default: true,
  model: "openai/gpt",
  poolId: "pool_a",
  providerId: "openai",
  schemaVersion: 1,
});
const acquireInput = (operationId: string, sessionId = "session_a") => ({
  model: "openai/gpt",
  operationId,
  ownerKind: "pi-managed-session" as const,
  poolId: "pool_a",
  providerId: "openai",
  sessionId,
});
const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  runtime = "pi",
) => {
  const timestamp = new Date(now).toISOString();
  database
    .prepare(
      "INSERT OR IGNORE INTO projects(project_id, name, revision, created_at, updated_at) VALUES ('project_a', 'Project', 1, ?, ?)",
    )
    .run(timestamp, timestamp);
  database
    .prepare(
      "INSERT OR IGNORE INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at) VALUES ('workspace_a', 'project_a', 'Workspace', 'local-main', 'ready', 1, ?, ?)",
    )
    .run(timestamp, timestamp);
  database
    .prepare(
      "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES (?, 'workspace_a', 1, ?, ?, 'idle', 1, ?, ?)",
    )
    .run(
      sessionId,
      runtime,
      runtime === "pi" ? "pi-rpc" : "codex",
      timestamp,
      timestamp,
    );
};

describe("private provider credential lease authority", () => {
  let database: DatabaseSync;
  let pools: readonly PrivateProviderPoolFile[];
  let nextLease = 0;
  let authority: ReturnType<typeof makeProviderCredentialLeaseAuthority>;
  const roots: string[] = [];

  const makeAuthority = async () =>
    makeProviderCredentialLeaseAuthority({
      database,
      makeLeaseId: () => `lease_${String(++nextLease)}`,
      semaphore: await Effect.runPromise(Semaphore.make(1)),
      store: { list: Effect.sync(() => pools) },
    });

  beforeEach(async () => {
    database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(
      database,
      LATEST_SCHEMA_VERSION,
      new Date(now).toISOString(),
    );
    ["session_a", "session_b", "session_c"].forEach((id) => {
      insertSession(database, id);
    });
    pools = [pool()];
    authority = await makeAuthority();
  });
  afterEach(async () => {
    database.close();
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  it("serializes deterministic selection and enforces credential and session exclusivity", async () => {
    pools = [pool([credential("credential_a"), credential("credential_b")])];
    const [first, second] = await Promise.all([
      Effect.runPromise(authority.acquire(acquireInput("operation_1"))),
      Effect.runPromise(
        authority.acquire(acquireInput("operation_2", "session_b")),
      ),
    ]);
    expect([first.credentialId, second.credentialId]).toEqual([
      "credential_a",
      "credential_b",
    ]);
    await expect(
      Effect.runPromise(
        authority.acquire(acquireInput("operation_3", "session_c")),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await expect(
      Effect.runPromise(authority.acquire(acquireInput("operation_4"))),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("requires an exact durable pi session for acquire, hydrate, and release", async () => {
    database.exec("DROP TRIGGER sessions_fixed_pi_insert");
    insertSession(database, "session_codex", "codex");
    await expect(
      Effect.runPromise(
        authority.acquire(acquireInput("operation_1", "session_missing")),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await expect(
      Effect.runPromise(
        authority.acquire(acquireInput("operation_2", "session_codex")),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    const lease = await Effect.runPromise(
      authority.acquire(acquireInput("operation_3")),
    );
    database.exec("DROP TRIGGER sessions_runtime_profile_immutable");
    database
      .prepare(
        "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = 'session_a'",
      )
      .run();
    await expect(
      Effect.runPromise(
        authority.hydrate({
          credentialId: lease.credentialId,
          expectedFencingEpoch: 1,
          expectedRevision: 1,
          leaseId: lease.leaseId,
          model: lease.model,
          ownerKind: lease.ownerKind,
          poolId: lease.poolId,
          providerId: lease.providerId,
          sessionId: lease.sessionId,
        }),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await expect(
      Effect.runPromise(
        authority.release({
          expectedFencingEpoch: 1,
          expectedRevision: 1,
          leaseId: lease.leaseId,
          operationId: "release_1",
          ownerKind: lease.ownerKind,
          sessionId: lease.sessionId,
        }),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
  });

  it("binds global operation replay to method, digest, and lease", async () => {
    pools = [pool([credential("credential_a"), credential("credential_b")])];
    const input = acquireInput("operation_1");
    const lease = await Effect.runPromise(authority.acquire(input));
    const second = await Effect.runPromise(
      authority.acquire(acquireInput("operation_2", "session_b")),
    );
    expect(await Effect.runPromise(authority.acquire(input))).toEqual(lease);
    await expect(
      Effect.runPromise(authority.acquire({ ...input, model: "openai/other" })),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      Effect.runPromise(
        authority.release({
          expectedFencingEpoch: 1,
          expectedRevision: 1,
          leaseId: lease.leaseId,
          operationId: input.operationId,
          ownerKind: lease.ownerKind,
          sessionId: lease.sessionId,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const releaseOperationId = "release_global";
    await Effect.runPromise(
      authority.release({
        expectedFencingEpoch: 1,
        expectedRevision: 1,
        leaseId: lease.leaseId,
        operationId: releaseOperationId,
        ownerKind: lease.ownerKind,
        sessionId: lease.sessionId,
      }),
    );
    await expect(
      Effect.runPromise(
        authority.release({
          expectedFencingEpoch: 1,
          expectedRevision: 1,
          leaseId: second.leaseId,
          operationId: releaseOperationId,
          ownerKind: second.ownerKind,
          sessionId: second.sessionId,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM provider_credential_lease_operations WHERE operation_id = ?",
        )
        .get(releaseOperationId),
    ).toEqual({ count: 1 });
  });

  it("uses exact release CAS and idempotently replays release", async () => {
    const lease = await Effect.runPromise(
      authority.acquire(acquireInput("operation_1")),
    );
    const release = {
      expectedFencingEpoch: 1,
      expectedRevision: 1,
      leaseId: lease.leaseId,
      operationId: "release_1",
      ownerKind: lease.ownerKind,
      sessionId: lease.sessionId,
    };
    await expect(
      Effect.runPromise(
        authority.release({ ...release, expectedFencingEpoch: 2 }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const released = await Effect.runPromise(authority.release(release));
    expect(released).toMatchObject({
      fencingEpoch: 2,
      revision: 2,
      state: "released",
    });
    expect(await Effect.runPromise(authority.release(release))).toEqual(
      released,
    );
    await expect(
      Effect.runPromise(authority.release({ ...release, expectedRevision: 2 })),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      Effect.runPromise(
        authority.release({ ...release, expectedFencingEpoch: 2 }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("rejects malformed internal input generically before SQL", async () => {
    await expect(
      Effect.runPromise(
        authority.acquire({
          ...acquireInput("operation_1"),
          model: "invalid model with spaces",
        }),
      ),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: "The provider credential lease request is invalid.",
    });
    expect(
      database
        .prepare("SELECT count(*) AS count FROM provider_credential_leases")
        .get(),
    ).toEqual({ count: 0 });
  });

  it("reconciles persisted expiry after an actual file-backed database reopen", async () => {
    database.close();
    const root = await mkdtemp(join(tmpdir(), "maia-provider-lease-"));
    roots.push(root);
    const path = join(root, "node.sqlite");
    database = new DatabaseSync(path);
    configureDatabase(database);
    applyMigrations(
      database,
      LATEST_SCHEMA_VERSION,
      new Date(now).toISOString(),
    );
    insertSession(database, "session_a");
    authority = await makeAuthority();
    const lease = await Effect.runPromise(
      authority.acquire(acquireInput("operation_1")),
    );
    database
      .prepare(
        "UPDATE provider_credential_leases SET expires_at = ? WHERE lease_id = ?",
      )
      .run("2000-01-01T00:00:00.000Z", lease.leaseId);
    database.close();
    database = new DatabaseSync(path);
    configureDatabase(database);
    authority = await makeAuthority();
    expect(await Effect.runPromise(authority.reconcile)).toBe(1);
    expect(
      await Effect.runPromise(authority.acquire(acquireInput("operation_2"))),
    ).toMatchObject({ credentialId: "credential_a" });
  });

  it("fails closed on pool drift and counts only available IDs not actively leased", async () => {
    const lease = await Effect.runPromise(
      authority.acquire(acquireInput("operation_1")),
    );
    pools = [
      pool([credential("credential_a", false), credential("credential_b")]),
    ];
    expect(
      await Effect.runPromise(
        authority.acquire(acquireInput("operation_2", "session_b")),
      ),
    ).toMatchObject({ credentialId: "credential_b" });
    const result = await Effect.runPromise(
      makeProviderPoolService({ list: Effect.sync(() => pools) }, authority)
        .list,
    );
    expect(result.pools[0]).toMatchObject({
      availableCredentialCount: 0,
      credentialCount: 2,
    });
    pools = [pool([credential("credential_changed")])];
    await expect(
      Effect.runPromise(
        authority.hydrate({
          credentialId: lease.credentialId,
          expectedFencingEpoch: lease.fencingEpoch,
          expectedRevision: lease.revision,
          leaseId: lease.leaseId,
          model: lease.model,
          ownerKind: lease.ownerKind,
          poolId: lease.poolId,
          providerId: lease.providerId,
          sessionId: lease.sessionId,
        }),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("access-");
    expect(serialized).not.toContain("refresh-");
  });
});
