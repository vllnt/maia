import { Buffer } from "node:buffer";

import { it } from "@effect/vitest";
import {
  MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  MAX_TERMINAL_WAIT_EXCERPT_BYTES,
} from "@maiaos/protocol";
import { Effect, Exit, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";
import { seedRunningLiveTerminal } from "../../testing/live-terminal.js";
import { showTerminal } from "../storage/index.js";

import {
  type LiveTerminalOutputPolicy,
  makeLiveTerminalOutput,
} from "./output.js";
import { type LiveTerminalWaitContext, waitLiveTerminal } from "./wait.js";

const makeFixture = (policy?: LiveTerminalOutputPolicy) =>
  Effect.gen(function* () {
    const rawDatabase = makeSessionTestDatabase();
    const output = yield* makeLiveTerminalOutput(policy);
    const waitAdmission = yield* Semaphore.make(
      MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
    );
    const context: LiveTerminalWaitContext = {
      database: {
        showTerminal: (terminalId) =>
          Effect.sync(() => showTerminal(rawDatabase, terminalId)),
      },
      output,
      waitAdmission,
    };
    const seed = (terminalId: string) =>
      output.open(terminalId, 1, 0n).pipe(
        Effect.andThen(
          Effect.sync(() => {
            seedRunningLiveTerminal(rawDatabase, terminalId);
            return terminalId;
          }),
        ),
      );
    const markExited = (
      terminalId: string,
      exit: { readonly code: number; readonly signal?: string },
    ) => {
      rawDatabase
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'exited', revision = revision + 1,
               exit_code = ?, exit_signal = NULLIF(?, ''),
               exit_observed_at = updated_at
           WHERE terminal_id = ?`,
        )
        .run(exit.code, exit.signal ?? "", terminalId);
    };
    const append = (terminalId: string, text: string) =>
      output.append({
        bytes: Buffer.from(text, "utf8"),
        generation: 1,
        terminalId,
      });
    return { append, context, markExited, output, seed };
  });

describe("live terminal wait", () => {
  it.effect(
    "returns exit immediately for an already-exited terminal with sanitized excerpt",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, seed } = yield* makeFixture();
        const id = yield* seed("terminal_already_exited");
        yield* append(id, "\u001B[32mbuild ok\u001B[0m\r\n");
        markExited(id, { code: 0 });
        const result = yield* waitLiveTerminal(context, {
          terminalId: id,
          until: "exit",
        });
        expect(result).toEqual({
          cursor: "1",
          excerpt: "build ok\n",
          exitCode: 0,
          method: "terminal.wait",
          reason: "exit",
          terminalId: id,
        });
      }),
  );

  it.effect(
    "waits for a live exit event and returns exit code and signal",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, output, seed } =
          yield* makeFixture();
        const id = yield* seed("terminal_live_exit");
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            terminalId: id,
            timeoutMs: 5000,
            until: "exit",
          }),
        );
        yield* Effect.yieldNow;
        yield* append(id, "working...\n");
        markExited(id, { code: 137, signal: "kill" });
        yield* output.notifyExit(id);
        const result = yield* Fiber.join(waiting);
        expect(result).toEqual({
          cursor: "1",
          excerpt: "working...\n",
          exitCode: 137,
          method: "terminal.wait",
          reason: "exit",
          signal: "kill",
          terminalId: id,
        });
      }),
  );

  it.effect(
    "matches buffered and live patterns across ANSI split chunks and regex",
    () =>
      Effect.gen(function* () {
        const { append, context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_pattern");
        yield* append(id, "boot\n");
        yield* append(id, "READY\n");
        const buffered = yield* waitLiveTerminal(context, {
          pattern: "READY",
          terminalId: id,
          until: "pattern",
        });
        expect(buffered).toMatchObject({
          cursor: "2",
          reason: "pattern",
        });
        // After cursor 2, skip buffered READY and match live regex across split ANSI.
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            afterCursor: "2",
            pattern: "listening on :(\\d+)",
            patternMode: "regex",
            terminalId: id,
            timeoutMs: 5000,
            until: "pattern",
          }),
        );
        yield* Effect.yieldNow;
        yield* append(id, "listening \u001B[3");
        yield* Effect.yieldNow;
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* append(id, "2mon :8080\u001B[0m\n");
        const live = yield* Fiber.join(waiting);
        expect(live).toEqual({
          cursor: "4",
          excerpt: "listening on :8080\n",
          method: "terminal.wait",
          reason: "pattern",
          terminalId: id,
        });
      }),
  );

  it.effect(
    "resets quiet deadline on new output and settles once quietMs elapses",
    () =>
      Effect.gen(function* () {
        const { append, context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_quiet");
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            quietMs: 500,
            terminalId: id,
            timeoutMs: 5000,
            until: "quiet",
          }),
        );
        yield* TestClock.adjust("300 millis");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* append(id, "tick 1\n");
        yield* TestClock.adjust("300 millis");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("200 millis");
        const result = yield* Fiber.join(waiting);
        expect(result).toEqual({
          cursor: "1",
          excerpt: "tick 1\n",
          method: "terminal.wait",
          reason: "quiet",
          terminalId: id,
        });
      }),
  );

  it.effect(
    "returns timeout when timeoutMs elapses before condition is met",
    () =>
      Effect.gen(function* () {
        const { context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_timeout");
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            pattern: "never",
            terminalId: id,
            timeoutMs: 1200,
            until: "pattern",
          }),
        );
        yield* TestClock.adjust("1200 millis");
        const result = yield* Fiber.join(waiting);
        expect(result).toEqual({
          cursor: "0",
          excerpt: "",
          method: "terminal.wait",
          reason: "timeout",
          terminalId: id,
        });
      }),
  );

  it.effect(
    "reports ring gap when afterCursor was evicted and rejects cursor ahead of head",
    () =>
      Effect.gen(function* () {
        const small: LiveTerminalOutputPolicy = {
          generationCursors: 100n,
          globalBytes: 30,
          globalChunks: 100,
          terminalBytes: 30,
          terminalChunks: 100,
          terminalLines: 100,
        };
        const { append, context, seed } = yield* makeFixture(small);
        const id = yield* seed("terminal_gap");
        yield* append(id, "12345678901234567890");
        yield* append(id, "abcdefghijREADY12345");
        const result = yield* waitLiveTerminal(context, {
          afterCursor: "0",
          pattern: "READY",
          terminalId: id,
          until: "pattern",
        });
        expect(result.reason).toBe("pattern");
        expect(result.gap).toEqual({
          oldestAvailableCursor: "2",
          reason: "cursor_expired",
          recovery: "resync-required",
        });
        const ahead = yield* Effect.flip(
          waitLiveTerminal(context, {
            afterCursor: "99",
            terminalId: id,
            until: "exit",
          }),
        );
        expect(ahead.code).toBe("storage_conflict");
      }),
  );

  it.effect(
    "strips ANSI and caps excerpt to 4096 UTF-8 bytes on a codepoint boundary",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, seed } = yield* makeFixture();
        const id = yield* seed("terminal_excerpt_cap");
        const emoji = "\u{1F680}";
        yield* append(id, `\u001B[31m${emoji.repeat(1200)}\u001B[0m`);
        markExited(id, { code: 0 });
        const result = yield* waitLiveTerminal(context, {
          terminalId: id,
          until: "exit",
        });
        expect(Buffer.byteLength(result.excerpt, "utf8")).toBeLessThanOrEqual(
          MAX_TERMINAL_WAIT_EXCERPT_BYTES,
        );
        expect(Buffer.byteLength(result.excerpt, "utf8")).toBe(4096);
        expect(result.excerpt.includes("\uFFFD")).toBe(false);
        expect(result.excerpt.includes("\u001B")).toBe(false);
      }),
  );

  it.effect("refuses ReDoS and overlong patterns with frame_invalid", () =>
    Effect.gen(function* () {
      const { context, seed } = yield* makeFixture();
      const id = yield* seed("terminal_invalid_pattern");
      yield* Effect.forEach(
        [
          {
            pattern: "(a+)+",
            patternMode: "regex",
            terminalId: id,
            until: "pattern",
          },
          {
            pattern: "(a)\\1",
            patternMode: "regex",
            terminalId: id,
            until: "pattern",
          },
          {
            pattern: "x".repeat(257),
            terminalId: id,
            until: "pattern",
          },
        ],
        (bad) =>
          Effect.gen(function* () {
            const failure = yield* Effect.flip(waitLiveTerminal(context, bad));
            expect(failure.code).toBe("frame_invalid");
          }),
      );
    }),
  );

  it.effect(
    "enforces the global 32 active long-poll cap and releases permits on interruption",
    () =>
      Effect.gen(function* () {
        const { context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_cap");
        const fibers = yield* Effect.forEach(
          Array.from({ length: MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL }),
          () =>
            Effect.forkChild(
              waitLiveTerminal(context, {
                terminalId: id,
                timeoutMs: 10_000,
                until: "exit",
              }),
            ).pipe(Effect.tap(() => Effect.yieldNow)),
        );
        const overflow = yield* Effect.flip(
          waitLiveTerminal(context, {
            terminalId: id,
            timeoutMs: 1000,
            until: "exit",
          }),
        );
        expect(overflow.code).toBe("saturated");
        const first = fibers[0];
        expect(first).toBeDefined();
        if (first !== undefined) {
          yield* Fiber.interrupt(first);
          const exit = yield* Fiber.await(first);
          expect(Exit.isFailure(exit)).toBe(true);
        }
        // One permit freed: a new wait now enters and times out cleanly instead of saturating.
        const admitted = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            terminalId: id,
            timeoutMs: 100,
            until: "exit",
          }),
        );
        yield* TestClock.adjust("100 millis");
        expect((yield* Fiber.join(admitted)).reason).toBe("timeout");
        yield* Effect.forEach(fibers.slice(1), Fiber.interrupt);
      }),
  );
});
