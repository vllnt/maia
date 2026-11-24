import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";
import { sessionEventSchema } from "../session/index.js";

import {
  TURN_ERROR_CODES,
  turnAttachmentPolicyParametersSchema,
  turnAttachmentPolicyResultSchema,
  turnCancelParametersSchema,
  turnCancelResultSchema,
  turnInterruptParametersSchema,
  turnInterruptResultSchema,
  turnQueueListParametersSchema,
  turnQueueListResultSchema,
  turnSchema,
  turnSendParametersSchema,
  turnSendResultSchema,
  turnSteerConfirmParametersSchema,
  turnSteerConfirmResultSchema,
  turnSteerPreviewParametersSchema,
  turnSteerPreviewResultSchema,
  turnTokenUsageSchema,
} from "./contract.js";
import {
  base64Length,
  MAX_SESSION_PENDING_TURNS,
  MAX_TURN_ATTACHMENT_BYTES,
  MAX_TURN_ATTACHMENTS,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_RESPONSE_BYTES,
} from "./policy.js";

const queuedTurn = {
  createdAt: "2026-08-10T08:00:00.000Z",
  id: "turn_01",
  input: { text: "Inspect the repository.", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "queued",
  updatedAt: "2026-08-10T08:00:00.000Z",
} as const;

describe("turn protocol", () => {
  it("accepts strict bounded turn input and lifecycle projections", () => {
    expect(turnSchema.parse(queuedTurn)).toEqual(queuedTurn);
    expect(
      turnSchema.parse({
        ...queuedTurn,
        responseText: "Repository inspected.",
        revision: "4",
        sessionRevision: "7",
        state: "completed",
        tokenUsage: {
          cachedInputTokens: 12,
          contextTokens: 18,
          contextWindow: 200_000,
          inputTokens: 20,
          modelCallCount: 3,
          outputTokens: 8,
          reasoningOutputTokens: 3,
          totalTokens: 28,
        },
      }),
    ).toMatchObject({
      responseText: "Repository inspected.",
      state: "completed",
      tokenUsage: { contextTokens: 18, contextWindow: 200_000 },
    });
    expect(
      turnSendParametersSchema.parse({
        commandId: "command_turn_01",
        expectedRevision: "3",
        input: queuedTurn.input,
        sessionId: queuedTurn.sessionId,
      }),
    ).toEqual({
      commandId: "command_turn_01",
      expectedRevision: "3",
      input: queuedTurn.input,
      sessionId: queuedTurn.sessionId,
    });
    expect(
      turnSendParametersSchema.safeParse({
        commandId: "command_turn_boundary",
        expectedRevision: "3",
        input: { text: "🧠".repeat(MAX_TURN_INPUT_BYTES / 4), type: "text" },
        sessionId: queuedTurn.sessionId,
      }).success,
    ).toBe(true);
  });

  it("rejects lifecycle field smuggling and oversized UTF-8 input", () => {
    expect(MAX_TURN_INPUT_BYTES).toBe(16 * 1024);
    expect(MAX_TURN_RESPONSE_BYTES).toBe(32 * 1024);
    expect(
      turnSchema.safeParse({ ...queuedTurn, responseText: "not completed" })
        .success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        failureReason: "runtime_failed",
        state: "completed",
      }).success,
    ).toBe(false);
    expect(
      turnSendParametersSchema.safeParse({
        commandId: "command_turn_01",
        expectedRevision: "3",
        input: { text: "🧠".repeat(4097), type: "text" },
        sessionId: queuedTurn.sessionId,
      }).success,
    ).toBe(false);
    expect(
      turnSendParametersSchema.safeParse({
        commandId: "command_turn_empty",
        expectedRevision: "3",
        input: { text: "", type: "text" },
        sessionId: queuedTurn.sessionId,
      }).success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        failureReason: "approval_required",
        state: "outcome-unknown",
      }).success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        failureReason: "runtime_exited",
        state: "failed",
      }).success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        responseText: "🧠".repeat(MAX_TURN_RESPONSE_BYTES / 4 + 1),
        state: "completed",
      }).success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        responseText: "x".repeat(MAX_TURN_RESPONSE_BYTES),
        state: "completed",
      }).success,
    ).toBe(true);
  });

  it("keeps usage non-negative and session turn events digest-addressed", () => {
    expect(
      turnTokenUsageSchema.safeParse({
        cachedInputTokens: 0,
        inputTokens: 1,
        outputTokens: -1,
        reasoningOutputTokens: 0,
        totalTokens: 0,
      }).success,
    ).toBe(false);
    expect(
      turnTokenUsageSchema.safeParse({
        cachedInputTokens: 0,
        inputTokens: 1,
        modelCallCount: -1,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 1,
      }).success,
    ).toBe(false);
    [-1, 0, 1.5].forEach((contextWindow) => {
      expect(
        turnTokenUsageSchema.safeParse({
          cachedInputTokens: 0,
          contextWindow,
          inputTokens: 1,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 1,
        }).success,
      ).toBe(false);
    });
    const event = {
      commandId: "command_turn_01",
      eventType: "turn.queued",
      globalCursor: "8",
      payload: {
        inputDigest: "a".repeat(64),
        turnId: "turn_01",
      },
      recordedAt: "2026-08-10T08:00:00.000Z",
      schemaVersion: 4,
      sessionCursor: "4",
      sessionId: "session_01",
    } as const;
    expect(sessionEventSchema.parse(event)).toEqual(event);
    expect(
      sessionEventSchema.parse({
        ...event,
        eventType: "turn.interrupted",
        payload: { turnId: "turn_01" },
      }),
    ).toMatchObject({ eventType: "turn.interrupted" });
    expect(
      sessionEventSchema.safeParse({
        ...event,
        payload: { ...event.payload, inputText: "secret" },
      }).success,
    ).toBe(false);
  });
});

describe("turn.interrupt protocol", () => {
  const interruptParameters = {
    commandId: "command_turn_01",
    expectedRevision: "3",
    turnId: "turn_01",
  } as const;
  const interruptReceipt = {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt: "2026-08-10T08:00:00.000Z",
    eventCursor: "8",
    method: "turn.interrupt",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_01", type: "turn" },
    updatedAt: "2026-08-10T08:00:00.000Z",
  } as const;
  const runningTurn = {
    createdAt: "2026-08-10T08:00:00.000Z",
    id: "turn_01",
    input: { text: "Inspect the repository.", type: "text" },
    revision: "5",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "4",
    state: "running",
    updatedAt: "2026-08-10T08:00:00.000Z",
  } as const;
  const interruptResult = {
    delivery: "new",
    method: "turn.interrupt",
    receipt: interruptReceipt,
    turn: runningTurn,
  } as const;

  it("accepts exact interrupt parameters and the lossless send-shaped result", () => {
    expect(turnInterruptParametersSchema.parse(interruptParameters)).toEqual(
      interruptParameters,
    );
    expect(turnInterruptResultSchema.parse(interruptResult)).toEqual(
      interruptResult,
    );
    expect(
      turnInterruptResultSchema.parse({
        ...interruptResult,
        delivery: "duplicate",
        turn: { ...runningTurn, revision: "6", state: "interrupted" },
      }),
    ).toMatchObject({
      delivery: "duplicate",
      method: "turn.interrupt",
      turn: { state: "interrupted" },
    });
  });

  it("rejects excess keys, empty ids, and hostile revision encodings", () => {
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        commandId: "",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        turnId: "",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        expectedRevision: "",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        expectedRevision: "1".repeat(20),
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        expectedRevision: "3.5",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        ...interruptParameters,
        expectedRevision: "9223372036854775808",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptParametersSchema.safeParse({
        commandId: interruptParameters.commandId,
        expectedRevision: interruptParameters.expectedRevision,
      }).success,
    ).toBe(false);
  });

  it("rejects private storage fields and a non-interrupt method on the result", () => {
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        phase: "prepared",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        nativeRequired: true,
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        runtimeTurnId: "codex_turn_01",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        threadId: "thread_01",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        ...interruptResult,
        method: "turn.send",
      }).success,
    ).toBe(false);
    expect(
      turnInterruptResultSchema.safeParse({
        delivery: "new",
        method: "turn.interrupt",
        receipt: interruptReceipt,
      }).success,
    ).toBe(false);
  });
});

describe("turn.steer protocol", () => {
  const steerParameters = {
    commandId: "command_steer_01",
    expectedRevision: "4",
    input: { text: "Use the other API.", type: "text" },
    turnId: "turn_01",
  } as const;
  const previewResult = {
    ...steerParameters,
    inputDigest: "a".repeat(64),
    method: "turn.steer.preview",
    path: "interrupt-restart",
    proof: "p".repeat(43),
    validUntil: "2026-08-10T08:00:30.000Z",
  } as const;
  const confirmParameters = {
    ...steerParameters,
    inputDigest: previewResult.inputDigest,
    proof: previewResult.proof,
    validUntil: previewResult.validUntil,
  } as const;
  const sentTurn = {
    ...queuedTurn,
    id: "turn_02",
    input: steerParameters.input,
    sessionRevision: "5",
  } as const;
  const confirmResult = {
    delivery: "new",
    method: "turn.steer.confirm",
    path: "interrupt-restart",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId: "command_steer_01.send",
      createdAt: "2026-08-10T08:00:00.000Z",
      eventCursor: "9",
      method: "turn.send",
      receiptId: "receipt_turn_02",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "turn_02", type: "turn" },
      updatedAt: "2026-08-10T08:00:00.000Z",
    },
    source: { ...queuedTurn, revision: "6", state: "interrupted" },
    turn: sentTurn,
  } as const;

  it("accepts the preview input, a preview that binds it and a confirmation that repeats it", () => {
    expect(turnSteerPreviewParametersSchema.parse(steerParameters)).toEqual(
      steerParameters,
    );
    expect(turnSteerPreviewResultSchema.parse(previewResult)).toEqual(
      previewResult,
    );
    expect(turnSteerConfirmParametersSchema.parse(confirmParameters)).toEqual(
      confirmParameters,
    );
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "turn.steer.preview",
        parameters: steerParameters,
      }),
    ).toMatchObject({ method: "turn.steer.preview" });
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "turn.steer.confirm",
        parameters: confirmParameters,
      }),
    ).toMatchObject({ method: "turn.steer.confirm" });
    expect(localNodeSuccessResultSchema.parse(previewResult)).toMatchObject({
      method: "turn.steer.preview",
      path: "interrupt-restart",
    });
  });

  it("accepts a result that names the path taken", () => {
    expect(turnSteerConfirmResultSchema.parse(confirmResult)).toEqual(
      confirmResult,
    );
    expect(
      turnSteerConfirmResultSchema.parse({ ...confirmResult, path: "native" })
        .path,
    ).toBe("native");
    expect(localNodeSuccessResultSchema.parse(confirmResult)).toMatchObject({
      method: "turn.steer.confirm",
      path: "interrupt-restart",
    });
  });

  it("rejects a result without a path or with a fork path", () => {
    const { path: _path, ...unreported } = confirmResult;
    expect(turnSteerConfirmResultSchema.safeParse(unreported).success).toBe(
      false,
    );
    expect(
      turnSteerConfirmResultSchema.safeParse({
        ...confirmResult,
        path: "context-handoff",
      }).success,
    ).toBe(false);
    expect(
      turnSteerPreviewResultSchema.safeParse({
        ...previewResult,
        path: "context-handoff",
      }).success,
    ).toBe(false);
  });

  it("rejects a confirmation with no proof, a malformed digest, excess keys and a command id with no room for its steps", () => {
    const { proof: _proof, ...unproven } = confirmParameters;
    expect(turnSteerConfirmParametersSchema.safeParse(unproven).success).toBe(
      false,
    );
    expect(
      turnSteerConfirmParametersSchema.safeParse({
        ...confirmParameters,
        inputDigest: "sha256:abc",
      }).success,
    ).toBe(false);
    expect(
      turnSteerPreviewParametersSchema.safeParse({
        ...steerParameters,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      turnSteerPreviewParametersSchema.safeParse({
        ...steerParameters,
        proof: previewResult.proof,
      }).success,
    ).toBe(false);
    expect(
      turnSteerConfirmParametersSchema.safeParse({
        ...confirmParameters,
        commandId: "c".repeat(119),
      }).success,
    ).toBe(false);
    expect(
      turnSteerConfirmParametersSchema.safeParse({
        ...confirmParameters,
        commandId: "c".repeat(118),
      }).success,
    ).toBe(true);
  });

  it("rejects a proof that is not 43 URL-safe base64 characters, in a confirmation and in the preview that issues it", () => {
    const malformed = [
      "",
      "p".repeat(42),
      "p".repeat(44),
      `${"p".repeat(42)}=`,
      `${"p".repeat(42)}+`,
      `${"p".repeat(42)}/`,
      `${"p".repeat(42)} `,
      "é".repeat(43),
    ];
    const outcomes = malformed.map((proof) => ({
      confirm: turnSteerConfirmParametersSchema.safeParse({
        ...confirmParameters,
        proof,
      }).success,
      preview: turnSteerPreviewResultSchema.safeParse({
        ...previewResult,
        proof,
      }).success,
      proof,
    }));
    expect(outcomes).toEqual(
      malformed.map((proof) => ({ confirm: false, preview: false, proof })),
    );
    expect(
      turnSteerConfirmParametersSchema.safeParse({
        ...confirmParameters,
        proof: `${"A".repeat(20)}-_${"9".repeat(21)}`,
      }).success,
    ).toBe(true);
  });
});

const send = {
  commandId: "command_01",
  expectedRevision: "3",
  input: { text: "Next, run the tests.", type: "text" },
  sessionId: "session_01",
} as const;

const turn = {
  createdAt: "2026-10-23T08:00:00.000Z",
  id: "turn_01",
  input: send.input,
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "queued",
  updatedAt: "2026-10-23T08:00:00.000Z",
} as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "4",
  commandId: "command_01",
  createdAt: "2026-10-23T08:00:00.000Z",
  eventCursor: "8",
  method: "turn.send",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "turn_01", type: "turn" },
  updatedAt: "2026-10-23T08:00:00.000Z",
} as const;

describe("turn.send", () => {
  it("only queues: mode and expectedTurnId are not part of the contract", () => {
    const result = {
      delivery: "new",
      method: "turn.send",
      receipt,
      turn,
    } as const;
    expect(turnSendParametersSchema.safeParse(send).success).toBe(true);
    expect(
      turnSendParametersSchema.safeParse({
        ...send,
        expectedTurnId: "turn_00",
        mode: "steer",
      }).success,
    ).toBe(false);
    expect(turnSendResultSchema.safeParse(result).success).toBe(true);
    expect(
      turnSendResultSchema.safeParse({ ...result, mode: "steer" }).success,
    ).toBe(false);
  });
});

describe("turn.queue.list", () => {
  const entry = {
    createdAt: turn.createdAt,
    id: "turn_02",
    inputPreview: "Next, run the tests.",
    position: 1,
    revision: "1",
  } as const;
  const result = {
    activeTurn: { id: "turn_01", revision: "3", state: "running" },
    method: "turn.queue.list",
    queue: [entry],
    sessionId: "session_01",
  } as const;

  it("names the running turn and the turns waiting behind it", () => {
    expect(
      turnQueueListParametersSchema.safeParse({ sessionId: "session_01" })
        .success,
    ).toBe(true);
    expect(turnQueueListResultSchema.safeParse(result).success).toBe(true);
    const { activeTurn: _activeTurn, ...idle } = result;
    expect(turnQueueListResultSchema.safeParse(idle).success).toBe(true);
  });

  it("stays strict and bounded to the Session's pending-turn cap", () => {
    expect(MAX_SESSION_PENDING_TURNS).toBe(8);
    expect(
      turnQueueListResultSchema.safeParse({
        ...result,
        queue: Array.from(
          { length: MAX_SESSION_PENDING_TURNS },
          (_, index) => ({
            ...entry,
            id: `turn_${String(index + 10)}`,
            position: index + 1,
          }),
        ),
      }).success,
    ).toBe(true);
    expect(
      turnQueueListResultSchema.safeParse({
        ...result,
        queue: Array.from(
          { length: MAX_SESSION_PENDING_TURNS + 1 },
          (_, index) => ({
            ...entry,
            id: `turn_${String(index + 10)}`,
            position: index + 1,
          }),
        ),
      }).success,
    ).toBe(false);
    expect(
      turnQueueListResultSchema.safeParse({
        ...result,
        queue: [{ ...entry, input: { text: "full text", type: "text" } }],
      }).success,
    ).toBe(false);
    expect(
      turnQueueListResultSchema.safeParse({
        ...result,
        activeTurn: { ...result.activeTurn, state: "queued" },
      }).success,
    ).toBe(false);
    expect(
      turnQueueListParametersSchema.safeParse({
        extra: true,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
  });
});

describe("turn.cancel", () => {
  const parameters = {
    commandId: "command_cancel_01",
    expectedRevision: "1",
    turnId: "turn_02",
  } as const;

  it("cancels one queued turn at its own revision", () => {
    expect(turnCancelParametersSchema.safeParse(parameters).success).toBe(true);
    expect(
      turnCancelParametersSchema.safeParse({ ...parameters, all: true })
        .success,
    ).toBe(false);
    expect(
      turnCancelResultSchema.safeParse({
        delivery: "new",
        method: "turn.cancel",
        outcome: "cancelled",
        receipt: { ...receipt, method: "turn.cancel" },
        turn: {
          ...turn,
          failureReason: "turn_rejected",
          id: "turn_02",
          state: "failed",
        },
      }).success,
    ).toBe(true);
  });

  it("names whether the cancel won or lost the dispatch race", () => {
    const lost = {
      delivery: "new",
      method: "turn.cancel",
      outcome: "already_dispatched",
      receipt: { ...receipt, method: "turn.cancel" },
      turn: { ...turn, id: "turn_02", state: "running" },
    } as const;
    expect(turnCancelResultSchema.safeParse(lost).success).toBe(true);
    expect(
      turnCancelResultSchema.safeParse({
        delivery: lost.delivery,
        method: lost.method,
        receipt: lost.receipt,
        turn: lost.turn,
      }).success,
    ).toBe(false);
    expect(
      ["dispatched", "CANCELLED", "", undefined].map(
        (outcome) =>
          turnCancelResultSchema.safeParse({ ...lost, outcome }).success,
      ),
    ).toEqual([false, false, false, false]);
  });
});

describe("turn queue operations on the Node API", () => {
  it("are request and result members of the local Node contract", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "turn.queue.list",
        parameters: { sessionId: "session_01" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "turn.cancel",
        parameters: {
          commandId: "command_cancel_01",
          expectedRevision: "1",
          turnId: "turn_02",
        },
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        method: "turn.queue.list",
        queue: [],
        sessionId: "session_01",
      }).success,
    ).toBe(true);
  });
});

describe("turn error codes", () => {
  it("name the typed refusals a client branches on", () => {
    expect([...TURN_ERROR_CODES].sort()).toEqual([
      "turn_attachment_refused",
      "turn_not_queued",
      "turn_queue_full",
    ]);
  });
});

const sendWith = (attachments?: unknown) => ({
  attachments,
  commandId: "command_turn_01",
  expectedRevision: "3",
  input: queuedTurn.input,
  sessionId: queuedTurn.sessionId,
});
const picture = {
  data: "iVBORw0KGgo=",
  mediaType: "image/png",
  name: "screenshot.png",
};

describe("turn attachments", () => {
  it("travel on turn.send as bounded base64 files and read back as metadata only", () => {
    expect(turnSendParametersSchema.parse(sendWith([picture]))).toEqual(
      sendWith([picture]),
    );
    const metadata = {
      byteLength: 8,
      mediaType: "image/png",
      name: "screenshot.png",
      sha256: "a".repeat(64),
    };
    expect(
      turnSchema.parse({ ...queuedTurn, attachments: [metadata] }),
    ).toEqual({ ...queuedTurn, attachments: [metadata] });
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        attachments: [{ ...metadata, data: picture.data }],
      }).success,
    ).toBe(false);
    expect(
      turnSchema.safeParse({
        ...queuedTurn,
        attachments: [{ ...metadata, mediaType: "application/pdf" }],
      }).success,
    ).toBe(false);
  });

  it("leave a turn without them unchanged and refuse an empty list", () => {
    expect(turnSendParametersSchema.safeParse(sendWith()).success).toBe(true);
    expect(turnSendParametersSchema.safeParse(sendWith([])).success).toBe(
      false,
    );
    expect(
      turnSchema.safeParse({ ...queuedTurn, attachments: [] }).success,
    ).toBe(false);
  });

  it("bound the count, the encoded size, the encoding and the name", () => {
    expect(
      turnSendParametersSchema.safeParse(
        sendWith(Array.from({ length: MAX_TURN_ATTACHMENTS }, () => picture)),
      ).success,
    ).toBe(true);
    expect(
      turnSendParametersSchema.safeParse(
        sendWith(
          Array.from({ length: MAX_TURN_ATTACHMENTS + 1 }, () => picture),
        ),
      ).success,
    ).toBe(false);
    const atCeiling = "A".repeat(base64Length(MAX_TURN_ATTACHMENT_BYTES));
    expect(
      turnSendParametersSchema.safeParse(
        sendWith([{ ...picture, data: atCeiling }]),
      ).success,
    ).toBe(true);
    expect(
      turnSendParametersSchema.safeParse(
        sendWith([{ ...picture, data: `${atCeiling}AAAA` }]),
      ).success,
    ).toBe(false);
    ["", "AAA", "AA=A", "AA==AA==", "iVBO Rw0K", "iVBORw0K\n"].forEach(
      (data) => {
        expect(
          turnSendParametersSchema.safeParse(sendWith([{ ...picture, data }]))
            .success,
        ).toBe(false);
      },
    );
    [
      "",
      ".",
      "..",
      "a/b.png",
      "a\\b.png",
      "a\u0000.png",
      "x".repeat(129),
    ].forEach((name) => {
      expect(
        turnSendParametersSchema.safeParse(sendWith([{ ...picture, name }]))
          .success,
      ).toBe(false);
    });
    expect(
      turnSendParametersSchema.safeParse(
        sendWith([{ ...picture, extra: true }]),
      ).success,
    ).toBe(false);
  });

  it("carry any well-formed media type so the Node's allow-list can refuse it by name", () => {
    expect(
      turnSendParametersSchema.safeParse(
        sendWith([{ ...picture, mediaType: "application/x-msdownload" }]),
      ).success,
    ).toBe(true);
    ["image", "image/", "Image/PNG", "image/png; q=1", "/png"].forEach(
      (mediaType) => {
        expect(
          turnSendParametersSchema.safeParse(
            sendWith([{ ...picture, mediaType }]),
          ).success,
        ).toBe(false);
      },
    );
  });

  it("have a read operation that reports the limits of a Session's next send", () => {
    expect(
      turnAttachmentPolicyParametersSchema.parse({ sessionId: "session_01" }),
    ).toEqual({ sessionId: "session_01" });
    expect(turnAttachmentPolicyParametersSchema.safeParse({}).success).toBe(
      false,
    );
    const result = {
      accepted: true,
      maxBytes: MAX_TURN_ATTACHMENT_BYTES,
      mediaTypes: ["image/png"],
      method: "turn.attachment.policy",
      sessionId: "session_01",
    };
    expect(turnAttachmentPolicyResultSchema.parse(result)).toEqual(result);
    [
      { ...result, maxBytes: MAX_TURN_ATTACHMENT_BYTES + 1 },
      { ...result, maxBytes: 0 },
      { ...result, mediaTypes: ["application/pdf"] },
    ].forEach((invalid) => {
      expect(turnAttachmentPolicyResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    });
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "turn.attachment.policy",
        parameters: { sessionId: "session_01" },
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(result).success).toBe(true);
  });
});
