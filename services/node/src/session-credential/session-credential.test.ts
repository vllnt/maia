import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Scope, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../testing/database.js";

import { makeSessionCredentialDatabaseOperations } from "./database-operations.js";
import { makeSessionCredentials } from "./service.js";

const origin = "http://127.0.0.1:41999";

/** A worker unless asked: a person's Session that names no role is an orchestrator (D-480). */
const createRunning = (
  database: DatabaseSync,
  commandId: string,
  role: "orchestrator" | "worker" = "worker",
): string => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    ...(role === "worker" ? { role } : { labels: { owner: commandId }, role }),
    workspaceId: "workspace_01",
  };
  const { session } = createSession(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  );
  setState(database, session.id, "running");
  return session.id;
};

const setState = (database: DatabaseSync, sessionId: string, state: string) => {
  database
    .prepare(
      "UPDATE sessions SET state = ?, revision = revision + 1 WHERE session_id = ?",
    )
    .run(state, sessionId);
};

const fixture = Effect.gen(function* () {
  const database = yield* Effect.acquireRelease(
    Effect.sync(makeSessionTestDatabase),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );
  const operations = makeSessionCredentialDatabaseOperations(
    database,
    yield* Semaphore.make(1),
  );
  const active = new Set<string>();
  const credentials = yield* makeSessionCredentials(operations, {
    activeSessions: Effect.sync(() => new Set(active)),
  });
  /** A launch in its own scope, closed by `end`, as a runtime's would be. */
  const launchIn = (sessionId: string) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      active.add(sessionId);
      const environment = yield* credentials
        .launchEnvironment(sessionId)
        .pipe(Scope.provide(scope));
      return {
        end: Scope.close(scope, Exit.void),
        environment,
        raw: Buffer.from(
          environment.MAIA_SESSION_CREDENTIAL ?? "",
          "base64url",
        ),
      };
    });
  const launch = launchIn;
  return { active, credentials, database, launch, launchIn };
});

const resolveCode = (
  credentials: Effect.Success<typeof fixture>["credentials"],
  raw: Uint8Array,
) =>
  credentials.resolve(raw).pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

it.effect(
  "a launch waits for the Node origin, then gets exactly its credential and the origin",
  () =>
    Effect.gen(function* () {
      const { credentials, database, launch } = yield* fixture;
      const sessionId = createRunning(database, "command_worker");
      const pending = yield* Effect.forkChild(launch(sessionId));
      yield* Effect.yieldNow;
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* credentials.publishOrigin(origin);
      const { environment, raw } = yield* Fiber.join(pending);
      expect(Object.keys(environment).sort()).toEqual([
        "MAIA_NODE_ORIGIN",
        "MAIA_SESSION_CREDENTIAL",
      ]);
      expect(environment.MAIA_NODE_ORIGIN).toBe(origin);
      expect(raw.byteLength).toBe(32);
      expect(yield* credentials.resolve(raw)).toMatchObject({
        depth: 1,
        projectId: "project_01",
        role: "worker",
        sessionId,
        workspaceId: "workspace_01",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "stores a digest and never the credential, and resolves the role a Session was created with",
  () =>
    Effect.gen(function* () {
      const { credentials, database, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_lead", "orchestrator");
      const { environment, raw } = yield* launch(sessionId);
      expect((yield* credentials.resolve(raw)).role).toBe("orchestrator");
      const encoded = environment.MAIA_SESSION_CREDENTIAL ?? "";
      const rows = JSON.stringify(
        database.prepare("SELECT * FROM session_credentials").all(),
      );
      expect(rows).not.toContain(encoded);
      expect(rows).not.toContain(raw.toString("hex"));
      expect(rows).toContain("sha256:");
    }).pipe(Effect.scoped),
);

it.effect(
  "a relaunch replaces the credential, and only the launch's own scope end revokes it",
  () =>
    Effect.gen(function* () {
      const { credentials, database, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_worker");
      const first = yield* launch(sessionId);
      const second = yield* launch(sessionId);
      expect(yield* resolveCode(credentials, first.raw)).toBe(
        "authentication_failed",
      );
      // The earlier runtime's late cleanup must not touch the relaunch's credential.
      yield* first.end;
      expect((yield* credentials.resolve(second.raw)).sessionId).toBe(
        sessionId,
      );
      yield* second.end;
      expect(yield* resolveCode(credentials, second.raw)).toBe(
        "authentication_failed",
      );
      expect(
        database
          .prepare(
            "SELECT state, end_reason AS reason FROM session_credentials ORDER BY issued_at, rowid",
          )
          .all(),
      ).toEqual([
        { reason: "replaced", state: "revoked" },
        { reason: "runtime_ended", state: "revoked" },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "fails closed for an ended, idle or stopping Session, after expiry and after a Node restart",
  () =>
    Effect.gen(function* () {
      const { credentials, database, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_worker");
      const { raw } = yield* launch(sessionId);
      const codes = yield* Effect.forEach(
        ["stopping", "idle", "stopped", "failed"],
        (state) =>
          Effect.suspend(() => {
            setState(database, sessionId, state);
            return resolveCode(credentials, raw);
          }),
      );
      expect(codes).toEqual(
        Array.from({ length: 4 }).fill("authentication_failed"),
      );
      setState(database, sessionId, "running");
      expect((yield* credentials.resolve(raw)).sessionId).toBe(sessionId);
      yield* TestClock.adjust("24 hours");
      expect(yield* resolveCode(credentials, raw)).toBe(
        "authentication_failed",
      );
      const other = createRunning(database, "command_other");
      const fresh = yield* launch(other);
      yield* credentials.revokeAtStart;
      expect(yield* resolveCode(credentials, fresh.raw)).toBe(
        "authentication_failed",
      );
      expect(yield* resolveCode(credentials, new Uint8Array(31).fill(1))).toBe(
        "authentication_failed",
      );
    }).pipe(Effect.scoped),
);

it.effect("a Session that ended gets no credential, so its launch fails", () =>
  Effect.gen(function* () {
    const { credentials, database, launch } = yield* fixture;
    yield* credentials.publishOrigin(origin);
    const sessionId = createRunning(database, "command_worker");
    setState(database, sessionId, "stopped");
    const failure = yield* Effect.flip(launch(sessionId));
    expect(failure.code).toBe("storage_conflict");
    expect(
      database
        .prepare("SELECT COUNT(*) AS count FROM session_credentials")
        .get(),
    ).toEqual({ count: 0 });
  }).pipe(Effect.scoped),
);

it.effect("resolves only while the Session holds a runtime slot", () =>
  Effect.gen(function* () {
    const { active, credentials, database, launch } = yield* fixture;
    yield* credentials.publishOrigin(origin);
    const sessionId = createRunning(database, "command_worker");
    const { raw } = yield* launch(sessionId);
    expect((yield* credentials.resolve(raw)).sessionId).toBe(sessionId);
    active.delete(sessionId);
    expect(yield* resolveCode(credentials, raw)).toBe("authentication_failed");
  }).pipe(Effect.scoped),
);

it.effect(
  "a credential one Node issued is refused on another, even beside a live orchestrator there (D-236, D-363)",
  () =>
    Effect.gen(function* () {
      const nodeA = yield* fixture;
      const nodeB = yield* fixture;
      yield* nodeA.credentials.publishOrigin(origin);
      yield* nodeB.credentials.publishOrigin("http://127.0.0.1:42999");
      const issued = yield* nodeA.launch(
        createRunning(nodeA.database, "command_lead", "orchestrator"),
      );
      const held = yield* nodeB.launch(
        createRunning(nodeB.database, "command_lead", "orchestrator"),
      );
      expect((yield* nodeA.credentials.resolve(issued.raw)).role).toBe(
        "orchestrator",
      );
      expect((yield* nodeB.credentials.resolve(held.raw)).role).toBe(
        "orchestrator",
      );
      expect(yield* resolveCode(nodeB.credentials, issued.raw)).toBe(
        "authentication_failed",
      );
    }).pipe(Effect.scoped),
);
