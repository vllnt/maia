import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  officialMinimalAgentMessage,
  officialMinimalTurn,
} from "../codex-app-server-0.147-oracle.test-support.js";
import { CODEX_ADAPTER_BOUNDS } from "../session-protocol.js";
import { type CodexOwnedProcess, CodexTransportFailure } from "../transport.js";

import { encodeCodexAdapterDiscriminator } from "./observability.js";
import {
  CodexTurnFailure,
  interruptCodexTurn,
  startCodexTurn,
} from "./transport.js";

const textElementsKey = "text_elements";
const expectedTurnStartRecord = {
  id: 4,
  method: "turn/start",
  params: {
    approvalPolicy: "never",
    input: [
      {
        text: "Inspect the repository.",
        [textElementsKey]: [],
        type: "text",
      },
    ],
    threadId: "runtime_thread_01",
  },
} as const;
const binding = {
  executableVersion: "0.147.0",
  runtimeSessionId: "runtime_session_01",
  runtimeThreadId: "runtime_thread_01",
} as const;
const runtimeTurnId = officialMinimalTurn("inProgress").id;

const ignoreTransportFailure = (
  _failure: Effect.Effect<never, CodexTransportFailure>,
): void => {
  /* unused until register */
};

const consumeRecord = (_value: unknown): "consume" => "consume";

const ignoreVoid = (): void => {
  /* test stub */
};

const makeOwned = () => {
  let onFailure = ignoreTransportFailure;
  let onRecord = consumeRecord;
  const writes: string[] = [];
  const push = (value: unknown): void => {
    try {
      onRecord(value);
    } catch (error) {
      if (error instanceof CodexTransportFailure) {
        onFailure(Effect.fail(error));
        return;
      }
      throw error;
    }
  };
  const owned = {
    handleCleanupFailure: () => Effect.void,
    process: {
      terminate: Effect.succeed({ state: "clean" as const }),
    },
    transport: {
      register: (route: {
        readonly onFailure: (
          failure: Effect.Effect<never, CodexTransportFailure>,
        ) => void;
        readonly onRecord: (value: unknown) => "consume";
      }) => {
        onFailure = route.onFailure;
        onRecord = route.onRecord;
        return { release: ignoreVoid };
      },
      write: (record: string) => {
        writes.push(record);
      },
    },
    writeCleanupBarrier: () => Effect.void,
  } as unknown as CodexOwnedProcess;
  return { owned, push, writes };
};

const overflowPrestart = (input: {
  readonly owned: CodexOwnedProcess;
  readonly prompt: string;
  readonly push: (value: unknown) => void;
  readonly records: readonly unknown[];
}) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      startCodexTurn(input.owned, binding, {
        text: input.prompt,
        type: "text",
      }),
    );
    yield* Effect.yieldNow;
    input.records.forEach((record) => {
      input.push(record);
    });
    const result = yield* Effect.result(Fiber.join(fiber));
    const span = yield* Effect.currentSpan;
    return {
      attributes: Object.fromEntries(span.attributes),
      result,
    };
  }).pipe(Effect.withSpan("a1p.prestart"));

const expectProtocolInvalid = (
  observed: {
    readonly attributes: Record<string, unknown>;
    readonly result: {
      readonly _tag: string;
      readonly failure?: unknown;
    };
  },
  discriminator: {
    readonly issueCode: "bound";
    readonly method: "item.completed" | "prestart";
    readonly stage: "message_bound" | "prestart_bound";
  },
  prompt: string,
) => {
  expect(observed.result._tag).toBe("Failure");
  const failure = observed.result.failure;
  expect(failure).toBeInstanceOf(CodexTurnFailure);
  expect(failure).toMatchObject({
    discriminator,
    reason: "protocol_invalid",
  });
  expect(observed.attributes).toMatchObject({
    adapterIssueCode: discriminator.issueCode,
    adapterMethod: discriminator.method,
    adapterStage: discriminator.stage,
  });
  const serialized = JSON.stringify({
    attributes: observed.attributes,
    failure,
  });
  expect(serialized).not.toContain(prompt);
  expect(serialized).not.toContain("/Users");
  expect(serialized).not.toContain("actual");
  expect(failure).toBeInstanceOf(Error);
  if (failure instanceof Error) {
    expect(failure.message).toBe("protocol_invalid");
    expect(failure.message).not.toContain("The Codex pre-start");
  }
};

describe("Codex turn transport", () => {
  it("starts a turn from official-minimal frames and emittedAtMs extras", async () => {
    const { owned, push } = makeOwned();
    const completion = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          emittedAtMs: 1234,
          method: "turn/started",
          params: {
            threadId: binding.runtimeThreadId,
            turn: officialMinimalTurn("inProgress"),
          },
        });
        push({
          extra: true,
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(fiber);
        push({
          emittedAtMs: 2000,
          method: "turn/completed",
          params: {
            threadId: binding.runtimeThreadId,
            turn: {
              ...officialMinimalTurn("completed"),
              items: [officialMinimalAgentMessage],
            },
          },
        });
        return yield* running.completion;
      }),
    );
    expect(completion).toMatchObject({
      responseText: "Repository inspected.",
      state: "completed",
    });
  });

  it("fails closed at the independent 32-record pre-start bound", async () => {
    const { owned, push } = makeOwned();
    const prompt = "secret-prompt-record-bound";
    const observed = await Effect.runPromise(
      overflowPrestart({
        owned,
        prompt,
        push,
        records: Array.from({ length: 33 }, (_, index) => ({
          method: "thread/status/changed",
          params: { index },
        })),
      }),
    );
    expectProtocolInvalid(
      observed,
      {
        issueCode: "bound",
        method: "prestart",
        stage: "prestart_bound",
      },
      prompt,
    );
  });

  it("fails closed at the independent 65536-byte pre-start bound", async () => {
    const { owned, push } = makeOwned();
    const prompt = "secret-prompt-byte-bound";
    const observed = await Effect.runPromise(
      overflowPrestart({
        owned,
        prompt,
        push,
        records: [
          {
            method: "thread/status/changed",
            params: { pad: "x".repeat(65_536) },
          },
        ],
      }),
    );
    expectProtocolInvalid(
      observed,
      {
        issueCode: "bound",
        method: "prestart",
        stage: "prestart_bound",
      },
      prompt,
    );
    expect(JSON.stringify(observed)).not.toContain("x".repeat(64));
  });

  it("fails closed when accumulated item/completed messages exceed count", async () => {
    const { owned, push } = makeOwned();
    const prompt = "secret-prompt-message-count";
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: prompt,
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(fiber);
        Array.from(
          { length: CODEX_ADAPTER_BOUNDS.accumulatedMessages + 1 },
          (_, index) => ({
            method: "item/completed",
            params: {
              completedAtMs: index,
              item: {
                id: `item_${String(index)}`,
                text: "m",
                type: "agentMessage",
              },
              threadId: binding.runtimeThreadId,
              turnId: runtimeTurnId,
            },
          }),
        ).forEach((record) => {
          push(record);
        });
        const result = yield* Effect.result(running.completion);
        const span = yield* Effect.currentSpan;
        return {
          attributes: Object.fromEntries(span.attributes),
          result,
        };
      }).pipe(Effect.withSpan("a1p.messages")),
    );
    expectProtocolInvalid(
      observed,
      {
        issueCode: "bound",
        method: "item.completed",
        stage: "message_bound",
      },
      prompt,
    );
  });

  it("completes after the exact accumulated message-count bound", async () => {
    const { owned, push } = makeOwned();
    const completion = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(fiber);
        Array.from(
          { length: CODEX_ADAPTER_BOUNDS.accumulatedMessages },
          (_, index) => ({
            method: "item/completed",
            params: {
              completedAtMs: index,
              item: {
                id: `item_${String(index)}`,
                phase: "commentary",
                text: "m",
                type: "agentMessage",
              },
              threadId: binding.runtimeThreadId,
              turnId: runtimeTurnId,
            },
          }),
        ).forEach((record) => {
          push(record);
        });
        push({
          method: "turn/completed",
          params: {
            threadId: binding.runtimeThreadId,
            turn: {
              ...officialMinimalTurn("completed"),
              items: [officialMinimalAgentMessage],
            },
          },
        });
        return yield* running.completion;
      }),
    );
    expect(completion).toMatchObject({
      responseText: "Repository inspected.",
      state: "completed",
    });
  });

  it("accepts exact accumulated UTF-8 bytes and rejects one extra", async () => {
    const { owned, push } = makeOwned();
    const prompt = "secret-prompt-message-bytes";
    const half = "é".repeat(CODEX_ADAPTER_BOUNDS.accumulatedMessageBytes / 4);
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: prompt,
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(fiber);
        push({
          method: "item/completed",
          params: {
            completedAtMs: 1,
            item: {
              id: "item_half",
              text: half,
              type: "agentMessage",
            },
            threadId: binding.runtimeThreadId,
            turnId: runtimeTurnId,
          },
        });
        push({
          method: "item/completed",
          params: {
            completedAtMs: 2,
            item: {
              id: "item_overflow",
              text: `${half}x`,
              type: "agentMessage",
            },
            threadId: binding.runtimeThreadId,
            turnId: runtimeTurnId,
          },
        });
        const result = yield* Effect.result(running.completion);
        const span = yield* Effect.currentSpan;
        return {
          attributes: Object.fromEntries(span.attributes),
          result,
        };
      }).pipe(Effect.withSpan("a1p.message-bytes")),
    );
    expectProtocolInvalid(
      observed,
      {
        issueCode: "bound",
        method: "item.completed",
        stage: "message_bound",
      },
      prompt,
    );
    expect(JSON.stringify(observed)).not.toContain(half.slice(0, 32));
  });

  it("writes official turn/interrupt and settles only on turn/completed interrupted", async () => {
    const { owned, push, writes } = makeOwned();
    let settled = false;
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const startFiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(startFiber);
        const completionFiber = yield* Effect.forkChild(
          running.completion.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                settled = true;
              }),
            ),
          ),
        );
        const interruptFiber = yield* Effect.forkChild(
          interruptCodexTurn(running),
        );
        yield* Effect.yieldNow;
        expect(writes.map((record) => JSON.parse(record) as unknown)).toEqual([
          expectedTurnStartRecord,
          {
            id: 5,
            method: "turn/interrupt",
            params: {
              threadId: binding.runtimeThreadId,
              turnId: runtimeTurnId,
            },
          },
        ]);
        push({ extra: true, id: 5, result: { unexpected: true } });
        const acknowledgement = yield* Fiber.join(interruptFiber);
        expect(acknowledgement).toEqual({ acknowledged: true });
        expect(settled).toBe(false);
        push({
          method: "turn/completed",
          params: {
            threadId: binding.runtimeThreadId,
            turn: officialMinimalTurn("interrupted"),
          },
        });
        return yield* Fiber.join(completionFiber);
      }),
    );
    expect(observed).toEqual({ state: "interrupted" });
    expect(settled).toBe(true);
  });

  it("does not emit turn/interrupt when the start fiber is interrupted", async () => {
    const { owned, writes } = makeOwned();
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
      }),
    );
    expect(writes.map((record) => JSON.parse(record) as unknown)).toEqual([
      expectedTurnStartRecord,
    ]);
    expect(writes.join("\n")).not.toContain("turn/interrupt");
  });

  it("treats Fiber interruption of the interrupt wait as cleanup, not settlement", async () => {
    const { owned, push, writes } = makeOwned();
    let settled = false;
    const completion = await Effect.runPromise(
      Effect.gen(function* () {
        const startFiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(startFiber);
        const completionFiber = yield* Effect.forkChild(
          running.completion.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                settled = true;
              }),
            ),
          ),
        );
        const interruptFiber = yield* Effect.forkChild(
          interruptCodexTurn(running),
        );
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(interruptFiber);
        expect(settled).toBe(false);
        expect(writes.some((record) => record.includes("turn/interrupt"))).toBe(
          true,
        );
        push({
          extra: true,
          id: 5,
          result: {},
        });
        expect(settled).toBe(false);
        push({
          method: "turn/completed",
          params: {
            threadId: binding.runtimeThreadId,
            turn: officialMinimalTurn("interrupted"),
          },
        });
        return yield* Fiber.join(completionFiber);
      }),
    );
    expect(completion).toEqual({ state: "interrupted" });
    expect(settled).toBe(true);
  });

  it("fails a hostile interrupt result with a redacted turn.interrupt discriminator", async () => {
    const { owned, push } = makeOwned();
    const prompt = "secret-interrupt-result";
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const startFiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: prompt,
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(startFiber);
        const interruptFiber = yield* Effect.forkChild(
          interruptCodexTurn(running),
        );
        yield* Effect.yieldNow;
        push({
          id: 5,
          result: prompt,
          unexpected: {
            actual: "/Users/secret/home",
            pad: "PAD_SECRET",
          },
        });
        const interrupt = yield* Effect.result(Fiber.join(interruptFiber));
        const completion = yield* Effect.result(running.completion);
        const span = yield* Effect.currentSpan;
        return {
          attributes: Object.fromEntries(span.attributes),
          completion,
          interrupt,
        };
      }).pipe(Effect.withSpan("a1d.interrupt")),
    );
    expect(observed.interrupt._tag).toBe("Failure");
    expect(observed.completion._tag).toBe("Failure");
    if (observed.interrupt._tag !== "Failure") {
      throw new Error("expected interrupt acknowledgement to fail closed");
    }
    if (observed.completion._tag !== "Failure") {
      throw new Error("expected turn completion to fail closed");
    }
    expect(observed.interrupt.failure).toMatchObject({
      discriminator: {
        issueCode: "type",
        method: "turn.interrupt",
        stage: "decode_turn",
      },
      reason: "protocol_invalid",
    });
    expect(observed.completion.failure).toMatchObject({
      discriminator: {
        issueCode: "type",
        method: "turn.interrupt",
        stage: "decode_turn",
      },
      reason: "protocol_invalid",
    });
    expect(observed.attributes).toMatchObject({
      adapterIssueCode: "type",
      adapterMethod: "turn.interrupt",
      adapterStage: "decode_turn",
    });
    const serialized = JSON.stringify(observed);
    expect(serialized).not.toContain(prompt);
    expect(serialized).not.toContain("PAD_SECRET");
    expect(serialized).not.toContain("/Users");
    expect(serialized).not.toContain("actual");
  });

  it("does not emit a second native interrupt after the turn has settled", async () => {
    const { owned, push, writes } = makeOwned();
    await Effect.runPromise(
      Effect.gen(function* () {
        const startFiber = yield* Effect.forkChild(
          startCodexTurn(owned, binding, {
            text: "Inspect the repository.",
            type: "text",
          }),
        );
        yield* Effect.yieldNow;
        push({
          id: 4,
          result: { turn: officialMinimalTurn("inProgress") },
        });
        const running = yield* Fiber.join(startFiber);
        push({
          method: "turn/completed",
          params: {
            threadId: binding.runtimeThreadId,
            turn: officialMinimalTurn("completed"),
          },
        });
        yield* running.completion;
        const late = yield* Effect.result(interruptCodexTurn(running));
        expect(late._tag).toBe("Failure");
      }),
    );
    expect(
      writes.filter((record) => record.includes("turn/interrupt")),
    ).toEqual([]);
  });

  it("encodes a closed discriminator under 256 bytes", () => {
    const encoded = encodeCodexAdapterDiscriminator({
      issueCode: "bound",
      method: "prestart",
      stage: "prestart_bound",
    });
    expect(JSON.parse(encoded)).toEqual({
      issueCode: "bound",
      method: "prestart",
      stage: "prestart_bound",
    });
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThanOrEqual(
      256,
    );
    expect(encoded).not.toMatch(/prompt|account|\/Users|actual/u);
  });
});
