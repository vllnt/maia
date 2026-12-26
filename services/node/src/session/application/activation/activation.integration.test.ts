import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeConversationRuntimeService,
  type SessionConversation,
} from "../../../harness/conversation/index.js";
import type { PiManagedSessionActivationInput } from "../../../harness/pi-managed/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import { makeProcessExitError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../../settings/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../../storage/record/index.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";
import { executeSessionRequest } from "../requests/index.js";

import {
  reconcileSessionActivations,
  scheduleResumedSession,
} from "./activation.js";

const actorId = "actor_local_user";

type ReadySession = {
  readonly sessionId: string;
};

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-activation-application-"));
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

const registerWorkspace = async (
  database: NodeDatabaseResource,
): Promise<string> => {
  const parameters = {
    commandId: "command_activation_project",
    expectedRevision: "0" as const,
    name: "Activation",
    rootPath: "/repositories/activation",
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/activation/.git",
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
    }),
  );
  return registered.workspace.id;
};

const createReadySession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
  suffix: string,
): Promise<ReadySession> => {
  const createParameters = {
    commandId: `command_activation_create_${suffix}`,
    expectedRevision: "0" as const,
    workspaceId,
  };
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: `command_activation_start_${suffix}`,
    expectedRevision: "1" as const,
    sessionId: created.session.id,
  };
  await Effect.runPromise(
    database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    }),
  );
  await Effect.runPromise(
    database.claimQueuedSessionActivation(created.session.id),
  );
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${suffix}`,
      runtimeThreadId: `runtime_thread_${suffix}`,
      sessionId: created.session.id,
    }),
  );
  return { sessionId: created.session.id };
};

const queueTurn = async (
  database: NodeDatabaseResource,
  sessionId: string,
): Promise<string> => {
  const parameters = {
    commandId: "command_activation_queued_turn",
    expectedRevision: "3" as const,
    input: { text: "Remain queued during recovery.", type: "text" as const },
    sessionId,
  };
  const sent = await Effect.runPromise(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
  return sent.turn.id;
};

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Repository inspection is not used in recovery."),
  revalidate: () => Effect.void,
});

const runtime = (paths: ResolvedProfilePaths) => ({
  maiaVersion: "0.0.0-test",
  runtimeDirectory: paths.runtimeDirectory,
});

let database: NodeDatabaseResource | undefined;
let paths: ResolvedProfilePaths | undefined;

afterEach(async () => {
  if (database !== undefined) await Effect.runPromise(database.release);
  if (paths !== undefined) {
    await rm(paths.stateDirectory, { force: true, recursive: true });
  }
  database = undefined;
  paths = undefined;
});

beforeEach(async () => {
  paths = await makePaths();
  database = await Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
});

const sendTurns = (
  target: NodeDatabaseResource,
  sessionId: string,
  count: number,
) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) => {
      const parameters = {
        commandId: `command_handoff_${String(index)}`,
        expectedRevision: String(3 + index),
        input: { text: `Prompt ${String(index)}`, type: "text" as const },
        sessionId,
      };
      return target
        .sendTurn({
          actorId,
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        })
        .pipe(Effect.map(({ turn }) => turn.id));
    },
  );

/** Resume requests sent, in order, to a recovering Session whose first try hangs while it opens. */
const resumesDuringOpen = async (
  requests: readonly { commandId: string; stale?: boolean }[],
) => {
  if (database === undefined || paths === undefined) throw new Error("setup");
  const activeDatabase = database;
  const activePaths = paths;
  const workspaceId = await registerWorkspace(activeDatabase);
  const { sessionId } = await createReadySession(
    activeDatabase,
    workspaceId,
    "resumed_twice",
  );
  const cancelled: number[] = [];
  let opens = 0;
  const open = Effect.suspend(() => {
    opens += 1;
    const count = opens;
    return Effect.never.pipe(
      Effect.onInterrupt(() => Effect.sync(() => cancelled.push(count))),
    );
  });
  const run = Effect.scoped(
    Effect.gen(function* () {
      const pi =
        yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
          {
            executableVersion: "0.147.0",
            openConversation: () => open,
            runtimeName: "test_runtime",
          },
          { requestIdFor: (turnId) => `runtime.${turnId}` },
        );
      const services = {
        database: activeDatabase,
        inspector: healthyInspector,
        pi,
        runtime: runtime(activePaths),
      };
      yield* reconcileSessionActivations(services);
      yield* Effect.yieldNow;
      const { session } = yield* activeDatabase.showSession(sessionId);
      const outcomes = yield* Effect.forEach(requests, (request) =>
        executeSessionRequest(services, {
          method: "session.resume",
          parameters: {
            commandId: request.commandId,
            expectedRevision: request.stale ? "1" : session.revision,
            sessionId,
          },
        }).pipe(
          Effect.map(() => "resumed"),
          Effect.catch((error) => Effect.succeed(error.code)),
          Effect.tap(() => Effect.yieldNow),
        ),
      );
      // Read before the scope ends, which cancels whatever still opens.
      return { cancelled: [...cancelled], opens, outcomes };
    }),
  ).pipe(Effect.provide(TestClock.layer()));
  return Effect.runPromise(run);
};

describe("session activation retries after a runtime process ends", () => {
  it("keeps a Session recovering, with its identity and thread, when every resume of its runtime process ends", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const { sessionId } = await createReadySession(
      activeDatabase,
      workspaceId,
      "saturated",
    );
    const queuedTurnId = await queueTurn(activeDatabase, sessionId);
    const attempts: string[] = [];
    const resume = Effect.scoped(
      Effect.gen(function* () {
        const pi =
          yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
            {
              executableVersion: "0.147.0",
              openConversation: ({ activation }) =>
                Effect.suspend(() => {
                  attempts.push(activation.request.kind);
                  return Effect.fail(
                    makeProcessExitError(
                      "The Codex process host reported run/resource_exhausted: output_saturated.",
                    ),
                  );
                }),
              runtimeName: "test_runtime",
            },
            { requestIdFor: (turnId) => `runtime.${turnId}` },
          );
        yield* reconcileSessionActivations({
          database: activeDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(activePaths),
        });
        yield* Effect.forEach(Array.from({ length: 8 }), () =>
          Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
        );
      }),
    ).pipe(Effect.provide(TestClock.layer()));
    await Effect.runPromise(resume);

    const shown = await Effect.runPromise(
      activeDatabase.showSession(sessionId),
    );
    const turn = await Effect.runPromise(activeDatabase.showTurn(queuedTurnId));
    const recovering = await Effect.runPromise(
      activeDatabase.listSessionActivations("recovering", 10),
    );
    expect(attempts).toEqual(["resume", "resume", "resume", "resume"]);
    expect(shown.session).toMatchObject({ id: sessionId, state: "recovering" });
    expect(turn.turn.state).toBe("queued");
    expect(recovering).toMatchObject([
      {
        runtimeSessionId: "runtime_session_saturated",
        runtimeThreadId: "runtime_thread_saturated",
        sessionId,
        status: "recovering",
      },
    ]);
  });

  it("settles a turn claimed before its runtime registered it when the process ends, and runs the next queued turn", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const { sessionId } = await createReadySession(
      activeDatabase,
      workspaceId,
      "claimed_unregistered",
    );
    const [claimedId = "", queuedId = ""] = await Effect.runPromise(
      sendTurns(activeDatabase, sessionId, 2),
    );
    const binding = {
      runtimeSessionId: "runtime_session_claimed_unregistered",
      runtimeThreadId: "runtime_thread_claimed_unregistered",
    };
    const opened: string[] = [];
    const conversationFor = (open: number): SessionConversation => ({
      binding,
      // The first process ends while the runtime has not yet accepted the prompt.
      failure:
        open === 1
          ? Effect.sleep("1 second").pipe(
              Effect.andThen(
                Effect.fail(makeProcessExitError("The process ended.")),
              ),
            )
          : Effect.never,
      prompt: ({ requestId }) =>
        open === 1
          ? Effect.never
          : Effect.succeed({
              requestId,
              settled: Effect.succeed({ responseText: "done" }),
            }),
    });
    const run = Effect.scoped(
      Effect.gen(function* () {
        const pi =
          yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
            {
              executableVersion: "0.147.0",
              openConversation: () =>
                Effect.sync(() => {
                  opened.push("open");
                  return conversationFor(opened.length);
                }),
              runtimeName: "test_runtime",
            },
            { requestIdFor: (turnId) => `runtime.${turnId}` },
          );
        yield* reconcileSessionActivations({
          database: activeDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(activePaths),
        });
        yield* Effect.forEach(Array.from({ length: 8 }), () =>
          Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
        );
      }),
    ).pipe(Effect.provide(TestClock.layer()));
    await Effect.runPromise(run);

    const claimed = await Effect.runPromise(activeDatabase.showTurn(claimedId));
    const queued = await Effect.runPromise(activeDatabase.showTurn(queuedId));
    const shown = await Effect.runPromise(
      activeDatabase.showSession(sessionId),
    );
    expect(opened).toHaveLength(2);
    expect(claimed.turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(queued.turn.state).toBe("completed");
    expect(shown.session.state).toBe("running");
  });

  it("runs the queued turn of a recovering Session whose tries ran out once a person resumes it", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const { sessionId } = await createReadySession(
      activeDatabase,
      workspaceId,
      "resumed_after_tries",
    );
    const queuedTurnId = await queueTurn(activeDatabase, sessionId);
    const attempts: string[] = [];
    const conversation: SessionConversation = {
      binding: {
        runtimeSessionId: "runtime_session_resumed_after_tries",
        runtimeThreadId: "runtime_thread_resumed_after_tries",
      },
      failure: Effect.never,
      prompt: ({ requestId }) =>
        Effect.succeed({
          requestId,
          settled: Effect.succeed({ responseText: "done" }),
        }),
    };
    const settle = Effect.forEach(Array.from({ length: 8 }), () =>
      Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
    );
    const recoverThenResume = Effect.scoped(
      Effect.gen(function* () {
        const pi =
          yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
            {
              executableVersion: "0.147.0",
              openConversation: () =>
                Effect.suspend(() => {
                  attempts.push("open");
                  return attempts.length <= 4
                    ? Effect.fail(makeProcessExitError("The process ended."))
                    : Effect.succeed(conversation);
                }),
              runtimeName: "test_runtime",
            },
            { requestIdFor: (turnId) => `runtime.${turnId}` },
          );
        const services = {
          database: activeDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(activePaths),
        };
        yield* reconcileSessionActivations(services);
        yield* settle;
        const waiting = yield* activeDatabase.showSession(sessionId);
        const parameters = {
          commandId: "command_resume_after_tries",
          expectedRevision: waiting.session.revision,
          sessionId,
        };
        yield* activeDatabase.resumeSession({
          actorId,
          parameters,
          requestDigest: sessionLifecycleRequestDigest(
            "session.resume",
            parameters,
          ),
        });
        yield* scheduleResumedSession(services, sessionId);
        yield* settle;
        return waiting.session.state;
      }),
    ).pipe(Effect.provide(TestClock.layer()));

    const stateBeforeResume = await Effect.runPromise(recoverThenResume);

    const shown = await Effect.runPromise(
      activeDatabase.showSession(sessionId),
    );
    const turn = await Effect.runPromise(activeDatabase.showTurn(queuedTurnId));
    expect(stateBeforeResume).toBe("recovering");
    expect(attempts).toHaveLength(5);
    expect(shown.session.state).toBe("running");
    expect(turn.turn.state).toBe("completed");
  });

  it("cancels the try that is opening when a person resumes a recovering Session, and gives the resume a fresh set of tries", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const { sessionId } = await createReadySession(
      activeDatabase,
      workspaceId,
      "resumed_while_opening",
    );
    const queuedTurnId = await queueTurn(activeDatabase, sessionId);
    const opens: string[] = [];
    const cancelled: number[] = [];
    const conversation: SessionConversation = {
      binding: {
        runtimeSessionId: "runtime_session_resumed_while_opening",
        runtimeThreadId: "runtime_thread_resumed_while_opening",
      },
      failure: Effect.never,
      prompt: ({ requestId }) =>
        Effect.succeed({
          requestId,
          settled: Effect.succeed({ responseText: "done" }),
        }),
    };
    // The fourth open hangs, as the last try of the first set does; the next
    // three fail, so the resume's fourth try is the one that succeeds.
    const open = Effect.suspend(() => {
      opens.push("open");
      const count = opens.length;
      if (count === 4)
        return Effect.never.pipe(
          Effect.onInterrupt(() => Effect.sync(() => cancelled.push(count))),
        );
      return count <= 7
        ? Effect.fail(makeProcessExitError("The process ended."))
        : Effect.succeed(conversation);
    });
    const settle = Effect.forEach(Array.from({ length: 8 }), () =>
      Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
    );
    const resumeWhileOpening = Effect.scoped(
      Effect.gen(function* () {
        const pi =
          yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
            {
              executableVersion: "0.147.0",
              openConversation: () => open,
              runtimeName: "test_runtime",
            },
            { requestIdFor: (turnId) => `runtime.${turnId}` },
          );
        const services = {
          database: activeDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(activePaths),
        };
        yield* reconcileSessionActivations(services);
        yield* settle;
        const opening = yield* activeDatabase.showSession(sessionId);
        yield* executeSessionRequest(services, {
          method: "session.resume",
          parameters: {
            commandId: "command_resume_while_opening",
            expectedRevision: opening.session.revision,
            sessionId,
          },
        });
        yield* settle;
        return opening.session.state;
      }),
    ).pipe(Effect.provide(TestClock.layer()));

    const stateWhileOpening = await Effect.runPromise(resumeWhileOpening);

    const shown = await Effect.runPromise(
      activeDatabase.showSession(sessionId),
    );
    const turn = await Effect.runPromise(activeDatabase.showTurn(queuedTurnId));
    expect(stateWhileOpening).toBe("recovering");
    expect(cancelled).toEqual([4]);
    expect(opens).toHaveLength(8);
    expect(shown.session.state).toBe("running");
    expect(turn.turn.state).toBe("completed");
  });

  it("keeps the try that a resume started when the same request arrives again", async () => {
    const { cancelled, opens, outcomes } = await resumesDuringOpen([
      { commandId: "command_twice" },
      { commandId: "command_twice" },
    ]);
    expect(outcomes).toEqual(["resumed", "resumed"]);
    expect(cancelled).toEqual([1]);
    expect(opens).toBe(2);
  });

  it("keeps the try that is opening when a resume expects a stale revision", async () => {
    const { cancelled, opens, outcomes } = await resumesDuringOpen([
      { commandId: "command_stale", stale: true },
    ]);
    expect(outcomes).not.toEqual(["resumed"]);
    expect(cancelled).toEqual([]);
    expect(opens).toBe(1);
  });
});

/**
 * A running Session whose agent process ends `kills` times in the middle of
 * its one turn, under an automatic resume cap of `limit`: each process
 * accepts the prompt, then ends a second later, until the last one finishes
 * the turn.
 */
const killedMidTurn = async ({
  kills,
  limit,
}: {
  readonly kills: number;
  readonly limit: number;
}) => {
  if (database === undefined || paths === undefined) throw new Error("setup");
  await Effect.runPromise(database.release);
  const settings = { ...defaultNodeSettings, autoResumeLimit: limit };
  const activeDatabase = await Effect.runPromise(
    nodeDatabaseInternals
      .acquireAtVersion(paths, nodeDatabaseInternals.latestSchemaVersion)
      .pipe(Effect.provideService(CurrentNodeSettings, settings)),
  );
  database = activeDatabase;
  const activePaths = paths;
  const workspaceId = await registerWorkspace(activeDatabase);
  const { sessionId } = await createReadySession(
    activeDatabase,
    workspaceId,
    "agent_killed",
  );
  const [turnId = ""] = await Effect.runPromise(
    sendTurns(activeDatabase, sessionId, 1),
  );
  const messages: string[] = [];
  let opens = 0;
  const conversationFor = (open: number): SessionConversation => ({
    binding: {
      runtimeSessionId: "runtime_session_agent_killed",
      runtimeThreadId: "runtime_thread_agent_killed",
    },
    failure:
      open <= kills
        ? Effect.sleep("1 second").pipe(
            Effect.andThen(
              Effect.fail(makeProcessExitError("The process ended.")),
            ),
          )
        : Effect.never,
    prompt: ({ message, requestId }) =>
      Effect.sync(() => {
        messages.push(message);
        return {
          requestId,
          settled:
            open <= kills
              ? Effect.never
              : Effect.succeed({ responseText: "done" }),
        };
      }),
  });
  const run = Effect.scoped(
    Effect.gen(function* () {
      const pi =
        yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
          {
            executableVersion: "0.147.0",
            openConversation: () =>
              Effect.sync(() => {
                opens += 1;
                return conversationFor(opens);
              }),
            runtimeName: "test_runtime",
          },
          { requestIdFor: (id) => `runtime.${id}` },
        );
      yield* reconcileSessionActivations({
        database: activeDatabase,
        inspector: healthyInspector,
        pi,
        runtime: runtime(activePaths),
      });
      yield* Effect.forEach(Array.from({ length: 16 }), () =>
        Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
      );
    }),
  ).pipe(
    Effect.provide(TestClock.layer()),
    Effect.provideService(CurrentNodeSettings, settings),
  );
  await Effect.runPromise(run);
  const shown = await Effect.runPromise(activeDatabase.showTurn(turnId));
  return { messages, opens, turn: shown.turn };
};

describe("a turn whose agent process ends in the middle", () => {
  it("continues as the same turn with the resume note and completes", async () => {
    const { messages, opens, turn } = await killedMidTurn({
      kills: 1,
      limit: 3,
    });
    expect(opens).toBe(2);
    expect(turn.state).toBe("completed");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toBe("Prompt 0");
    expect(messages[1]).toMatch(
      /^Agent restarted, turn resumed: automatic resume 1 of 3 allowed in the last hour\.\n\nThe agent's process ended while your turn was running\./u,
    );
    expect(messages[1]).toContain("Do not repeat an action");
  });

  it("settles the turn as cut when automatic resumes are off", async () => {
    const { messages, turn } = await killedMidTurn({ kills: 1, limit: 0 });
    expect(turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(messages).toEqual(["Prompt 0"]);
  });

  it("settles the turn as cut once the Session reached its cap", async () => {
    const { messages, opens, turn } = await killedMidTurn({
      kills: 2,
      limit: 1,
    });
    expect(opens).toBe(3);
    expect(turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatch(
      /^Agent restarted, turn resumed: automatic resume 1 of 1 /u,
    );
  });
});
