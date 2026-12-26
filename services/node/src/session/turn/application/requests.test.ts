import type { TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
  testRegistration,
} from "../../../testing/fake-runtimes/index.js";
import { makePreviewProofs } from "../../preview-proof/index.js";

import { executeTurnRequest, sendTurnRequest } from "./requests.js";

const unexpectedInterrupt = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "The unexpected turn interrupt path was attempted.",
    ),
  );

const createdAt = "2026-08-10T08:00:00.000Z";

const result: TurnSendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId: "command_turn_wakeup",
    createdAt,
    eventCursor: "4",
    method: "turn.send",
    receiptId: "receipt_turn_wakeup",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_wakeup", type: "turn" },
    updatedAt: createdAt,
  },
  turn: {
    createdAt,
    id: "turn_wakeup",
    input: { text: "Inspect the repository.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_wakeup",
    sessionRevision: "4",
    state: "queued",
    updatedAt: createdAt,
  },
};

const readCodexSessionIdentity = () =>
  Effect.succeed({ profile: "codex", runtime: "codex" } as const);
const readPiSessionIdentity = () =>
  Effect.succeed({ profile: "pi-rpc", runtime: "pi" } as const);

type TurnDatabase = Parameters<typeof executeTurnRequest>[0]["database"];

const sandboxedSession = {
  method: "session.show",
  session: {
    createdAt,
    id: "session_wakeup",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: createdAt,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
} as const;

const noPersistedCommand: TurnDatabase["findCommand"] = () =>
  Effect.succeed(Option.getOrUndefined(Option.none()));

const makeDatabase = (overrides: Partial<TurnDatabase> = {}): TurnDatabase => ({
  acknowledgeTurnInterrupt: unexpectedInterrupt,
  cancelTurn: unexpectedInterrupt,
  claimPreparedTurnInterrupt: unexpectedInterrupt,
  commit: unexpectedInterrupt,
  editTurn: unexpectedInterrupt,
  fenceTurnInterruptUnknown: unexpectedInterrupt,
  findCommand: noPersistedCommand,
  prepareTurnInterrupt: unexpectedInterrupt,
  previewProofs: makePreviewProofs(),
  promoteTurn: unexpectedInterrupt,
  readSessionIdentity: readPiSessionIdentity,
  readTurnInterrupt: unexpectedInterrupt,
  readTurnQueue: unexpectedInterrupt,
  sendTurn: unexpectedInterrupt,
  settleTurnInterrupt: unexpectedInterrupt,
  showSession: () => Effect.succeed(sandboxedSession),
  showTurn: unexpectedInterrupt,
  ...overrides,
});

const sendRequest = {
  method: "turn.send",
  parameters: {
    commandId: result.receipt.commandId,
    expectedRevision: "3",
    input: result.turn.input,
    sessionId: result.turn.sessionId,
  },
} as const;

const memoryRefusal = makeNodeRuntimeError(
  "saturated",
  "Host memory headroom refused: measured 8 % available; required >= 10 % available (node.min_memory_available_percent).",
  true,
);

describe("turn request application", () => {
  it("replays an accepted command before runtime selection or wakeup", async () => {
    let sendCalls = 0;
    let wakeCalls = 0;
    const recovered = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            findCommand: () =>
              Effect.succeed({
                actorId: result.receipt.actorId,
                aggregateRevision: result.receipt.aggregateRevision,
                createdAt: result.receipt.createdAt,
                duplicate: true,
                eventCursor: result.receipt.eventCursor,
                method: result.receipt.method,
                receiptId: result.receipt.receiptId,
                resultJson: JSON.stringify(result.turn),
                targetId: result.turn.id,
                targetType: "turn",
              }),
            readSessionIdentity: unexpectedInterrupt,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
          memoryHeadroom: Effect.die("A replay consulted the memory check."),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
        },
        sendRequest,
      ),
    );

    expect(recovered).toEqual({ ...result, delivery: "duplicate" });
    expect(sendCalls).toBe(0);
    expect(wakeCalls).toBe(0);
  });

  it("refuses a new turn under memory pressure before it persists or wakes anything", async () => {
    let sendCalls = 0;
    let wakeCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
          memoryHeadroom: Effect.fail(memoryRefusal),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toBe(memoryRefusal);
    expect(sendCalls).toBe(0);
    expect(wakeCalls).toBe(0);
  });

  it("queues a turn when the memory check passes", async () => {
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({ sendTurn: () => Effect.succeed(result) }),
            memoryHeadroom: Effect.void,
            pi: {
              interruptRunningTurn: unexpectedInterrupt,
              wakeSession: () => Effect.void,
            },
          },
          sendRequest,
        ),
      ),
    ).resolves.toBe(result);
  });

  it("returns the durable Pi result when best-effort wakeup fails", async () => {
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              sendTurn: () => Effect.succeed(result),
            }),
            pi: {
              interruptRunningTurn: unexpectedInterrupt,
              wakeSession: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "transport_failed",
                    "The runtime exited after durable acceptance.",
                    true,
                  ),
                ),
            },
          },
          sendRequest,
        ),
      ),
    ).resolves.toBe(result);
  });

  it("sends and replays a turn as the principal that asks", async () => {
    const actors: string[] = [];
    await Effect.runPromise(
      sendTurnRequest(
        {
          database: makeDatabase({
            findCommand: (input) =>
              Effect.sync(() => {
                actors.push(input.actorId);
              }).pipe(Effect.andThen(noPersistedCommand(input))),
            sendTurn: (input) =>
              Effect.sync(() => {
                actors.push(input.actorId);
                return result;
              }),
          }),
          pi: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () => Effect.void,
          },
        },
        sendRequest,
        "actor_routine_1",
      ),
    );

    // The replay lookup, the lookup inside persistence, then the commit.
    expect(actors).toEqual(Array.from({ length: 3 }).fill("actor_routine_1"));
  });

  it("denies a new legacy Codex turn before persistence", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "Legacy Session turns cannot be mutated by this node.",
    });
    expect(sendCalls).toBe(0);
  });

  it("names the executor a persisted Session needs when it is no longer registered", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
            showSession: () =>
              Effect.succeed({
                ...sandboxedSession,
                session: {
                  ...sandboxedSession.session,
                  executor: {
                    connectionId: "connection_gone",
                    kind: "test-gone",
                  },
                },
              }),
          }),
          executors: testExecutorRegistry({}),
        },
        sendRequest,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "The test-gone executor is not registered on this node.",
    });
    expect(sendCalls).toBe(0);
  });

  it("keeps preserved legacy Codex turn history readable", async () => {
    const shown = {
      method: "turn.show" as const,
      turn: result.turn,
    };
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              readSessionIdentity: readCodexSessionIdentity,
              showTurn: () => Effect.succeed(shown),
            }),
          },
          {
            method: "turn.show",
            parameters: { turnId: result.turn.id },
          },
        ),
      ),
    ).resolves.toEqual(shown);
  });

  it("routes turn.cancel and turn.queue.list to the database", async () => {
    const seen: unknown[] = [];
    const database = makeDatabase({
      cancelTurn: (input) =>
        Effect.sync(() => {
          seen.push(input.parameters);
          return {
            delivery: "new",
            method: "turn.cancel",
            outcome: "cancelled",
            receipt: { ...result.receipt, method: "turn.cancel" },
            turn: {
              ...result.turn,
              failureReason: "turn_rejected",
              state: "failed",
            },
          } as const;
        }),
      readTurnQueue: (sessionId) =>
        Effect.sync(() => {
          seen.push(sessionId);
          return {
            method: "turn.queue.list",
            queue: [],
            sessionId,
          } as const;
        }),
    });
    const cancelParameters = {
      commandId: "command_turn_cancel",
      expectedRevision: "1",
      turnId: result.turn.id,
    };

    const cancelled = await Effect.runPromise(
      executeTurnRequest(
        { database },
        { method: "turn.cancel", parameters: cancelParameters },
      ),
    );
    const listed = await Effect.runPromise(
      executeTurnRequest(
        { database },
        {
          method: "turn.queue.list",
          parameters: { sessionId: result.turn.sessionId },
        },
      ),
    );

    expect(cancelled).toMatchObject({ method: "turn.cancel" });
    expect(listed).toMatchObject({ method: "turn.queue.list", queue: [] });
    expect(seen).toEqual([cancelParameters, result.turn.sessionId]);
  });
});

describe("turn attachments", () => {
  const runtime: ExecutorRuntimeService = {
    activateSession: () => Effect.void,
    interruptRunningTurn: unexpectedInterrupt,
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  };
  const executors = Effect.runSync(
    makeExecutorRegistry([
      testRegistration("test-sees", runtime, {
        attachments: true,
        turnStart: true,
      }),
      testRegistration("test-blind", runtime),
    ]),
  );
  const onExecutor = (kind: string) =>
    Effect.succeed({
      ...sandboxedSession,
      session: {
        ...sandboxedSession.session,
        executor: { connectionId: "connection_01", kind },
      },
    });
  const file = {
    data: "iVBORw0KGgo=",
    mediaType: "image/png",
    name: "diagram.png",
  };
  const sendWithFile = {
    method: "turn.send",
    parameters: { ...sendRequest.parameters, attachments: [file] },
  } as const;
  const policyRequest = {
    method: "turn.attachment.policy",
    parameters: { sessionId: result.turn.sessionId },
  } as const;

  it("refuses a file for an executor that declares no attachments before anything persists", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
            showSession: () => onExecutor("test-blind"),
          }),
          executors,
        },
        sendWithFile,
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({
      code: "turn_attachment_refused",
      message: "The test-blind executor declares no attachments on this node.",
    });
    expect(sendCalls).toBe(0);
  });

  it("refuses a file for a Session that has no executor", async () => {
    let sendCalls = 0;
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
          }),
          executors,
        },
        sendWithFile,
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: "turn_attachment_refused" });
    expect(sendCalls).toBe(0);
  });

  it("persists the file for an executor that declares attachments", async () => {
    const persisted: unknown[] = [];
    await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            readSessionIdentity: readCodexSessionIdentity,
            sendTurn: ({ parameters }) =>
              Effect.sync(() => {
                persisted.push(parameters.attachments);
                return result;
              }),
            showSession: () => onExecutor("test-sees"),
          }),
          executors,
        },
        sendWithFile,
      ),
    );
    expect(persisted).toEqual([[file]]);
  });

  it("never consults the executor's declarations for a send without a file", async () => {
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              readSessionIdentity: readCodexSessionIdentity,
              sendTurn: () => Effect.succeed(result),
              showSession: () => onExecutor("test-blind"),
            }),
            executors,
          },
          sendRequest,
        ),
      ),
    ).resolves.toBe(result);
  });

  it("reads the Node's limits and whether the executor takes files", async () => {
    const limits = { maxBytes: 2048, mediaTypes: ["image/png"] } as const;
    const read = (kind: string, withLimits: boolean) =>
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              showSession: () => onExecutor(kind),
              ...(withLimits ? { turnAttachmentLimits: limits } : {}),
            }),
            executors,
          },
          policyRequest,
        ),
      );
    expect(await read("test-sees", true)).toEqual({
      accepted: true,
      maxBytes: 2048,
      mediaTypes: ["image/png"],
      method: "turn.attachment.policy",
      sessionId: result.turn.sessionId,
    });
    expect(await read("test-blind", true)).toMatchObject({
      accepted: false,
      maxBytes: 2048,
    });
    expect(await read("test-sees", false)).toMatchObject({
      accepted: true,
      maxBytes: 524_288,
      mediaTypes: [
        "image/gif",
        "image/jpeg",
        "image/png",
        "image/svg+xml",
        "image/webp",
        "text/html",
      ],
    });
  });

  it("reads one file of the Session by its digest, and fails closed on a store without the read", async () => {
    const sha256 = "c".repeat(64);
    const record = {
      byteLength: 3,
      mediaType: "text/html",
      name: "chart.html",
      sha256,
    } as const;
    const asked: string[] = [];
    const readRequest = {
      method: "turn.attachment.read",
      parameters: { sessionId: result.turn.sessionId, sha256 },
    } as const;
    await expect(
      Effect.runPromise(
        executeTurnRequest(
          {
            database: makeDatabase({
              readSessionAttachment: (sessionId, digest) =>
                Effect.sync(() => {
                  asked.push(sessionId, digest);
                  return {
                    content: new TextEncoder().encode("<p>"),
                    record,
                  };
                }),
            }),
            executors,
          },
          readRequest,
        ),
      ),
    ).resolves.toEqual({
      attachment: record,
      data: "PHA+",
      method: "turn.attachment.read",
      sessionId: result.turn.sessionId,
    });
    expect(asked).toEqual([result.turn.sessionId, sha256]);
    const failure = await Effect.runPromise(
      executeTurnRequest(
        { database: makeDatabase(), executors },
        readRequest,
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: "resource_not_found" });
  });

  it("reads no policy for a Session that does not exist", async () => {
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          database: makeDatabase({
            showSession: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "resource_not_found",
                  "The session was not found.",
                ),
              ),
          }),
          executors,
        },
        policyRequest,
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: "resource_not_found" });
  });
});
