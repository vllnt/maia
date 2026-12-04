import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { turnInterruptResultSchema } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { makePreviewProofs } from "../../preview-proof/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../storage/record/index.js";
import {
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../storage/index.js";

import { executeTurnRequest, type TurnRequestServices } from "./requests.js";

const actorId = "actor_local_user";
const roots: string[] = [];

const unexpectedWake = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "The unexpected session wake was attempted.",
    ),
  );

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-turn-interrupt-app-"));
  roots.push(root);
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

const acquire = (paths: ResolvedProfilePaths): Promise<NodeDatabaseResource> =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const release = (database: NodeDatabaseResource): Promise<void> =>
  Effect.runPromise(database.release);

const registerWorkspace = async (
  database: NodeDatabaseResource,
): Promise<string> => {
  const parameters = {
    commandId: "command_interrupt_app_project",
    expectedRevision: "0" as const,
    name: "Maia",
    rootPath: "/repositories/maia",
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/maia/.git",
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

const makeReadySession = async (
  database: NodeDatabaseResource,
): Promise<{
  readonly expectedRevision: string;
  readonly sessionId: string;
}> => {
  const workspaceId = await registerWorkspace(database);
  const createParameters = {
    commandId: "command_interrupt_app_session_create",
    expectedRevision: "0",
    workspaceId,
  } as const;
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: "command_interrupt_app_session_start",
    expectedRevision: created.session.revision,
    sessionId: created.session.id,
  } as const;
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
  const activation = await Effect.runPromise(
    database.claimQueuedSessionActivation(created.session.id),
  );
  if (activation === undefined) {
    throw new Error("The test session activation was missing.");
  }
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_interrupt_app",
      runtimeThreadId: "runtime_thread_interrupt_app",
      sessionId: created.session.id,
    }),
  );
  const ready = await Effect.runPromise(
    database.showSession(created.session.id),
  );
  return {
    expectedRevision: ready.session.revision,
    sessionId: created.session.id,
  };
};

const sendTurn = async (
  database: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const parameters = {
    commandId: input.commandId,
    expectedRevision: input.expectedRevision,
    input: { text: `Prompt for ${input.commandId}`, type: "text" },
    sessionId: input.sessionId,
  } as const;
  return Effect.runPromise(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
};

const startRunningTurn = async (
  database: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const sent = await sendTurn(database, input);
  await Effect.runPromise(database.claimNextQueuedTurn(input.sessionId));
  await Effect.runPromise(
    database.markTurnRunning({
      runtimeTurnId: `runtime_${input.commandId}`,
      turnId: sent.turn.id,
    }),
  );
  const shown = await Effect.runPromise(database.showSession(input.sessionId));
  return {
    expectedRevision: shown.session.revision,
    runtimeTurnId: `runtime_${input.commandId}`,
    turnId: sent.turn.id,
  };
};

const interruptRequest = (
  commandId: string,
  expectedRevision: string,
  turnId: string,
) =>
  ({
    method: "turn.interrupt" as const,
    parameters: { commandId, expectedRevision, turnId },
  }) as const;

const publicKeys = (value: object): readonly string[] =>
  Object.keys(value).toSorted();

const executeAuthorizedTurnRequest = executeTurnRequest;

const runInterrupt = async (
  services: TurnRequestServices,
  request: ReturnType<typeof interruptRequest>,
) => {
  const result = await Effect.runPromise(
    executeAuthorizedTurnRequest(services, request),
  );
  if (result.method !== "turn.interrupt") {
    throw new Error(
      "The turn interrupt application returned a non-interrupt result.",
    );
  }
  return result;
};

const serializeFailure = (error: unknown): string => JSON.stringify(error);

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("turn interrupt application", () => {
  it("cancels a queued turn without a native call or session wake", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const queued = await sendTurn(database, {
      commandId: "command_turn_send_queued",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const shown = await Effect.runPromise(
      database.showSession(session.sessionId),
    );
    let nativeCalls = 0;
    let wakeCalls = 0;
    const result = await runInterrupt(
      {
        database,
        pi: {
          interruptRunningTurn: () =>
            Effect.sync(() => {
              nativeCalls += 1;
              return { acknowledged: true as const };
            }),
          wakeSession: () =>
            Effect.sync(() => {
              wakeCalls += 1;
            }),
        },
      },
      interruptRequest(
        "command_turn_interrupt_queued",
        shown.session.revision,
        queued.turn.id,
      ),
    );

    expect(result).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      turn: { id: queued.turn.id, state: "failed" },
    });
    expect(publicKeys(result)).toEqual([
      "delivery",
      "method",
      "receipt",
      "turn",
    ]);
    expect(turnInterruptResultSchema.parse(result)).toEqual(result);
    expect(nativeCalls).toBe(0);
    expect(wakeCalls).toBe(0);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_queued"),
      ),
    ).toMatchObject({ nativeRequired: false, phase: "settled" });
    await release(database);
  });

  it("prepares, claims, and acknowledges a running interrupt exactly once", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_running",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const nativeCalls: {
      readonly runtimeTurnId: string;
      readonly sessionId: string;
    }[] = [];
    const result = await runInterrupt(
      {
        database,
        pi: {
          interruptRunningTurn: (input) =>
            Effect.sync(() => {
              nativeCalls.push(input);
              return { acknowledged: true as const };
            }),
          wakeSession: unexpectedWake,
        },
      },
      interruptRequest(
        "command_turn_interrupt_running",
        running.expectedRevision,
        running.turnId,
      ),
    );

    expect(result).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      turn: { id: running.turnId, state: "running" },
    });
    expect(publicKeys(result)).toEqual([
      "delivery",
      "method",
      "receipt",
      "turn",
    ]);
    expect(result).not.toHaveProperty("phase");
    expect(result).not.toHaveProperty("nativeRequired");
    expect(result).not.toHaveProperty("runtimeTurnId");
    expect(result).not.toHaveProperty("threadId");
    expect(turnInterruptResultSchema.parse(result)).toEqual(result);
    expect(nativeCalls).toEqual([
      {
        runtimeTurnId: running.runtimeTurnId,
        sessionId: session.sessionId,
      },
    ]);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_running"),
      ),
    ).toMatchObject({ phase: "acknowledged", turn: { state: "running" } });
    await release(database);
  });

  it("replays a duplicate command id without a second native emit", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_duplicate",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    let nativeCalls = 0;
    const services: TurnRequestServices = {
      database,
      pi: {
        interruptRunningTurn: () =>
          Effect.sync(() => {
            nativeCalls += 1;
            return { acknowledged: true as const };
          }),
        wakeSession: unexpectedWake,
      },
    };
    const request = interruptRequest(
      "command_turn_interrupt_duplicate",
      running.expectedRevision,
      running.turnId,
    );
    const first = await runInterrupt(services, request);
    const second = await runInterrupt(services, request);

    expect(first.delivery).toBe("new");
    expect(second).toMatchObject({
      delivery: "duplicate",
      method: "turn.interrupt",
      receipt: first.receipt,
      turn: { id: running.turnId, state: "running" },
    });
    expect(publicKeys(second)).toEqual([
      "delivery",
      "method",
      "receipt",
      "turn",
    ]);
    expect(nativeCalls).toBe(1);
    expect(turnInterruptRequestDigest(request.parameters)).toHaveLength(64);
    await release(database);
  });

  it("leaves a replayed prepared command unclaimed for a legacy Session", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_unavailable_replay",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const request = interruptRequest(
      "command_turn_interrupt_unavailable_replay",
      running.expectedRevision,
      running.turnId,
    );
    await Effect.runPromise(
      database.prepareTurnInterrupt({
        actorId,
        parameters: request.parameters,
        requestDigest: turnInterruptRequestDigest(request.parameters),
      }),
    );

    const failure = await Effect.runPromise(
      executeAuthorizedTurnRequest(
        {
          database: {
            ...database,
            readSessionIdentity: () =>
              Effect.succeed({ profile: "codex", runtime: "codex" } as const),
          },
        },
        request,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "Legacy Session turns cannot be mutated by this node.",
      retryable: false,
    });
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt(request.parameters.commandId),
      ),
    ).toMatchObject({ phase: "prepared", turn: { state: "running" } });
    await release(database);
  });

  it("rejects a digest mismatch before native emission", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_digest",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    let nativeCalls = 0;
    const services: TurnRequestServices = {
      database,
      pi: {
        interruptRunningTurn: () =>
          Effect.sync(() => {
            nativeCalls += 1;
            return { acknowledged: true as const };
          }),
        wakeSession: unexpectedWake,
      },
    };
    await runInterrupt(
      services,
      interruptRequest(
        "command_turn_interrupt_digest",
        running.expectedRevision,
        running.turnId,
      ),
    );
    const failure = await Effect.runPromise(
      executeAuthorizedTurnRequest(
        services,
        interruptRequest("command_turn_interrupt_digest", "0", running.turnId),
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "storage_conflict",
      retryable: false,
    });
    expect(nativeCalls).toBe(1);
    await release(database);
  });

  it("settles a completion-before-claim race without native emission", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_complete_before_claim",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    let nativeCalls = 0;
    const result = await runInterrupt(
      {
        database: {
          ...database,
          prepareTurnInterrupt: (input) =>
            database.prepareTurnInterrupt(input).pipe(
              Effect.tap((prepared) =>
                database.completeTurn({
                  responseText: "completed first",
                  turnId: prepared.turn.id,
                }),
              ),
            ),
        },
        pi: {
          interruptRunningTurn: () =>
            Effect.sync(() => {
              nativeCalls += 1;
              return { acknowledged: true as const };
            }),
          wakeSession: unexpectedWake,
        },
      },
      interruptRequest(
        "command_turn_interrupt_complete_before_claim",
        running.expectedRevision,
        running.turnId,
      ),
    );

    expect(result).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      turn: { id: running.turnId, state: "completed" },
    });
    expect(nativeCalls).toBe(0);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt(
          "command_turn_interrupt_complete_before_claim",
        ),
      ),
    ).toMatchObject({ phase: "settled", turn: { state: "completed" } });
    const events = await Effect.runPromise(
      database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: session.sessionId,
      }),
    );
    expect(
      events.items.filter((event) => event.eventType === "turn.interrupted"),
    ).toHaveLength(0);
    expect(
      events.items.filter((event) => event.eventType === "turn.completed"),
    ).toHaveLength(1);
    await release(database);
  });

  it("returns settled completed truth when completion wins before native ack", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_settle_before_ack",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    let nativeCalls = 0;
    const result = await runInterrupt(
      {
        database,
        pi: {
          interruptRunningTurn: () =>
            database
              .completeTurn({
                responseText: "completed during interrupt",
                turnId: running.turnId,
              })
              .pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    nativeCalls += 1;
                  }),
                ),
                Effect.as({ acknowledged: true as const }),
              ),
          wakeSession: unexpectedWake,
        },
      },
      interruptRequest(
        "command_turn_interrupt_settle_before_ack",
        running.expectedRevision,
        running.turnId,
      ),
    );

    expect(result).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      turn: { id: running.turnId, state: "completed" },
    });
    expect(nativeCalls).toBe(1);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_settle_before_ack"),
      ),
    ).toMatchObject({ phase: "settled", turn: { state: "completed" } });
    const events = await Effect.runPromise(
      database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: session.sessionId,
      }),
    );
    expect(
      events.items.filter((event) => event.eventType === "turn.interrupted"),
    ).toHaveLength(0);
    await release(database);
  });

  it("returns settled interrupted truth when runtime settlement wins before native ack", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_interrupt_settle_before_ack",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    let nativeCalls = 0;
    const result = await runInterrupt(
      {
        database,
        pi: {
          interruptRunningTurn: () =>
            database.settleRuntimeTurnInterrupt(running.turnId).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  nativeCalls += 1;
                }),
              ),
              Effect.as({ acknowledged: true as const }),
            ),
          wakeSession: unexpectedWake,
        },
      },
      interruptRequest(
        "command_turn_interrupt_runtime_settle_before_ack",
        running.expectedRevision,
        running.turnId,
      ),
    );

    expect(result).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      turn: { id: running.turnId, state: "interrupted" },
    });
    expect(nativeCalls).toBe(1);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt(
          "command_turn_interrupt_runtime_settle_before_ack",
        ),
      ),
    ).toMatchObject({ phase: "settled", turn: { state: "interrupted" } });
    await release(database);
  });

  it("fences a native failure and never manufactures interrupted success", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_native_fail",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const failure = await Effect.runPromise(
      executeAuthorizedTurnRequest(
        {
          database,
          pi: {
            interruptRunningTurn: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "outcome_unknown",
                  "hostile /Users/secret/home PAD_SECRET actual turn_secret",
                ),
              ),
            wakeSession: unexpectedWake,
          },
        },
        interruptRequest(
          "command_turn_interrupt_native_fail",
          running.expectedRevision,
          running.turnId,
        ),
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "outcome_unknown",
      message: "The turn interrupt outcome is unknown.",
    });
    const serialized = serializeFailure(failure);
    expect(serialized).not.toContain("/Users");
    expect(serialized).not.toContain("PAD_SECRET");
    expect(serialized).not.toContain("turn_secret");
    expect(serialized).not.toContain(running.runtimeTurnId);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_native_fail"),
      ),
    ).toMatchObject({
      phase: "outcome-unknown",
      turn: { state: "outcome-unknown" },
    });
    const shownTurn = await Effect.runPromise(
      database.showTurn(running.turnId),
    );
    expect(shownTurn.turn.state).not.toBe("interrupted");
    await release(database);
  });

  it("fences Fiber interruption after claim and does not replay native later", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_fiber",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const started = await Effect.runPromise(Deferred.make<true>());
    const hold = await Effect.runPromise(Deferred.make<true>());
    let nativeCalls = 0;
    const services: TurnRequestServices = {
      database,
      pi: {
        interruptRunningTurn: () =>
          Effect.gen(function* () {
            nativeCalls += 1;
            yield* Deferred.succeed(started, true);
            yield* Deferred.await(hold);
            return { acknowledged: true as const };
          }),
        wakeSession: unexpectedWake,
      },
    };
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          executeAuthorizedTurnRequest(
            services,
            interruptRequest(
              "command_turn_interrupt_fiber",
              running.expectedRevision,
              running.turnId,
            ),
          ),
        );
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        return yield* Fiber.await(fiber);
      }),
    );

    expect(Exit.hasInterrupts(exit)).toBe(true);
    expect(nativeCalls).toBe(1);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_fiber"),
      ),
    ).toMatchObject({ phase: "outcome-unknown" });
    const replay = await runInterrupt(
      services,
      interruptRequest(
        "command_turn_interrupt_fiber",
        running.expectedRevision,
        running.turnId,
      ),
    );
    expect(replay.delivery).toBe("duplicate");
    expect(nativeCalls).toBe(1);
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_fiber"),
      ),
    ).toMatchObject({ phase: "outcome-unknown" });
    await release(database);
  });

  it("does not replay native interrupt for a duplicate still dispatching", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_dispatching",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const started = await Effect.runPromise(Deferred.make<true>());
    const hold = await Effect.runPromise(Deferred.make<true>());
    let nativeCalls = 0;
    const services: TurnRequestServices = {
      database,
      pi: {
        interruptRunningTurn: () =>
          Effect.gen(function* () {
            nativeCalls += 1;
            yield* Deferred.succeed(started, true);
            yield* Deferred.await(hold);
            return { acknowledged: true as const };
          }),
        wakeSession: unexpectedWake,
      },
    };
    const request = interruptRequest(
      "command_turn_interrupt_dispatching",
      running.expectedRevision,
      running.turnId,
    );
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(
          executeAuthorizedTurnRequest(services, request),
        );
        yield* Deferred.await(started);
        const duplicate = yield* executeAuthorizedTurnRequest(
          services,
          request,
        );
        yield* Deferred.succeed(hold, true);
        const finished = yield* Fiber.join(first);
        return { duplicate, finished };
      }),
    );

    expect(nativeCalls).toBe(1);
    expect(observed.duplicate).toMatchObject({
      delivery: "duplicate",
      method: "turn.interrupt",
      turn: { id: running.turnId },
    });
    expect(publicKeys(observed.duplicate)).toEqual([
      "delivery",
      "method",
      "receipt",
      "turn",
    ]);
    expect(observed.finished).toMatchObject({
      delivery: "new",
      turn: { state: "running" },
    });
    await release(database);
  });

  it("surfaces a durability failure when the unknown fence cannot persist", async () => {
    const database = await acquire(await makePaths());
    const session = await makeReadySession(database);
    const running = await startRunningTurn(database, {
      commandId: "command_turn_send_fence_fail",
      expectedRevision: session.expectedRevision,
      sessionId: session.sessionId,
    });
    const failure = await Effect.runPromise(
      executeAuthorizedTurnRequest(
        {
          database: {
            ...database,
            fenceTurnInterruptUnknown: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "The turn interrupt could not be fenced.",
                ),
              ),
          },
          pi: {
            interruptRunningTurn: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "outcome_unknown",
                  "hostile native /Users/secret",
                ),
              ),
            wakeSession: unexpectedWake,
          },
        },
        interruptRequest(
          "command_turn_interrupt_fence_fail",
          running.expectedRevision,
          running.turnId,
        ),
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "storage_failed",
      message: "The turn interrupt could not be fenced.",
    });
    expect(serializeFailure(failure)).not.toContain("/Users");
    expect(
      await Effect.runPromise(
        database.readTurnInterrupt("command_turn_interrupt_fence_fail"),
      ),
    ).toMatchObject({ phase: "dispatching" });
    await release(database);
  });

  it("excludes private storage fields from a structurally hostile persist snapshot", async () => {
    const receipt = {
      actorId,
      aggregateRevision: "1",
      commandId: "command_turn_interrupt_mapper",
      createdAt: "2026-08-10T08:00:00.000Z",
      eventCursor: "8",
      method: "turn.interrupt",
      receiptId: "receipt_turn_interrupt_mapper",
      schemaVersion: 1 as const,
      state: "succeeded" as const,
      target: { id: "turn_mapper", type: "turn" as const },
      updatedAt: "2026-08-10T08:00:00.000Z",
    };
    const turn = {
      createdAt: receipt.createdAt,
      failureReason: "turn_rejected" as const,
      id: "turn_mapper",
      input: { text: "Inspect.", type: "text" as const },
      revision: "5",
      schemaVersion: 1 as const,
      sessionId: "session_mapper",
      sessionRevision: "4",
      state: "failed" as const,
      updatedAt: receipt.createdAt,
    };
    const result = await runInterrupt(
      {
        database: {
          acknowledgeTurnInterrupt: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "ack")),
          cancelTurn: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "cancel")),
          claimPreparedTurnInterrupt: () =>
            Effect.succeed({
              commandId: receipt.commandId,
              kind: "not-dispatchable" as const,
              phase: "settled" as const,
              reason: "already-settled" as const,
            }),
          commit: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "commit")),
          editTurn: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "edit")),
          fenceTurnInterruptUnknown: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "fence")),
          findCommand: () =>
            Effect.succeed(Option.getOrUndefined(Option.none())),
          prepareTurnInterrupt: () =>
            Effect.succeed({
              delivery: "new" as const,
              method: "turn.interrupt" as const,
              nativeRequired: false,
              phase: "settled" as const,
              receipt,
              runtimeTurnId: "runtime_hidden",
              turn,
            }),
          previewProofs: makePreviewProofs(),
          promoteTurn: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "promote")),
          readSessionIdentity: () =>
            Effect.succeed({ profile: "pi-rpc", runtime: "pi" } as const),
          readTurnInterrupt: () =>
            Effect.succeed({
              commandId: receipt.commandId,
              nativeRequired: false,
              phase: "settled" as const,
              receipt,
              runtimeTurnId: "runtime_hidden",
              turn,
            }),
          readTurnQueue: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "queue")),
          sendTurn: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "send")),
          settleTurnInterrupt: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "settle")),
          showSession: () =>
            Effect.fail(makeNodeRuntimeError("internal_error", "session")),
          showTurn: () =>
            Effect.succeed({ method: "turn.show" as const, turn }),
        },
        pi: {
          interruptRunningTurn: () =>
            Effect.fail(
              makeNodeRuntimeError(
                "internal_error",
                "The unexpected native interrupt was attempted.",
              ),
            ),
          wakeSession: unexpectedWake,
        },
      },
      interruptRequest(receipt.commandId, "4", turn.id),
    );

    expect(result).toEqual({
      delivery: "new",
      method: "turn.interrupt",
      receipt,
      turn,
    });
    expect(publicKeys(result)).toEqual([
      "delivery",
      "method",
      "receipt",
      "turn",
    ]);
    expect(turnInterruptResultSchema.parse(result)).toEqual(result);
    expect(
      turnInterruptResultSchema.safeParse({
        ...result,
        nativeRequired: false,
        phase: "settled",
        runtimeTurnId: "runtime_hidden",
        threadId: "thread_hidden",
      }).success,
    ).toBe(false);
  });
});
