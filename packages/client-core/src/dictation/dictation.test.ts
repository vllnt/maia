import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Option, Queue, Ref, Stream } from "effect";

import {
  applyTranscript,
  boundTranscript,
  type DictationEngine,
  DictationError,
  type DictationEvent,
  dictationField,
  type DictationLocale,
  type DictationOrigin,
  dictationStatus,
  MAX_DICTATION_TEXT_BYTES,
  nextDictationLocale,
  placeResult,
  transition,
  unavailableDictationEngine,
} from "./dictation.js";
import { makeDictation } from "./service.js";

const origin = (
  draft: string,
  start = draft.length,
  end = start,
): DictationOrigin => ({ draft, selection: { end, start } });

/** A scripted recognizer: the test feeds its events and sees its calls. */
const scriptedEngine = Effect.gen(function* () {
  const events = yield* Queue.unbounded<DictationEvent, DictationError>();
  const calls = yield* Ref.make<readonly string[]>([]);
  const record = (call: string) => Ref.update(calls, (all) => [...all, call]);
  const engine: DictationEngine = {
    finish: record("finish"),
    listen: (locale: DictationLocale) =>
      Stream.fromQueue(events).pipe(
        Stream.onStart(record(`listen ${locale}`)),
        Stream.ensuring(record("released")),
      ),
  };
  return { calls, engine, events };
});

const settle = Effect.repeat(Effect.yieldNow, { times: 8 });

void test("the transcript lands at the caret, spaced, replacing a selection", () => {
  assert.deepEqual(applyTranscript(origin(""), " Hello there "), {
    caret: 11,
    text: "Hello there",
  });
  assert.deepEqual(applyTranscript(origin("Fix the"), "login bug"), {
    caret: 17,
    text: "Fix the login bug",
  });
  assert.deepEqual(applyTranscript(origin("Fix  bug", 4), "the"), {
    caret: 7,
    text: "Fix the bug",
  });
  assert.deepEqual(applyTranscript(origin("Fix it.", 3), "the login"), {
    caret: 13,
    text: "Fix the login it.",
  });
  assert.deepEqual(applyTranscript(origin("Fix bug.", 3, 7), "the crash"), {
    caret: 13,
    text: "Fix the crash.",
  });
  // An empty transcript, or a caret past the end, changes nothing unsafe.
  assert.deepEqual(applyTranscript(origin("Keep", 99), "  "), {
    caret: 4,
    text: "Keep",
  });
});

void test("a field limit cuts the inserted words, never the draft", () => {
  const limited = { ...origin("abc"), maxLength: 8 };
  assert.deepEqual(applyTranscript(limited, "hello world"), {
    caret: 8,
    text: "abc hell",
  });
  assert.deepEqual(
    applyTranscript({ ...origin("abcdefgh"), maxLength: 8 }, "x"),
    {
      caret: 8,
      text: "abcdefgh",
    },
  );
  // A cut never splits a surrogate pair.
  assert.equal(
    applyTranscript({ ...origin(""), maxLength: 3 }, "ab😀").text,
    "ab",
  );
});

void test("transcripts are bounded in UTF-8 bytes on a character boundary", () => {
  const long = "é".repeat(MAX_DICTATION_TEXT_BYTES);
  const bounded = boundTranscript(long);
  assert.equal(
    new TextEncoder().encode(bounded).byteLength,
    MAX_DICTATION_TEXT_BYTES,
  );
  assert.equal(bounded.length, MAX_DICTATION_TEXT_BYTES / 2);
  const listening = transition(
    { kind: "idle" },
    { kind: "start", origin: origin("") },
  );
  const partial = transition(listening, { kind: "partial", text: long });
  assert.equal(partial.kind === "listening" ? partial.partial : "", bounded);
  const level = transition(listening, { kind: "level", level: 7 });
  assert.equal(level.kind === "listening" ? level.level : -1, 1);
  const nan = transition(listening, { kind: "level", level: Number.NaN });
  assert.equal(nan.kind === "listening" ? nan.level : -1, 0);
});

void test("unlisted inputs leave the phase unchanged", () => {
  const idle = { kind: "idle" } as const;
  const late = [
    { kind: "final", text: "late" },
    { kind: "partial", text: "late" },
    { kind: "level", level: 0.5 },
    { kind: "finish" },
    { kind: "ended", reason: "silence" },
    { kind: "error", reason: "engine_unavailable" },
  ] as const;
  late.forEach((input) => {
    assert.equal(transition(idle, input), idle);
  });
  const listening = transition(idle, { kind: "start", origin: origin("a") });
  assert.equal(
    transition(listening, { kind: "start", origin: origin("b") }),
    listening,
  );
  const transcribing = transition(listening, { kind: "finish" });
  assert.equal(
    transition(transcribing, { kind: "level", level: 1 }),
    transcribing,
  );
});

void test("the field shows partials in place, read-only, and the draft otherwise", () => {
  const listening = transition(
    { kind: "idle" },
    { kind: "start", origin: origin("Ask", 3) },
  );
  assert.deepEqual(dictationField(listening, "ignored"), {
    editable: false,
    value: "Ask",
  });
  const heard = transition(listening, {
    kind: "partial",
    text: "for a review",
  });
  assert.deepEqual(dictationField(heard, "ignored"), {
    editable: false,
    value: "Ask for a review",
  });
  assert.deepEqual(dictationField({ kind: "idle" }, "typed"), {
    editable: true,
    value: "typed",
  });
});

void test("the language toggle cycles system, English, French", () => {
  assert.equal(nextDictationLocale("auto"), "en-US");
  assert.equal(nextDictationLocale("en-US"), "fr-FR");
  assert.equal(nextDictationLocale("fr-FR"), "auto");
});

void test("partials replace each other and the final transcript commits at the caret", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine, "fr-FR");
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("Note:")));
      yield* settle;
      yield* Queue.offer(events, { kind: "level", level: 0.4 });
      yield* Queue.offer(events, { kind: "partial", text: "Ouvre" });
      yield* Queue.offer(events, { kind: "partial", text: "Ouvre la liste" });
      yield* settle;
      const listening = yield* dictation.current;
      assert.deepEqual(listening.phase, {
        kind: "listening",
        level: 0.4,
        origin: origin("Note:"),
        partial: "Ouvre la liste",
      });
      assert.equal(
        dictationStatus(listening),
        "Listening in French… Escape cancels.",
      );
      yield* dictation.finish;
      assert.equal((yield* dictation.current).phase.kind, "transcribing");
      yield* Queue.offer(events, { kind: "final", text: "Ouvre la liste." });
      const commit = yield* Fiber.join(fiber);
      assert.deepEqual(
        commit,
        Option.some({
          caret: 21,
          text: "Note: Ouvre la liste.",
          transcript: "Ouvre la liste.",
        }),
      );
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
      assert.deepEqual(yield* Ref.get(calls), [
        "listen fr-FR",
        "finish",
        "released",
      ]);
    }),
  ));

void test("silence ends listening, then the final text commits", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("")));
      yield* settle;
      yield* Queue.offer(events, { kind: "partial", text: "Please open" });
      yield* Queue.offer(events, { kind: "ended", reason: "silence" });
      yield* settle;
      assert.equal((yield* dictation.current).phase.kind, "transcribing");
      yield* Queue.offer(events, {
        kind: "final",
        text: "Please open the checklist",
      });
      assert.deepEqual(
        yield* Fiber.join(fiber),
        Option.some({
          caret: 25,
          text: "Please open the checklist",
          transcript: "Please open the checklist",
        }),
      );
      // Silence ended the audio natively; the client sent no finish.
      assert.deepEqual(yield* Ref.get(calls), ["listen auto", "released"]);
    }),
  ));

void test("an empty final changes nothing and a second session waits its turn", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("x")));
      yield* settle;
      assert.deepEqual(
        yield* dictation.dictate(origin("other")),
        Option.none(),
      );
      yield* Queue.offer(events, { kind: "final", text: "  " });
      assert.deepEqual(yield* Fiber.join(fiber), Option.none());
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
    }),
  ));

void test("cancel releases the recognizer and restores the draft", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("Draft")));
      yield* settle;
      yield* Queue.offer(events, { kind: "partial", text: "not this" });
      yield* settle;
      yield* dictation.cancel;
      assert.deepEqual(yield* Fiber.join(fiber), Option.none());
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
      assert.deepEqual(yield* Ref.get(calls), ["listen auto", "released"]);
      // A late final from the cancelled session revives nothing.
      yield* Queue.offer(events, { kind: "final", text: "late" });
      yield* settle;
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
    }),
  ));

void test("interrupting the owner, as an unmount does, releases the recognizer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, engine } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("")));
      yield* settle;
      yield* Fiber.interrupt(fiber);
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
      assert.deepEqual(yield* Ref.get(calls), ["listen auto", "released"]);
    }),
  ));

void test("errors become a status, keep the draft and let typing continue", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const reported = yield* Effect.forkChild(dictation.dictate(origin("a")));
      yield* settle;
      yield* Queue.offer(events, { kind: "partial", text: "half" });
      yield* Queue.offer(events, {
        kind: "error",
        reason: "permission_denied",
      });
      assert.deepEqual(yield* Fiber.join(reported), Option.none());
      const state = yield* dictation.current;
      assert.deepEqual(state.phase, {
        kind: "error",
        reason: "permission_denied",
      });
      assert.match(dictationStatus(state) ?? "", /Privacy & Security/u);
      assert.deepEqual(dictationField(state.phase, "a typed"), {
        editable: true,
        value: "a typed",
      });
      yield* dictation.dismiss;
      assert.deepEqual((yield* dictation.current).phase, { kind: "idle" });
    }),
  ));

void test("an engine failure, a lost stream and an unavailable platform fail closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const failing = yield* makeDictation({
        finish: Effect.void,
        listen: () =>
          Stream.fail(new DictationError({ reason: "no_microphone" })),
      });
      assert.deepEqual(yield* failing.dictate(origin("")), Option.none());
      assert.deepEqual((yield* failing.current).phase, {
        kind: "error",
        reason: "no_microphone",
      });
      const lost = yield* makeDictation({
        finish: Effect.void,
        listen: () => Stream.make({ kind: "partial", text: "gone" } as const),
      });
      assert.deepEqual(yield* lost.dictate(origin("")), Option.none());
      assert.deepEqual((yield* lost.current).phase, {
        kind: "error",
        reason: "engine_unavailable",
      });
      const unavailable = yield* makeDictation(unavailableDictationEngine);
      yield* unavailable.dictate(origin(""));
      assert.deepEqual((yield* unavailable.current).phase, {
        kind: "error",
        reason: "engine_unavailable",
      });
    }),
  ));

void test("a running session keeps its language; the next one uses the new choice", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, engine, events } = yield* scriptedEngine;
      const dictation = yield* makeDictation(engine);
      const fiber = yield* Effect.forkChild(dictation.dictate(origin("")));
      yield* settle;
      assert.equal(yield* dictation.cycleLocale, "auto");
      yield* Queue.offer(events, { kind: "final", text: "done" });
      yield* Fiber.join(fiber);
      assert.equal(yield* dictation.cycleLocale, "en-US");
      const next = yield* Effect.forkChild(dictation.dictate(origin("")));
      yield* settle;
      yield* Queue.offer(events, { kind: "final", text: "again" });
      yield* Fiber.join(next);
      assert.deepEqual(
        (yield* Ref.get(calls)).filter((call) => call.startsWith("listen")),
        ["listen auto", "listen en-US"],
      );
    }),
  ));

void test("a draft replaced during the session keeps its replacement", () => {
  const start = origin("Already sent");
  const result = {
    ...applyTranscript(start, "and more"),
    transcript: "and more",
  };
  assert.deepEqual(placeResult(start, result, "Already sent"), {
    caret: 21,
    text: "Already sent and more",
  });
  // A send cleared the draft meanwhile: the sent text never comes back.
  assert.deepEqual(placeResult(start, result, ""), {
    caret: 8,
    text: "and more",
  });
  assert.deepEqual(
    placeResult({ ...start, maxLength: 12 }, result, "Next one"),
    { caret: 12, text: "Next one and" },
  );
});
