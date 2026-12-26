import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { shipResult } from "../../testing/update/index.js";
import { platformLayer } from "../testing/host.js";

import { applySource } from "./control.js";
import { runUpdate, type UpdateOperations } from "./index.js";
import { stateKey } from "./state/index.js";
import {
  fake,
  KEY_A,
  MINUTE,
  NEXT,
  node,
  OLD,
  outcomes,
  savedState,
  scratch,
  scratchPath,
  seedState,
  setPolicy,
  TARGET,
  tick,
} from "./testing/fake-updater.js";

beforeEach(async () => {
  scratch.directory = await mkdtemp(join(tmpdir(), "maia-run-request-"));
});

afterEach(async () => {
  await rm(scratch.directory, { force: true, recursive: true });
});

const DAY = 24 * 60 * MINUTE;

/** The state file of a person's request, made at test time 0, to install `version` on each named Node. */
const seedAsk = (names: readonly string[], version = TARGET) =>
  seedState({
    nodes: Object.fromEntries(
      names.map((name) => [
        stateKey(node(name)),
        { requested: { at: 0, version } },
      ]),
    ),
  });

describe("requested update", () => {
  it.effect(
    "installs the Node a person asked for under manual, leaves the others available and ends the request",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["a"]);
        const { calls, installed, operations } = fake({ a: OLD, b: OLD });
        const report = yield* tick(operations, ["a", "b"]);
        expect(outcomes(report)).toEqual(["a:updated", "b:available"]);
        expect(calls.filter((call) => call.startsWith("install"))).toEqual([
          `install a ${TARGET}`,
        ]);
        expect(installed.get("a")).toBe(TARGET);
        expect(installed.get("b")).toBe(OLD);
        expect(savedState()).not.toContain("requested");
        const next = yield* tick(operations, ["a", "b"]);
        expect(outcomes(next)).toEqual(["a:current", "b:available"]);
      }),
  );

  it.effect(
    "changes nothing under automatic: the Node waits out the soak as before, and the request ends once it installs",
    () =>
      Effect.gen(function* () {
        yield* seedAsk(["b"]);
        const { installed, operations } = fake({ a: OLD, b: OLD });
        const first = yield* tick(operations, ["a", "b"]);
        expect(outcomes(first)).toEqual(["a:updated", "b:waiting"]);
        expect(installed.get("b")).toBe(OLD);
        expect(savedState()).toContain("requested");
        yield* TestClock.adjust(61 * MINUTE);
        const later = yield* tick(operations, ["a", "b"]);
        expect(outcomes(later)).toEqual(["a:current", "b:updated"]);
        expect(savedState()).not.toContain("requested");
      }),
  );

  it.effect("still makes a requested second Node wait out the soak", () =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      yield* seedAsk(["a", "b"]);
      const { calls, installed, operations } = fake({ a: OLD, b: OLD });
      const first = yield* tick(operations, ["a", "b"]);
      expect(outcomes(first)).toEqual(["a:updated", "b:waiting"]);
      expect(installed.get("b")).toBe(OLD);
      expect(calls.filter((call) => call.startsWith("install"))).toEqual([
        `install a ${TARGET}`,
      ]);
      expect(savedState()).toContain("requested");
      yield* TestClock.adjust(61 * MINUTE);
      const later = yield* tick(operations, ["a", "b"]);
      expect(outcomes(later)).toEqual(["a:current", "b:updated"]);
      expect(savedState()).not.toContain("requested");
    }),
  );

  it.effect(
    "does not lift the hold of the Node before it: a requested second Node waits for a first that was not asked for",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["b"]);
        const { calls, installed, operations } = fake({ a: OLD, b: OLD });
        const report = yield* tick(operations, ["a", "b"]);
        expect(outcomes(report)).toEqual(["a:available", "b:waiting"]);
        expect(installed.get("b")).toBe(OLD);
        expect(calls.some((call) => /^(install|stage)/u.test(call))).toBe(
          false,
        );
        expect(savedState()).toContain("requested");
      }),
  );

  it.effect("yields to a pause, and is carried out once updates resume", () =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      yield* seedAsk(["a"]);
      const paused = fake({ a: OLD }, { paused: true });
      const held = yield* tick(paused.operations, ["a"]);
      expect(held).toEqual({ nodes: [], paused: true });
      expect(paused.calls).toEqual([]);
      expect(savedState()).toContain("requested");
      const resumed = fake({ a: OLD });
      expect(outcomes(yield* tick(resumed.operations, ["a"]))).toEqual([
        "a:updated",
      ]);
      expect(savedState()).not.toContain("requested");
    }),
  );

  it.effect(
    "keeps the request while the Node is busy and installs on a later run",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["a"]);
        const busy = fake({ a: OLD }, { installFails: { a: "busy" } });
        expect(outcomes(yield* tick(busy.operations, ["a"]))).toEqual([
          "a:busy",
        ]);
        expect(savedState()).toContain("requested");
        const free = fake({ a: OLD });
        expect(outcomes(yield* tick(free.operations, ["a"]))).toEqual([
          "a:updated",
        ]);
        expect(savedState()).not.toContain("requested");
      }),
  );

  it.effect(
    "ends the request when the install rolls back, and never tries again",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["a"]);
        const failing = fake(
          { a: OLD },
          { installFails: { a: "rolled_back" } },
        );
        expect(outcomes(yield* tick(failing.operations, ["a"]))).toEqual([
          "a:failed",
        ]);
        expect(savedState()).not.toContain("requested");
        const next = fake({ a: OLD });
        expect(outcomes(yield* tick(next.operations, ["a"]))).toEqual([
          "a:held",
        ]);
        expect(next.calls.some((call) => call.startsWith("install"))).toBe(
          false,
        );
      }),
  );

  it.effect.each([
    { fault: { stageFails: true }, name: "the release cannot be staged" },
    { fault: { probeFails: "a" }, name: "the Node cannot be checked" },
  ])(
    "ends the request when $name: a request is one attempt, even when no install began",
    ({ fault }) =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["a"]);
        const failing = fake({ a: OLD }, fault);
        expect(outcomes(yield* tick(failing.operations, ["a"]))).toEqual([
          "a:failed",
        ]);
        expect(failing.installed.get("a")).toBe(OLD);
        expect(failing.calls.some((call) => call.startsWith("install"))).toBe(
          false,
        );
        expect(savedState()).not.toContain("requested");
        const next = fake({ a: OLD });
        expect(outcomes(yield* tick(next.operations, ["a"]))).toEqual([
          "a:available",
        ]);
      }),
  );

  it.effect("ends the request of a Node that already runs the release", () =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      yield* seedAsk(["a"]);
      const { calls, operations } = fake({ a: TARGET });
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:current"]);
      expect(calls.some((call) => /^(install|stage)/u.test(call))).toBe(false);
      expect(savedState()).not.toContain("requested");
    }),
  );

  it.effect(
    "drops a request for a release the channel no longer names, installs nothing and says so",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedAsk(["a"]);
        const moved = fake({ a: OLD }, {}, NEXT);
        const report = yield* tick(moved.operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:available"]);
        expect(report.nodes[0]?.detail).toContain(
          `the request to install ${TARGET} was dropped: the channel now names ${NEXT}`,
        );
        expect(moved.installed.get("a")).toBe(OLD);
        expect(moved.calls.some((call) => /^(install|stage)/u.test(call))).toBe(
          false,
        );
        expect(savedState()).not.toContain("requested");
        const again = fake({ a: OLD }, {}, NEXT);
        expect(outcomes(yield* tick(again.operations, ["a"]))).toEqual([
          "a:available",
        ]);
        expect(again.calls.some((call) => call.startsWith("install"))).toBe(
          false,
        );
      }),
  );

  it.effect.each([
    { age: DAY - 1, name: "just under a day", outcome: "a:updated" },
    { age: DAY, name: "a day", outcome: "a:available" },
  ])("acts on a request that is $name old: $outcome", ({ age, outcome }) =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      yield* seedAsk(["a"]);
      yield* TestClock.adjust(age);
      const { installed, operations } = fake({ a: OLD });
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual([outcome]);
      expect(installed.get("a")).toBe(outcome === "a:updated" ? TARGET : OLD);
      if (outcome === "a:available")
        expect(report.nodes[0]?.detail).toContain(
          `the request to install ${TARGET} was dropped: it is older than a day`,
        );
      expect(savedState()).not.toContain("requested");
    }),
  );

  it.effect(
    "ends the request when a person's rollback of the Node is carried out",
    () =>
      Effect.gen(function* () {
        yield* seedState({
          nodes: {
            [KEY_A]: {
              requested: { at: 0, version: TARGET },
              rollback: { from: TARGET },
              version: TARGET,
            },
          },
        });
        const { installed, operations } = fake({ a: TARGET });
        expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:held"]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedState()).not.toContain("requested");
        expect(savedState()).toContain(`"failed":"${TARGET}"`);
      }),
  );
});

/** One updater run with no soak, on a state file of its own. */
const runWithoutSoak = (
  operations: UpdateOperations,
  names: readonly string[],
  stateFile: string,
) =>
  runUpdate({
    config: { nodes: names.map(node), soakMinutes: 0 },
    operations,
    stateFile: scratchPath(stateFile),
  }).pipe(Effect.provide(platformLayer));

describe("ship result of updater runs", () => {
  it.effect(
    "counts a failed update and a rolled-back update once each, and not the Node the next run holds back",
    () =>
      Effect.gen(function* () {
        const failing = fake(
          { a: OLD },
          { installFails: { a: "step_failed" } },
        );
        const rollingBack = fake(
          { a: OLD, b: OLD },
          { installFails: { b: "rolled_back" } },
        );
        const reports = [
          yield* runWithoutSoak(failing.operations, ["a"], "failing.json"),
          yield* runWithoutSoak(
            rollingBack.operations,
            ["a", "b"],
            "roll.json",
          ),
          yield* runWithoutSoak(
            rollingBack.operations,
            ["a", "b"],
            "roll.json",
          ),
        ];
        expect(reports.map(outcomes)).toEqual([
          ["a:failed"],
          ["a:updated", "b:failed"],
          ["a:current", "b:held"],
        ]);
        const result = shipResult({
          clean: true,
          commit: "a".repeat(40),
          install: { path: "in-process-restart" },
          nodes: 2,
          recordedAt: "2026-11-18T12:00:00.000Z",
          reports,
          seconds: { build: 4.5, update: 12.3 },
          sessions: [],
        });
        expect(result.updates).toEqual({ failedOrRolledBack: 2, updated: 1 });
      }),
  );
});

describe("the record of a Node a run reads", () => {
  it.effect(
    "records the version it found on a Node it holds back, so a person can ask to apply the release",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        const { operations } = fake({ a: OLD });
        yield* tick(operations, ["a"]);
        const files = {
          pause: scratchPath("update-paused"),
          state: scratchPath("state.json"),
        };
        const move = yield* applySource(files, "a").pipe(
          Effect.provide(platformLayer),
        );
        expect(move).toEqual({ from: OLD, to: TARGET });
        const recorded = savedState();
        yield* tick(operations, ["a"]);
        expect(savedState()).toBe(recorded);
      }),
  );

  it.effect(
    "records the version a Node runs while it waits out the soak, so a person can ask to apply the release",
    () =>
      Effect.gen(function* () {
        const { operations } = fake({ a: OLD, b: OLD });
        const first = yield* tick(operations, ["a", "b"]);
        expect(outcomes(first)).toEqual(["a:updated", "b:waiting"]);
        const saved: unknown = JSON.parse(savedState());
        expect(saved).toMatchObject({
          nodes: { [stateKey(node("b"))]: { reachedAt: 0, version: OLD } },
        });
      }),
  );

  it.effect(
    "records the version of a Node it defers as busy or holds a rolled-back release on",
    () =>
      Effect.gen(function* () {
        const busy = fake({ a: OLD }, { installFails: { a: "busy" } });
        expect(outcomes(yield* tick(busy.operations, ["a"]))).toEqual([
          "a:busy",
        ]);
        expect(JSON.parse(savedState())).toMatchObject({
          nodes: { [KEY_A]: { version: OLD } },
        });
        yield* seedState({ nodes: { [KEY_A]: { failed: TARGET } } });
        const held = fake({ a: OLD });
        expect(outcomes(yield* tick(held.operations, ["a"]))).toEqual([
          "a:held",
        ]);
        expect(JSON.parse(savedState())).toMatchObject({
          nodes: { [KEY_A]: { failed: TARGET, version: OLD } },
        });
      }),
  );
});
