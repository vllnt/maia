import assert from "node:assert/strict";
import test from "node:test";

import {
  type DictationEvent,
  makeDictation,
  MAX_DICTATION_TEXT_BYTES,
} from "@maiaos/client-core/dictation";
import { Effect, Exit, Fiber, Option, Stream } from "effect";

import {
  type DesktopDictationInvoke,
  makeDesktopDictationEngine,
  type OpenDictationChannel,
} from "./dictation.ts";

type Call = { readonly command: string; readonly locale?: unknown };

/**
 * A fake bridge: it records each command and keeps the channel callback
 * `dictation_start` received, so the test plays the native session.
 */
const fakeBridge = (startFails?: Error) => {
  const calls: Call[] = [];
  const channel: { emit?: (event: unknown) => void } = {};
  const openChannel: OpenDictationChannel = (onEvent) => {
    channel.emit = onEvent;
    return { id: 7 };
  };
  const bridge: DesktopDictationInvoke = (command, parameters) => {
    calls.push({ command, locale: parameters.locale });
    if (command === "dictation_start") {
      assert.deepEqual(parameters.events, { id: 7 });
      if (startFails !== undefined) return Promise.reject(startFails);
    }
    return Promise.resolve(true);
  };
  return { bridge, calls, channel, openChannel };
};

const settle = Effect.repeat(Effect.yieldNow, { times: 8 });

const collect = (
  fake: ReturnType<typeof fakeBridge>,
  events: readonly unknown[],
) =>
  Effect.gen(function* () {
    const engine = makeDesktopDictationEngine(fake.bridge, fake.openChannel);
    const fiber = yield* Effect.forkChild(
      Effect.exit(Stream.runCollect(engine.listen("fr-FR"))),
    );
    yield* settle;
    events.forEach((event) => fake.channel.emit?.(event));
    return yield* Fiber.join(fiber);
  });

void test("native events stream in order and the final one ends the session", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = fakeBridge();
      const exit = yield* collect(fake, [
        { kind: "level", level: 0.25 },
        { kind: "partial", text: "Ouvre" },
        { kind: "ended", reason: "silence" },
        { kind: "final", text: "Ouvre la liste." },
        { kind: "partial", text: "late" },
      ]);
      assert.deepEqual(
        exit,
        Exit.succeed([
          { kind: "level", level: 0.25 },
          { kind: "partial", text: "Ouvre" },
          { kind: "ended", reason: "silence" },
          { kind: "final", text: "Ouvre la liste." },
        ] satisfies DictationEvent[]),
      );
      // A session that reported its final text has nothing left to cancel.
      assert.deepEqual(fake.calls, [
        { command: "dictation_start", locale: "fr-FR" },
      ]);
    }),
  ));

void test("a native error event reaches the session and ends it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const exit = yield* collect(fakeBridge(), [
        { kind: "error", reason: "permission_denied" },
      ]);
      assert.deepEqual(
        exit,
        Exit.succeed([{ kind: "error", reason: "permission_denied" }]),
      );
    }),
  ));

void test("malformed or oversized events fail closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const cases: readonly unknown[] = [
        { data: [1, 2, 3], kind: "audio" },
        { kind: "partial", text: "x".repeat(MAX_DICTATION_TEXT_BYTES + 1) },
        { kind: "level", level: 2 },
        { kind: "error", reason: "segfault" },
        "final",
      ];
      const exits = yield* Effect.forEach(cases, (event) =>
        Effect.gen(function* () {
          const fake = fakeBridge();
          const exit = yield* collect(fake, [event]);
          return { calls: fake.calls.map((call) => call.command), exit };
        }),
      );
      exits.forEach(({ calls, exit }) => {
        assert.equal(Exit.isFailure(exit), true);
        // The stream failed before a last event, so the adapter cancels it.
        assert.deepEqual(calls, ["dictation_start", "dictation_cancel"]);
      });
    }),
  ));

void test("closing the stream early cancels the native session", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = fakeBridge();
      const engine = makeDesktopDictationEngine(fake.bridge, fake.openChannel);
      const fiber = yield* Effect.forkChild(
        Stream.runDrain(engine.listen("auto")),
      );
      yield* settle;
      fake.channel.emit?.({ kind: "partial", text: "Please" });
      yield* Fiber.interrupt(fiber);
      yield* engine.finish;
      assert.deepEqual(
        fake.calls.map((call) => call.command),
        ["dictation_start", "dictation_cancel", "dictation_finish"],
      );
    }),
  ));

void test("a refused start maps to the dictation vocabulary", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reasons = yield* Effect.forEach(
        [
          Object.assign(new Error("refused"), { reason: "locale_invalid" }),
          Object.assign(new Error("refused"), { reason: "busy" }),
          Object.assign(new Error("refused"), { reason: "request_denied" }),
          new Error("bridge closed"),
        ],
        (failure) =>
          Effect.gen(function* () {
            const fake = fakeBridge(failure);
            const engine = makeDesktopDictationEngine(
              fake.bridge,
              fake.openChannel,
            );
            const error = yield* Effect.flip(
              Stream.runDrain(engine.listen("en-US")),
            );
            return error.reason;
          }),
      );
      assert.deepEqual(reasons, [
        "language_unsupported",
        "engine_unavailable",
        "engine_unavailable",
        "engine_unavailable",
      ]);
    }),
  ));

void test("the session controller places the native final text at the caret", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = fakeBridge();
      const dictation = yield* makeDictation(
        makeDesktopDictationEngine(fake.bridge, fake.openChannel),
      );
      const fiber = yield* Effect.forkChild(
        dictation.dictate({ draft: "Task:", selection: { end: 5, start: 5 } }),
      );
      yield* settle;
      fake.channel.emit?.({ kind: "partial", text: "fix the" });
      fake.channel.emit?.({ kind: "final", text: "fix the build" });
      assert.deepEqual(
        yield* Fiber.join(fiber),
        Option.some({
          caret: 19,
          text: "Task: fix the build",
          transcript: "fix the build",
        }),
      );
    }),
  ));

void test("a quick stop waits for the start request before finishing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const order: string[] = [];
      const gate: { open?: () => void } = {};
      const bridge: DesktopDictationInvoke = (command) => {
        if (command !== "dictation_start") {
          order.push(command);
          return Promise.resolve(true);
        }
        return new Promise((resolve) => {
          gate.open = () => {
            order.push(command);
            resolve(true);
          };
        });
      };
      const engine = makeDesktopDictationEngine(bridge, () => ({ id: 1 }));
      yield* Effect.forkChild(Stream.runDrain(engine.listen("auto")));
      yield* settle;
      const finishing = yield* Effect.forkChild(engine.finish);
      yield* settle;
      assert.deepEqual(order, []);
      gate.open?.();
      yield* Fiber.join(finishing);
      assert.deepEqual(order, ["dictation_start", "dictation_finish"]);
    }),
  ));
