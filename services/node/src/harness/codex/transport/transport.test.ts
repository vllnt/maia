import { MAX_TURN_ATTACHMENT_BYTES } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { makeScriptedTestProcess } from "../../../runtime/process/resource/index.js";

import { CodexJsonLineTransport, makeCodexTransport } from "./transport.js";

const makeTransport = (
  offerInput: (bytes: Uint8Array) => boolean = () => true,
) => new CodexJsonLineTransport(offerInput);

/** The most bytes one write to a managed process's input carries; the native process host refuses more. */
const hostChunkBytes = 16 * 1024;

/**
 * Writes one record through a transport over a process whose input refuses a
 * chunk larger than the native process host takes, and returns what the
 * process read, or the transport's failure.
 */
const writeThroughHost = (record: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const expected = Buffer.byteLength(`${record}\n`);
      const chunks: Uint8Array[] = [];
      let read = 0;
      const drained = yield* Deferred.make<true>();
      const transport = yield* makeCodexTransport(
        makeScriptedTestProcess({
          exit: Effect.never,
          standardError: Stream.never,
          standardInput: {
            close: Effect.void,
            write: (chunk) =>
              chunk.byteLength > hostChunkBytes
                ? Effect.fail(
                    makeNodeRuntimeError(
                      "frame_invalid",
                      "The Maia native process-host protocol failed closed.",
                    ),
                  )
                : Effect.suspend(() => {
                    chunks.push(chunk);
                    read += chunk.byteLength;
                    return read === expected
                      ? Deferred.succeed(drained, true)
                      : Effect.void;
                  }),
          },
          standardOutput: Stream.never,
          terminate: Effect.succeed({
            proof: "cooperative_group_complete",
            state: "clean",
          }),
          treeId: "tree_codex",
        }),
      );
      transport.write(record);
      return yield* Effect.raceFirst(
        Deferred.await(drained).pipe(Effect.as({ chunks })),
        transport
          .failure()
          .pipe(
            Effect.catch((error) => Effect.succeed({ failed: error.reason })),
          ),
      );
    }),
  );

describe("Codex transport input", () => {
  it.each([
    ["a 32 KiB image", 32 * 1024],
    ["an image at the turn's attachment cap", MAX_TURN_ATTACHMENT_BYTES],
  ])(
    "hands the process a turn with %s whole, in chunks the process host takes",
    async (_, size) => {
      const record = JSON.stringify({
        id: 3,
        method: "turn/start",
        params: {
          input: [
            { text: "What colour is the image?", type: "text" },
            {
              type: "image",
              url: `data:image/png;base64,${Buffer.alloc(size, 7).toString("base64")}`,
            },
          ],
          threadId: "thread_1",
        },
      });
      const result = await Effect.runPromise(writeThroughHost(record));
      expect(result).not.toHaveProperty("failed");
      const chunks = "chunks" in result ? result.chunks : [];
      expect(chunks.every((chunk) => chunk.byteLength <= hostChunkBytes)).toBe(
        true,
      );
      expect(Buffer.concat(chunks).toString("utf8")).toBe(`${record}\n`);
    },
  );
});

describe("Codex transport", () => {
  it("typed-fails instead of dropping an over-capacity idle notification backlog", async () => {
    const transport = makeTransport();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.forkChild(
          Effect.result(transport.failure()),
        );
        yield* Effect.yieldNow;
        const records = Array.from({ length: 1025 }, (_, index) =>
          JSON.stringify({
            method: "thread/status/changed",
            params: { index },
          }),
        ).join("\n");
        transport.acceptStdout(Buffer.from(`${records}\n`, "utf8"));
        return yield* Fiber.join(failure);
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "output_limit_exceeded" },
    });
    transport.release();
  });

  it("settles the process-lifetime reader once when managed output exits", async () => {
    const transport = makeTransport();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.forkChild(
          Effect.result(transport.failure()),
        );
        yield* Effect.yieldNow;
        transport.acceptRuntimeExit();
        transport.acceptRuntimeExit();
        return yield* Fiber.join(failure);
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "runtime_exited" },
    });
    transport.release();
  });

  it("hands remaining records in one chunk to a reentrantly registered route", () => {
    const transport = makeTransport();
    const observations: string[] = [];
    const firstRegistration = transport.register({
      maximumBytes: 1024,
      maximumChunks: 2,
      maximumRecords: 2,
      onFailure: vi.fn(),
      onRecord: () => {
        observations.push("first");
        firstRegistration.release();
        transport.register({
          maximumBytes: 1024,
          maximumChunks: 2,
          maximumRecords: 2,
          onFailure: vi.fn(),
          onRecord: () => {
            observations.push("second");
            return "consume";
          },
          outputFailureReason: "protocol_invalid",
        });
        return "consume";
      },
      outputFailureReason: "protocol_invalid",
    });

    transport.acceptStdout(Buffer.from('{"id":1}\n{"id":2}\n', "utf8"));
    expect(observations).toEqual(["first", "second"]);
    transport.release();
  });

  it("removes an interrupted failure waiter without consuming the exit", async () => {
    const transport = makeTransport();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const interrupted = yield* Effect.forkChild(transport.failure());
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(interrupted);
        const active = yield* Effect.forkChild(
          Effect.result(transport.failure()),
        );
        yield* Effect.yieldNow;
        transport.acceptRuntimeExit();
        return yield* Fiber.join(active);
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "runtime_exited" },
    });
    transport.release();
  });

  it("fails closed when bounded managed input admission rejects a record", async () => {
    const transport = makeTransport(() => false);
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.forkChild(
          Effect.result(transport.failure()),
        );
        transport.write('{"method":"initialize"}');
        return yield* Fiber.join(failure);
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "input_limit_exceeded" },
    });
    transport.release();
  });

  it("rejects an unterminated final record when managed output closes", async () => {
    const transport = makeTransport();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.forkChild(
          Effect.result(transport.failure()),
        );
        transport.acceptStdout(Buffer.from('{"id":1}', "utf8"));
        transport.acceptRuntimeExit();
        return yield* Fiber.join(failure);
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { processEnded: true, reason: "protocol_invalid" },
    });
    transport.release();
  });
});
