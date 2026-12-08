import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Duration, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../storage/record/index.js";
import { turnSendRequestDigest } from "../turn/storage/index.js";

import { reconcileSessionActivations } from "./activation.js";

const actorId = "actor_local_user";
const firstInstant = Date.parse("2026-08-10T09:00:00.000Z");

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-auto-resume-"));
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: root,
    transport: "unix",
  };
};

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Repository inspection is not used in recovery."),
  revalidate: () => Effect.void,
});

/** A Node whose stop is under way: a worker it interrupts leaves its request open. */
const stoppingNode = { stopping: Effect.succeed(true) };

/** One Node process: it opens the database, runs `use`, and ends with whatever was in flight. */
const inNode = <TValue, TError>(
  paths: ResolvedProfilePaths,
  use: (database: NodeDatabaseResource) => Effect.Effect<TValue, TError>,
  options: { readonly stopping?: Effect.Effect<boolean> } = {},
) =>
  Effect.acquireUseRelease(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
      options,
    ),
    use,
    (database) => database.release.pipe(Effect.orDie),
  );

/** A fresh runtime: it takes up the next queued turn, and its process ends with it in flight. */
const makeRuntime = (): PiManagedRuntimeService => ({
  activateSession: (input) =>
    Effect.gen(function* () {
      yield* input.onStarted({
        executableVersion: "managed-pi-worker/1",
        runtimeSessionId: `runtime_session_${input.sessionId}`,
        runtimeThreadId: `runtime_thread_${input.sessionId}`,
      });
      yield* input.turns.claimNext();
    }),
  interruptRunningTurn: () => Effect.die("No turn is live."),
  wakeSession: () => Effect.void,
});

/** What `reconcileBeforeAccept` does at a start: the Node's own cut, resume and request settling. */
const startNode = (paths: ResolvedProfilePaths) =>
  inNode(paths, (database) =>
    Effect.gen(function* () {
      yield* reconcileSessionActivations({
        database,
        inspector: healthyInspector,
        pi: makeRuntime(),
        runtime: {
          maiaVersion: "0.0.0-test",
          runtimeDirectory: paths.runtimeDirectory,
        },
      });
      yield* Effect.yieldNow;
    }),
  );

const withLimit = (autoResumeLimit: number) =>
  Effect.provideService(CurrentNodeSettings, {
    ...defaultNodeSettings,
    autoResumeLimit,
  });

const registerWorkspace = (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_resume_project",
    expectedRevision: "0" as const,
    name: "Resume",
    rootPath: "/repositories/resume",
  };
  return database
    .registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/resume/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    })
    .pipe(Effect.map((registered) => registered.workspace.id));
};

/** A Session with a live runtime, the state right before a Node stop. */
const createRunningSession = (database: NodeDatabaseResource) =>
  Effect.gen(function* () {
    const workspaceId = yield* registerWorkspace(database);
    const createParameters = {
      commandId: "command_resume_create",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const created = yield* database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    });
    const sessionId = created.session.id;
    const startParameters = {
      commandId: "command_resume_start",
      expectedRevision: "1" as const,
      sessionId,
    };
    yield* database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    });
    yield* database.claimQueuedSessionActivation(sessionId);
    yield* database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${sessionId}`,
      runtimeThreadId: `runtime_thread_${sessionId}`,
      sessionId,
    });
    return sessionId;
  });

let sent = 0;

/** A person's turn that the runtime has taken up; the next stop leaves it in flight. */
const workOn = (database: NodeDatabaseResource, sessionId: string) =>
  Effect.gen(function* () {
    sent += 1;
    const { session } = yield* database.showSession(sessionId);
    const parameters = {
      commandId: `command_work_${String(sent)}`,
      expectedRevision: session.revision,
      input: { text: "Refactor the parser.", type: "text" as const },
      sessionId,
    };
    const { turn } = yield* database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    });
    yield* database.claimNextQueuedTurn(sessionId);
    return turn.id;
  });

/** A person's message to a busy Session: it queues behind the turn the runtime holds. */
const queueFollowUp = (database: NodeDatabaseResource, sessionId: string) =>
  Effect.gen(function* () {
    const { session } = yield* database.showSession(sessionId);
    const parameters = {
      commandId: "command_follow_up",
      expectedRevision: session.revision,
      input: { text: "Also update the docs.", type: "text" as const },
      sessionId,
    };
    yield* database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    });
  });

const turnRows = Schema.Array(
  Schema.Struct({
    commandId: Schema.String,
    state: Schema.String,
    text: Schema.String,
    turnId: Schema.String,
  }),
);

/** The Session's turns in order, read through a second connection, as an operator would. */
const readTurns = (paths: ResolvedProfilePaths) =>
  Effect.sync(() => {
    const reader = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      return Schema.decodeUnknownSync(turnRows)(
        reader
          .prepare(
            `SELECT command_id AS commandId, state, input_text AS text, turn_id AS turnId
             FROM session_turns ORDER BY sequence`,
          )
          .all(),
      );
    } finally {
      reader.close();
    }
  });

const approvalRows = Schema.Array(
  Schema.Struct({
    approvalId: Schema.String,
    reason: Schema.NullOr(Schema.String),
    requestDigest: Schema.String,
    status: Schema.String,
    turnId: Schema.String,
  }),
);

/** The Session's requests in order, read through a second connection, as an operator would. */
const readApprovals = (paths: ResolvedProfilePaths) =>
  Effect.sync(() => {
    const reader = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      return Schema.decodeUnknownSync(approvalRows)(
        reader
          .prepare(
            `SELECT approval_id AS approvalId, json_extract(record_json, '$.resolution.reason') AS reason,
                    json_extract(record_json, '$.requestDigest') AS requestDigest, status, turn_id AS turnId
             FROM session_approvals ORDER BY created_at, approval_id`,
          )
          .all(),
      );
    } finally {
      reader.close();
    }
  });

/** Who sent each automatic resume, read from the command receipts. */
const readResumeActors = (paths: ResolvedProfilePaths) =>
  Effect.sync(() => {
    const reader = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      return Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ actorId: Schema.String })),
      )(
        reader
          .prepare(
            `SELECT DISTINCT actor_id AS actorId FROM command_receipts
             WHERE command_id LIKE 'auto-resume.%' AND method = 'turn.send'`,
          )
          .all(),
      );
    } finally {
      reader.close();
    }
  });

const scene = Effect.gen(function* () {
  sent = 0;
  yield* TestClock.setTime(firstInstant);
  const paths = yield* Effect.acquireRelease(
    Effect.promise(makePaths),
    (made) =>
      Effect.promise(() =>
        rm(made.stateDirectory, { force: true, recursive: true }),
      ),
  );
  const sessionId = yield* inNode(paths, createRunningSession);
  return { paths, sessionId };
});

const minutes = (count: number) => TestClock.adjust(Duration.minutes(count));

const notes = (rows: Schema.Schema.Type<typeof turnRows>) =>
  rows
    .filter((row) => row.commandId.startsWith("auto-resume."))
    .map((row) => row.text.split("\n")[0]);

/** A worker asks to push, then its Node ends; `stopping` tells how that end looks to the worker. */
const askThenEnd = (
  paths: ResolvedProfilePaths,
  sessionId: string,
  options: { readonly stopping?: Effect.Effect<boolean> },
) =>
  inNode(
    paths,
    (database) =>
      Effect.gen(function* () {
        const turnId = yield* workOn(database, sessionId);
        const { session } = yield* database.showSession(sessionId);
        const asked = yield* Effect.forkChild(
          database.approvals.ask({
            executor: EXECUTOR_IDS.claudeCode,
            forSessionOffered: false,
            kind: "command",
            reason: undefined,
            sessionId,
            summary: "git push origin feature",
            turnId,
            workspaceId: session.workspaceId,
          }),
        );
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(asked);
        return turnId;
      }),
    options,
  );

describe("a Session cut by a hard stop", () => {
  it.effect(
    "resumes with a note three times in an hour from durable state alone, and not a fourth",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { paths, sessionId } = yield* scene;
          const cutId = yield* inNode(paths, (database) =>
            workOn(database, sessionId),
          );

          // Each start is a new process with no memory of the one before.
          yield* minutes(10);
          yield* startNode(paths);
          const first = yield* readTurns(paths);
          expect(first.map(({ state }) => state)).toEqual([
            "outcome-unknown",
            "dispatching",
          ]);
          expect(first[1]).toMatchObject({
            commandId: `auto-resume.${cutId}`,
            text: expect.stringContaining(
              "Maia automatic resume 1 of 3 allowed in the last hour.",
            ),
          });

          yield* minutes(10);
          yield* startNode(paths);
          yield* minutes(10);
          yield* startNode(paths);
          const third = yield* readTurns(paths);
          expect(notes(third)).toEqual([
            "Maia automatic resume 1 of 3 allowed in the last hour.",
            "Maia automatic resume 2 of 3 allowed in the last hour.",
            "Maia automatic resume 3 of 3 allowed in the last hour.",
          ]);

          yield* minutes(10);
          yield* startNode(paths);
          const fourth = yield* readTurns(paths);
          expect(fourth).toHaveLength(4);
          expect(yield* readResumeActors(paths)).toEqual([{ actorId: "node" }]);
          expect(fourth.map(({ state }) => state)).toEqual([
            "outcome-unknown",
            "outcome-unknown",
            "outcome-unknown",
            "outcome-unknown",
          ]);
        }),
      ),
  );

  it.effect("resumes again once the first resume is an hour old", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { paths, sessionId } = yield* scene;
        yield* inNode(paths, (database) => workOn(database, sessionId));
        yield* Effect.forEach([10, 10, 10, 10], (step) =>
          minutes(step).pipe(Effect.andThen(startNode(paths))),
        );
        expect(notes(yield* readTurns(paths))).toHaveLength(3);

        // 69 minutes after the start: the first resume, made at minute 10, still counts.
        yield* minutes(29);
        yield* inNode(paths, (database) => workOn(database, sessionId));
        yield* startNode(paths);
        expect(notes(yield* readTurns(paths))).toHaveLength(3);

        yield* minutes(1);
        yield* inNode(paths, (database) => workOn(database, sessionId));
        yield* startNode(paths);
        expect(notes(yield* readTurns(paths))).toHaveLength(4);
      }),
    ),
  );

  it.effect(
    "runs the note before a message a person queued behind the cut turn, and the message after it, unchanged",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { paths, sessionId } = yield* scene;
          const cutId = yield* inNode(paths, (database) =>
            Effect.tap(workOn(database, sessionId), () =>
              queueFollowUp(database, sessionId),
            ),
          );

          yield* minutes(10);
          yield* startNode(paths);

          const rows = yield* readTurns(paths);
          expect(
            rows.map(({ commandId, state }) => ({ commandId, state })),
          ).toEqual([
            { commandId: "command_work_1", state: "outcome-unknown" },
            { commandId: `auto-resume.${cutId}`, state: "dispatching" },
            { commandId: "command_follow_up", state: "queued" },
          ]);
          expect(notes(rows)).toEqual([
            "Maia automatic resume 1 of 3 allowed in the last hour.",
          ]);
          expect(rows[2]?.text).toBe("Also update the docs.");
        }),
      ),
  );

  describe("with a request waiting for a person", () => {
    it.effect(
      "keeps the request open and leaves the Session for the person's answer",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            const cutId = yield* askThenEnd(paths, sessionId, stoppingNode);
            const [before] = yield* readApprovals(paths);

            yield* minutes(2);
            yield* startNode(paths);

            const rows = yield* readTurns(paths);
            expect(notes(rows)).toEqual([]);
            expect(rows.map(({ state }) => state)).toEqual(["outcome-unknown"]);
            expect(yield* readApprovals(paths)).toEqual([before]);
            expect(before).toMatchObject({ status: "pending", turnId: cutId });
          }),
        ),
    );

    it.effect("denies the request when its Session is not resumed", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { paths, sessionId } = yield* scene;
          yield* askThenEnd(paths, sessionId, stoppingNode);

          yield* minutes(2);
          yield* startNode(paths).pipe(withLimit(0));

          const rows = yield* readTurns(paths);
          expect(notes(rows)).toEqual([]);
          expect(rows.map(({ state }) => state)).toEqual(["outcome-unknown"]);
          expect(yield* readApprovals(paths)).toMatchObject([
            { reason: "The Node restarted before a person answered." },
          ]);
          expect(yield* readApprovals(paths)).toMatchObject([
            { status: "cancelled" },
          ]);
        }),
      ),
    );

    it.effect(
      "does not resume a Session whose request a turn end already cancelled",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            yield* askThenEnd(paths, sessionId, {});

            yield* minutes(2);
            yield* startNode(paths);

            const rows = yield* readTurns(paths);
            expect(notes(rows)).toEqual([]);
            expect(rows.map(({ state }) => state)).toEqual(["outcome-unknown"]);
            expect(yield* readApprovals(paths)).toMatchObject([
              { status: "cancelled" },
            ]);
          }),
        ),
    );

    it.effect(
      "keeps the request, and holds a message queued behind its turn until the request expires",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            const cutId = yield* askThenEnd(paths, sessionId, stoppingNode);
            yield* inNode(paths, (database) =>
              queueFollowUp(database, sessionId),
            );
            const [before] = yield* readApprovals(paths);

            yield* minutes(2);
            yield* startNode(paths);

            const states = () =>
              readTurns(paths).pipe(
                Effect.map((rows) =>
                  rows.map(({ commandId, state }) => ({ commandId, state })),
                ),
              );
            expect(yield* states()).toEqual([
              { commandId: "command_work_1", state: "outcome-unknown" },
              { commandId: "command_follow_up", state: "queued" },
            ]);
            expect(yield* readApprovals(paths)).toEqual([before]);
            expect(before).toMatchObject({ status: "pending", turnId: cutId });

            yield* minutes(9);
            yield* inNode(paths, (database) =>
              database.claimNextQueuedTurn(sessionId),
            );
            expect(yield* states()).toEqual([
              { commandId: "command_work_1", state: "outcome-unknown" },
              { commandId: "command_follow_up", state: "dispatching" },
            ]);
            expect((yield* readTurns(paths))[1]?.text).toBe(
              "Also update the docs.",
            );
          }),
        ),
    );

    it.effect(
      "resumes when the kept request expires unanswered after the start, the note before the held message",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            const cutId = yield* askThenEnd(paths, sessionId, stoppingNode);
            yield* inNode(paths, (database) =>
              queueFollowUp(database, sessionId),
            );
            yield* minutes(2);

            const claimed = yield* inNode(paths, (database) =>
              Effect.gen(function* () {
                yield* reconcileSessionActivations({
                  database,
                  inspector: healthyInspector,
                  pi: makeRuntime(),
                  runtime: {
                    maiaVersion: "0.0.0-test",
                    runtimeDirectory: paths.runtimeDirectory,
                  },
                });
                yield* Effect.forkChild(database.approvals.expireKept);
                yield* Effect.yieldNow;
                yield* minutes(9);
                const first = yield* database.claimNextQueuedTurn(sessionId);
                return first?.id;
              }),
            );

            const rows = yield* readTurns(paths);
            expect(rows.map(({ commandId }) => commandId)).toEqual([
              "command_work_1",
              `auto-resume.${cutId}`,
              "command_follow_up",
            ]);
            expect(claimed).toBe(rows[1]?.turnId);
            expect(rows[1]?.text).toContain("Maia automatic resume 1 of");
            expect(rows[2]?.state).toBe("queued");
            expect(yield* readApprovals(paths)).toMatchObject([
              { reason: "No person answered in time.", status: "expired" },
            ]);
          }),
        ),
    );

    it.effect(
      "resumes on the answer after the start reactivated the Session, the note before the held message",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            const cutId = yield* askThenEnd(paths, sessionId, stoppingNode);
            yield* inNode(paths, (database) =>
              queueFollowUp(database, sessionId),
            );
            const [asked] = yield* readApprovals(paths);
            yield* minutes(2);

            const claimed = yield* inNode(paths, (database) =>
              Effect.gen(function* () {
                yield* reconcileSessionActivations({
                  database,
                  inspector: healthyInspector,
                  pi: makeRuntime(),
                  runtime: {
                    maiaVersion: "0.0.0-test",
                    runtimeDirectory: paths.runtimeDirectory,
                  },
                });
                yield* Effect.yieldNow;
                yield* database.approvals.respond(actorId, {
                  approvalId: asked?.approvalId ?? "",
                  commandId: "command_answer_after_start",
                  decision: "approve",
                  requestDigest: asked?.requestDigest ?? "",
                });
                const first = yield* database.claimNextQueuedTurn(sessionId);
                return first?.id;
              }),
            );

            const rows = yield* readTurns(paths);
            expect(rows.map(({ commandId }) => commandId)).toEqual([
              "command_work_1",
              `auto-resume.${cutId}`,
              "command_follow_up",
            ]);
            expect(claimed).toBe(rows[1]?.turnId);
            expect(rows[2]?.state).toBe("queued");
          }),
        ),
    );

    it.effect(
      "closes a kept request that expired before the start, though a message is queued behind its turn",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { paths, sessionId } = yield* scene;
            const cutId = yield* askThenEnd(paths, sessionId, stoppingNode);
            yield* inNode(paths, (database) =>
              queueFollowUp(database, sessionId),
            );

            yield* minutes(11);
            yield* startNode(paths);

            expect(
              (yield* readTurns(paths)).map(({ commandId }) => commandId),
            ).toEqual([
              "command_work_1",
              `auto-resume.${cutId}`,
              "command_follow_up",
            ]);
            expect(yield* readApprovals(paths)).toMatchObject([
              { reason: "No person answered in time.", status: "expired" },
            ]);
          }),
        ),
    );

    it.effect("closes a kept request that expired before the start", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { paths, sessionId } = yield* scene;
          yield* askThenEnd(paths, sessionId, stoppingNode);

          yield* minutes(11);
          yield* startNode(paths);

          const rows = yield* readTurns(paths);
          expect(rows.map(({ state }) => state)).toEqual([
            "outcome-unknown",
            "dispatching",
          ]);
          expect(rows[1]?.text).not.toContain("git push origin feature");
          expect(yield* readApprovals(paths)).toMatchObject([
            { reason: "No person answered in time.", status: "expired" },
          ]);
        }),
      ),
    );
  });

  it.effect("stays cut when the setting turns automatic resumes off", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { paths, sessionId } = yield* scene;
        yield* inNode(paths, (database) => workOn(database, sessionId));

        yield* minutes(10);
        yield* startNode(paths).pipe(withLimit(0));

        const rows = yield* readTurns(paths);
        expect(rows.map(({ state }) => state)).toEqual(["outcome-unknown"]);
      }),
    ),
  );
});
