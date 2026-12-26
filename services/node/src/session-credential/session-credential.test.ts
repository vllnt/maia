import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, FileSystem, Scope, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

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
  const files = yield* FileSystem.FileSystem.pipe(
    Effect.provide(NodeFileSystem.layer),
  );
  const nodePrivateRoot = yield* files.makeTempDirectoryScoped();
  const active = new Set<string>();
  const credentials = yield* makeSessionCredentials(operations, {
    activeSessions: Effect.sync(() => new Set(active)),
    files,
    nodePrivateRoot,
  });
  /** The credential the file holds now, as the worker MCP server reads it. */
  const held = (path: string) =>
    files
      .readFileString(path)
      .pipe(Effect.map((encoded) => Buffer.from(encoded.trim(), "base64url")));
  /** A launch in its own scope, closed by `end`, as a runtime's would be. */
  const launch = (sessionId: string) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      active.add(sessionId);
      const launched = yield* credentials
        .launchCredential(sessionId)
        .pipe(Scope.provide(scope));
      return {
        end: Scope.close(scope, Exit.void),
        launched,
        raw: yield* held(launched.credentialFile),
      };
    });
  return {
    active,
    credentials,
    database,
    files,
    held,
    launch,
    nodePrivateRoot,
  };
});

const modeOf = (path: string): number => statSync(path).mode & 0o777;

const resolveCode = (
  credentials: Effect.Success<typeof fixture>["credentials"],
  raw: Uint8Array,
) =>
  credentials.resolve(raw).pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

it.effect(
  "a launch waits for the Node origin, then gets its credential file and the origin, never the credential",
  () =>
    Effect.gen(function* () {
      const { credentials, database, launch, nodePrivateRoot } = yield* fixture;
      const sessionId = createRunning(database, "command_worker");
      const pending = yield* Effect.forkChild(launch(sessionId));
      yield* Effect.yieldNow;
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* credentials.publishOrigin(origin);
      const { launched, raw } = yield* Fiber.join(pending);
      expect(launched).toEqual({
        credentialFile: join(
          nodePrivateRoot,
          "session-credentials",
          sessionId,
          "credential",
        ),
        origin,
      });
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
      const { raw } = yield* launch(sessionId);
      expect((yield* credentials.resolve(raw)).role).toBe("orchestrator");
      const encoded = raw.toString("base64url");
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
      const { credentials, database, held, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_worker");
      const first = yield* launch(sessionId);
      const second = yield* launch(sessionId);
      expect(yield* resolveCode(credentials, first.raw)).toBe(
        "authentication_failed",
      );
      // The earlier runtime's late cleanup must not touch the relaunch's credential or file.
      yield* first.end;
      expect((yield* credentials.resolve(second.raw)).sessionId).toBe(
        sessionId,
      );
      expect(yield* held(second.launched.credentialFile)).toEqual(second.raw);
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
  "writes the credential file 0600 in 0700 folders and removes it when the runtime ends (G1)",
  () =>
    Effect.gen(function* () {
      const { credentials, database, files, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_worker");
      const { end, launched, raw } = yield* launch(sessionId);
      const folder = dirname(launched.credentialFile);
      expect([
        modeOf(dirname(folder)),
        modeOf(folder),
        modeOf(launched.credentialFile),
      ]).toEqual([0o700, 0o700, 0o600]);
      expect(yield* files.readDirectory(folder)).toEqual(["credential"]);
      yield* end;
      expect(yield* files.exists(folder)).toBe(false);
      expect(yield* resolveCode(credentials, raw)).toBe(
        "authentication_failed",
      );
    }).pipe(Effect.scoped),
);

/**
 * The file's credential once a rotation the test clock woke has written it:
 * the write is real file I/O, so the read waits on the live clock, at most
 * five seconds.
 */
const heldOtherThan = (
  held: (path: string) => Effect.Effect<Buffer, unknown>,
  path: string,
  previous: Buffer,
): Effect.Effect<Buffer, unknown> => {
  const poll: Effect.Effect<Buffer, unknown> = Effect.flatMap(
    held(path),
    (current) =>
      current.equals(previous)
        ? Effect.andThen(Effect.sleep("10 millis"), poll)
        : Effect.succeed(current),
  );
  return TestClock.withLive(poll.pipe(Effect.timeout("5 seconds")));
};

it.effect(
  "replaces the credential and its file every 12 hours on the test clock, the old one revoked at once (G1)",
  () =>
    Effect.gen(function* () {
      const { credentials, database, held, launch } = yield* fixture;
      yield* credentials.publishOrigin(origin);
      const sessionId = createRunning(database, "command_worker");
      const { launched, raw } = yield* launch(sessionId);
      yield* TestClock.adjust("11 hours");
      expect(yield* held(launched.credentialFile)).toEqual(raw);
      yield* TestClock.adjust("1 hour");
      const rotated = yield* heldOtherThan(held, launched.credentialFile, raw);
      expect(rotated).not.toEqual(raw);
      expect(modeOf(launched.credentialFile)).toBe(0o600);
      expect(yield* resolveCode(credentials, raw)).toBe(
        "authentication_failed",
      );
      expect((yield* credentials.resolve(rotated)).sessionId).toBe(sessionId);
      // A rotated credential outlives the first one's 24-hour expiry.
      yield* TestClock.adjust("12 hours");
      const again = yield* heldOtherThan(
        held,
        launched.credentialFile,
        rotated,
      );
      expect((yield* credentials.resolve(again)).sessionId).toBe(sessionId);
      expect(
        database
          .prepare(
            "SELECT state, COALESCE(end_reason, '') AS reason FROM session_credentials ORDER BY issued_at, rowid",
          )
          .all(),
      ).toEqual([
        { reason: "replaced", state: "revoked" },
        { reason: "replaced", state: "revoked" },
        { reason: "", state: "active" },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a Node start removes every credential file it left behind", () =>
  Effect.gen(function* () {
    const { credentials, database, files, launch, nodePrivateRoot } =
      yield* fixture;
    yield* credentials.publishOrigin(origin);
    yield* launch(createRunning(database, "command_worker"));
    yield* credentials.revokeAtStart;
    expect(
      yield* files.exists(join(nodePrivateRoot, "session-credentials")),
    ).toBe(false);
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
    expect(failure).toMatchObject({ code: "storage_conflict" });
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
