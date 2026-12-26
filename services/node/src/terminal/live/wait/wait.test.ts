import { Buffer } from "node:buffer";

import { it } from "@effect/vitest";
import {
  MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  MAX_TERMINAL_WAIT_EXCERPT_BYTES,
} from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../testing/processes/index.js";
import { showTerminal } from "../../storage/index.js";
import {
  type LiveTerminalOutputPolicy,
  makeLiveTerminalOutput,
} from "../output/index.js";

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
    const markDisconnected = (terminalId: string) => {
      rawDatabase
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'disconnected', revision = revision + 1,
               cleanup_state = 'unknown', cleanup_reason = 'host_failed'
           WHERE terminal_id = ?`,
        )
        .run(terminalId);
    };
    const append = (terminalId: string, text: string) =>
      output.append({
        bytes: Buffer.from(text, "utf8"),
        generation: 1,
        terminalId,
      });
    return { append, context, markDisconnected, markExited, output, seed };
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

  it.effect(
    "refuses unsupported regex features and overlong patterns with frame_invalid",
    () =>
      Effect.gen(function* () {
        const { context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_invalid_pattern");
        yield* Effect.forEach(
          [
            {
              pattern: "(?=a)",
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
              const failure = yield* Effect.flip(
                waitLiveTerminal(context, bad),
              );
              expect(failure.code).toBe("frame_invalid");
            }),
        );
      }),
  );

  it.effect(
    "runs adversarial backtracking regexes in linear time through Thompson NFA",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, seed } = yield* makeFixture();
        const id = yield* seed("terminal_linear_regex");
        yield* append(id, `${"a".repeat(2000)}!`);
        markExited(id, { code: 0 });
        yield* Effect.forEach(
          ["(a+)+$", "(a|a)+$", "(a|ab)+$"] as const,
          (pattern) =>
            Effect.gen(function* () {
              const started = performance.now();
              const result = yield* waitLiveTerminal(context, {
                pattern,
                patternMode: "regex",
                terminalId: id,
                timeoutMs: 1000,
                until: "pattern",
              });
              expect(result.reason).toBe("exit");
              expect(performance.now() - started).toBeLessThan(100);
            }),
        );
      }),
  );

  it.effect(
    "matches at the start of a 32 KiB chunk before rolling suffix trim",
    () =>
      Effect.gen(function* () {
        const { append, context, seed } = yield* makeFixture();
        const id = yield* seed("terminal_32k_chunk");
        yield* append(id, `NEEDLE_AT_START\n${"z".repeat(30_000)}`);
        const result = yield* waitLiveTerminal(context, {
          pattern: "NEEDLE_AT_START",
          terminalId: id,
          timeoutMs: 1000,
          until: "pattern",
        });
        expect(result.reason).toBe("pattern");
        expect(Buffer.byteLength(result.excerpt, "utf8")).toBeLessThanOrEqual(
          MAX_TERMINAL_WAIT_EXCERPT_BYTES,
        );
      }),
  );

  it.effect("resets rolling match window across a live ring eviction gap", () =>
    Effect.gen(function* () {
      const { append, context, seed } = yield* makeFixture({
        generationCursors: 100n,
        globalBytes: 128 * 1024,
        globalChunks: 10,
        terminalBytes: 128 * 1024,
        terminalChunks: 1,
        terminalLines: 1000,
      });
      const id = yield* seed("terminal_gap_reset");
      yield* append(id, "HEL");
      const waiting = yield* Effect.forkChild(
        waitLiveTerminal(context, {
          pattern: "HELLO",
          terminalId: id,
          timeoutMs: 200,
          until: "pattern",
        }),
      );
      yield* Effect.yieldNow;
      // One >32 KiB append emits two chunks atomically; terminalChunks=1 evicts
      // chunk 2 before notifying the waiter, leaving chunk 3 ("LO").
      yield* append(id, `${"x".repeat(32 * 1024)}LO`);
      yield* TestClock.adjust("200 millis");
      const result = yield* Fiber.join(waiting);
      expect(result.reason).toBe("timeout");
      expect(result.gap).toEqual({
        oldestAvailableCursor: "3",
        reason: "cursor_expired",
        recovery: "resync-required",
      });
    }),
  );

  it.effect(
    "strips unbounded multi-chunk OSC strings without leaking or matching inside them",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, seed } = yield* makeFixture();
        const id = yield* seed("terminal_long_osc");
        yield* append(id, `\u001B]0;SECRET_TITLE_${"x".repeat(320)}`);
        yield* append(id, `${"y".repeat(220)}\u0007visible-one\n`);
        yield* append(id, `\u001B]0;${"z".repeat(300)}\u001B`);
        yield* append(id, "\\visible-two\n");
        markExited(id, { code: 0 });
        const result = yield* waitLiveTerminal(context, {
          pattern: "SECRET_TITLE",
          terminalId: id,
          until: "pattern",
        });
        expect(result.reason).toBe("exit");
        expect(result.excerpt).toBe("visible-one\nvisible-two\n");
      }),
  );

  it.effect(
    "ignores unrelated terminal noise during quiet wait and wakes on disconnected",
    () =>
      Effect.gen(function* () {
        const { append, context, markDisconnected, output, seed } =
          yield* makeFixture();
        const target = yield* seed("terminal_quiet_target");
        const noisy = yield* seed("terminal_quiet_noisy");
        const quietWait = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            quietMs: 200,
            terminalId: target,
            timeoutMs: 1000,
            until: "quiet",
          }),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("150 millis");
        yield* append(noisy, "unrelated output\n");
        yield* TestClock.adjust("50 millis");
        expect((yield* Fiber.join(quietWait)).reason).toBe("quiet");

        const disconnectWait = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            terminalId: target,
            timeoutMs: 5000,
            until: "exit",
          }),
        );
        yield* Effect.yieldNow;
        yield* append(target, "before disconnect\n");
        yield* Effect.yieldNow;
        expect(disconnectWait.pollUnsafe()).toBeUndefined();
        markDisconnected(target);
        yield* output.notifyExit(target);
        expect((yield* Fiber.join(disconnectWait)).reason).toBe("exit");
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

  it.effect(
    "clears all waiter registrations after terminal exit and after cancellation",
    () =>
      Effect.gen(function* () {
        const { context, markExited, output, seed } = yield* makeFixture();
        const id = yield* seed("terminal_waiter_cleanup");
        const onExit = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            terminalId: id,
            timeoutMs: 5000,
            until: "exit",
          }),
        );
        yield* Effect.yieldNow;
        expect(output.waiterCount()).toBe(1);
        markExited(id, { code: 0 });
        yield* output.notifyExit(id);
        expect((yield* Fiber.join(onExit)).reason).toBe("exit");
        expect(output.waiterCount()).toBe(0);

        const id2 = yield* seed("terminal_waiter_cancel");
        const cancelled = yield* Effect.forkChild(
          waitLiveTerminal(context, {
            terminalId: id2,
            timeoutMs: 5000,
            until: "exit",
          }),
        );
        yield* Effect.yieldNow;
        expect(output.waiterCount()).toBe(1);
        yield* Fiber.interrupt(cancelled);
        expect(output.waiterCount()).toBe(0);
      }),
  );

  it.effect(
    "uses output time for quiet deadlines, reconciles boundary exit, and yields across long replays",
    () =>
      Effect.gen(function* () {
        const { append, context, markExited, output, seed } =
          yield* makeFixture();
        const quietId = yield* seed("terminal_quiet_boundary");
        const delayedContext: LiveTerminalWaitContext = {
          ...context,
          database: {
            showTerminal: (terminalId) =>
              TestClock.adjust("50 millis").pipe(
                Effect.andThen(context.database.showTerminal(terminalId)),
              ),
          },
        };
        const quietWait = yield* Effect.forkChild(
          waitLiveTerminal(delayedContext, {
            quietMs: 200,
            terminalId: quietId,
            timeoutMs: 1000,
            until: "quiet",
          }),
        );
        yield* Effect.yieldNow;
        // Start time was t=50 (after initial showTerminal), quietAtMs=250.
        // Output lands at t=100; showTerminal delays observation to t=150,
        // but quiet deadline uses output time (100+200=300), not 150+200=350.
        yield* TestClock.adjust("50 millis");
        yield* append(quietId, "output at 100\n");
        yield* Effect.yieldNow;
        yield* TestClock.adjust("149 millis");
        expect(quietWait.pollUnsafe()).toBeUndefined();
        // Exit lands right before the t=300 quiet boundary without notifyExit;
        // coherent final reconciliation reports exit instead of quiet.
        markExited(quietId, { code: 0 });
        yield* TestClock.adjust("1 millis");
        const settled = yield* Fiber.join(quietWait);
        expect(settled.reason).toBe("exit");
        expect(output.waiterCount()).toBe(0);

        // Long replay (>16 chunks) matches cleanly across yield batches.
        const replayId = yield* seed("terminal_long_replay");
        yield* Effect.forEach(Array.from({ length: 35 }), (_, index) =>
          append(
            replayId,
            index === 33 ? "TARGET_LINE\n" : `line-${String(index)}\n`,
          ),
        );
        const replayed = yield* waitLiveTerminal(context, {
          pattern: "TARGET_LINE",
          terminalId: replayId,
          timeoutMs: 1000,
          until: "pattern",
        });
        expect(replayed.reason).toBe("pattern");
        expect(replayed.cursor).toBe("34");
      }),
  );

  it.effect(
    "observes exit notified during the final deadline replay yield instead of returning timeout",
    () =>
      Effect.gen(function* () {
        const { context, markExited, output, seed } = yield* makeFixture();
        const id = yield* seed("terminal_deadline_replay_race");
        const finalReplayStarted = yield* Deferred.make<true>();
        let snapshots = 0;
        const racingContext: LiveTerminalWaitContext = {
          ...context,
          output: {
            ...output,
            snapshot: (terminal, afterCursor) =>
              Effect.gen(function* () {
                snapshots += 1;
                if (snapshots === 4) {
                  // Fourth snapshot is settleAtDeadline's finalCheck: return 20
                  // chunks so consume yields after chunk 16 while finalSignal is
                  // still pending, letting racer mark exit + notify mid-replay.
                  yield* Deferred.succeed(finalReplayStarted, true);
                  return {
                    chunks: Array.from({ length: 20 }, (_, index) => ({
                      bytes: Buffer.from(`filler-${String(index)}\n`, "utf8"),
                      cursor: BigInt(index + 1),
                    })),
                    head: 20n,
                  };
                }
                if (snapshots > 4) return { chunks: [], head: 20n };
                return yield* output.snapshot(terminal, afterCursor);
              }),
          },
        };
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(racingContext, {
            pattern: "NEVER_MATCHES",
            terminalId: id,
            timeoutMs: 100,
            until: "pattern",
          }),
        );
        const racer = yield* Effect.forkChild(
          Deferred.await(finalReplayStarted).pipe(
            Effect.andThen(
              Effect.sync(() => {
                markExited(id, { code: 0 });
              }),
            ),
            Effect.andThen(output.notifyExit(id)),
          ),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("100 millis");
        yield* Fiber.join(racer);
        const result = yield* Fiber.join(waiting);
        expect(result.reason).toBe("exit");
        expect(result.exitCode).toBe(0);
        expect(output.waiterCount()).toBe(0);
      }),
  );

  it.effect(
    "terminates with timeout under sustained unmatched output past timeoutMs",
    () =>
      Effect.gen(function* () {
        const { append, context, output, seed } = yield* makeFixture();
        const id = yield* seed("terminal_sustained_noise");
        let reads = 0;
        const noisyContext: LiveTerminalWaitContext = {
          ...context,
          output: {
            ...output,
            snapshot: (terminal, afterCursor) =>
              Effect.gen(function* () {
                reads += 1;
                // After the initial wait suspends, every reconcile snapshot
                // also appends fresh unmatched output so the signal always
                // completes during every post-deadline replay.
                if (reads >= 3) yield* append(id, `noise-${String(reads)}\n`);
                return yield* output.snapshot(terminal, afterCursor);
              }),
          },
        };
        const waiting = yield* Effect.forkChild(
          waitLiveTerminal(noisyContext, {
            pattern: "NEVER_MATCHES",
            terminalId: id,
            timeoutMs: 100,
            until: "pattern",
          }),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("100 millis");
        const result = yield* Fiber.join(waiting);
        expect(result.reason).toBe("timeout");
        expect(reads).toBeLessThanOrEqual(6);
        expect(output.waiterCount()).toBe(0);
      }),
  );
});
