import { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";

import { seedSessionTestProject } from "../../session/storage/testing/database.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/migrations.js";
import type { PortProbe } from "../bind-probe.js";
import type { PortLeaseActor } from "../contract.js";
import type { PortLeaseRange } from "../policy.js";
import { makePortLeaseService } from "../service.js";
import { makePortLeaseStore } from "../store.js";

const seededAt = "2026-10-01T12:00:00.000Z";

export const operator: PortLeaseActor = {
  actorId: "actor_local_user",
  principalId: "client_local",
};

/** A migrated Node database, in memory unless the caller names a file. */
export const openPortLeaseDatabase = (path = ":memory:"): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, seededAt);
  return database;
};

export const insertSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  seedSessionTestProject(database, "project_ports", { recordedAt: seededAt });
  database
    .prepare(
      "INSERT OR IGNORE INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at) VALUES ('workspace_ports', 'project_ports', 'main', 'local-main', 'ready', 1, ?, ?)",
    )
    .run(seededAt, seededAt);
  database
    .prepare(
      "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES (?, 'workspace_ports', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)",
    )
    .run(sessionId, seededAt, seededAt);
};

/** Moves a Session to a durable state the way its lifecycle would. */
export const setSessionState = (
  database: DatabaseSync,
  sessionId: string,
  state: string,
): void => {
  database
    .prepare(
      "UPDATE sessions SET state = ?, revision = revision + 1 WHERE session_id = ?",
    )
    .run(state, sessionId);
};

/** Every port binds freely unless the test marks it busy; reads record no grant probe. */
export const fakeProbe = (busy: ReadonlySet<number> = new Set()) => {
  const probed: number[] = [];
  const observed: number[] = [];
  const probe: PortProbe = {
    free: (port) =>
      Effect.sync(() => {
        probed.push(port);
        return !busy.has(port);
      }).pipe(Effect.tap(() => Effect.yieldNow)),
    listening: (port) =>
      Effect.sync(() => {
        observed.push(port);
        return busy.has(port);
      }),
  };
  return { observed, probe, probed };
};

export const makeTestService = (input: {
  readonly database: DatabaseSync;
  readonly probe: PortProbe;
  readonly range?: PortLeaseRange;
  readonly ttlMilliseconds?: number;
}) =>
  Effect.gen(function* () {
    let next = 0;
    const semaphore = yield* Semaphore.make(1);
    return yield* makePortLeaseService({
      makeLeaseId: () => `port_lease_${String(++next)}`,
      probe: input.probe,
      range: input.range ?? { end: 41_009, start: 41_000 },
      reconcileIntervalMilliseconds: 1000,
      store: makePortLeaseStore({
        database: input.database,
        nodeEpoch: "instance_test",
        semaphore,
      }),
      ttlMilliseconds: input.ttlMilliseconds ?? 60_000,
    });
  });
