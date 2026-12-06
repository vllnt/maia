import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { RemoteInstallError } from "../install/index.js";
import { platformLayer } from "../testing/host.js";

import type { UpdaterConfig, UpdaterNode } from "./config.js";
import { applySource } from "./control.js";
import { crashLoop, runUpdate, type UpdateOperations } from "./run.js";
import { clearRepair, stateKey } from "./state.js";
import {
  fake,
  type Faults,
  KEY_A,
  MINUTE,
  NEXT,
  node,
  OLD,
  outcomes,
  repair,
  savedState,
  scratch,
  scratchPath,
  seedRepair,
  seedState,
  setPolicy,
  TARGET,
  tick,
  tickOn,
} from "./testing/fake-updater.js";

beforeEach(async () => {
  scratch.directory = await mkdtemp(join(tmpdir(), "maia-run-"));
});

afterEach(async () => {
  await rm(scratch.directory, { force: true, recursive: true });
});

describe("updater run", () => {
  it.effect("does nothing while updates are paused", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake({ a: OLD }, { paused: true });
      const report = yield* tick(operations, ["a"]);
      expect(report).toEqual({ nodes: [], paused: true });
      expect(calls).toEqual([]);
    }),
  );

  it.effect("stages nothing when every Node already runs the release", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake({ a: TARGET, b: TARGET });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:current", "b:current"]);
      expect(calls.some((call) => call.startsWith("stage"))).toBe(false);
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
    "updates the first Node and makes the second wait out the soak",
    () =>
      Effect.gen(function* () {
        const { calls, installed, operations } = fake({ a: OLD, b: OLD });
        const first = yield* tick(operations, ["a", "b"]);
        expect(outcomes(first)).toEqual(["a:updated", "b:waiting"]);
        expect(installed.get("b")).toBe(OLD);
        yield* TestClock.adjust(59 * MINUTE);
        const early = yield* tick(operations, ["a", "b"]);
        expect(outcomes(early)).toEqual(["a:current", "b:waiting"]);
        yield* TestClock.adjust(2 * MINUTE);
        const later = yield* tick(operations, ["a", "b"]);
        expect(outcomes(later)).toEqual(["a:current", "b:updated"]);
        expect(calls.filter((call) => call.startsWith("stage"))).toEqual([
          `stage ${TARGET}`,
          `stage ${TARGET}`,
        ]);
      }),
  );

  it.effect("stages once per run however many Nodes update", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake({ a: OLD, b: OLD });
      yield* runUpdate({
        config: { nodes: [node("a"), node("b")], soakMinutes: 0 },
        operations,
        stateFile: scratchPath("state.json"),
      }).pipe(Effect.provide(platformLayer));
      expect(calls.filter((call) => call.startsWith("stage"))).toHaveLength(1);
      expect(calls.filter((call) => call.startsWith("install"))).toEqual([
        `install a ${TARGET}`,
        `install b ${TARGET}`,
      ]);
    }),
  );

  it.effect("hands every install an idle wait of 10 minutes by default", () =>
    Effect.gen(function* () {
      const { idleWaits, operations } = fake({ a: OLD, b: OLD });
      yield* runUpdate({
        config: { nodes: [node("a"), node("b")], soakMinutes: 0 },
        operations,
        stateFile: scratchPath("state.json"),
      }).pipe(Effect.provide(platformLayer));
      expect(idleWaits).toEqual([10 * MINUTE, 10 * MINUTE]);
    }),
  );

  it.effect.each([{ idleWaitMinutes: 0 }, { idleWaitMinutes: 45 }])(
    "hands every install the configured idle wait of $idleWaitMinutes minutes",
    ({ idleWaitMinutes }) =>
      Effect.gen(function* () {
        const { idleWaits, operations } = fake({ a: OLD, b: OLD });
        yield* runUpdate({
          config: {
            idleWaitMinutes,
            nodes: [node("a"), node("b")],
            soakMinutes: 0,
          },
          operations,
          stateFile: scratchPath("state.json"),
        }).pipe(Effect.provide(platformLayer));
        expect(idleWaits).toEqual([
          idleWaitMinutes * MINUTE,
          idleWaitMinutes * MINUTE,
        ]);
      }),
  );

  it.effect.each([
    ["an older release", "1.0.0-canary.10"],
    ["another channel", "1.0.0-nightly.20261101.1"],
    ["a version it cannot parse", "dev-build"],
  ])("never installs over %s", ([, installedVersion]) =>
    Effect.gen(function* () {
      const { calls, installed, operations } = fake({
        a: installedVersion,
        b: OLD,
      });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(report.nodes[0]?.detail).toContain("remote rollback");
      expect(installed.get("a")).toBe(installedVersion);
      expect(calls.filter((call) => /^(install|stage)/u.test(call))).toEqual(
        [],
      );
    }),
  );

  it.effect("stops at a Node that is busy and leaves the rest alone", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake(
        { a: OLD, b: OLD },
        { installFails: { a: "busy" } },
      );
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:busy"]);
      expect(calls).not.toContain("probe b");
    }),
  );

  it.effect(
    "defers a busy install that carries a remedy, with no attempt and no repair record, and tries again on the next tick",
    () =>
      Effect.gen(function* () {
        const busy = fake(
          { a: OLD },
          { installFails: { a: "busy" }, installRemedy: "Run it again." },
        );
        expect(outcomes(yield* tick(busy.operations, ["a"]))).toEqual([
          "a:busy",
        ]);
        expect(savedState()).not.toMatch(/attempt|repair/u);
        const next = fake({ a: OLD });
        expect(outcomes(yield* tick(next.operations, ["a"]))).toEqual([
          "a:updated",
        ]);
      }),
  );

  it.effect("holds a rolled-back release until a newer one is out", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake(
        { a: OLD },
        { installFails: { a: "rolled_back" } },
      );
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:failed"]);
      calls.length = 0;
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:held"]);
      expect(calls).toEqual(["resolve", "probe a"]);
      const newer = fake({ a: OLD }, {}, "1.0.0-canary.10");
      expect(outcomes(yield* tick(newer.operations, ["a"]))).toEqual([
        "a:updated",
      ]);
    }),
  );

  const REMEDY = "Do not start the unit; repair the database first.";
  const failOnce = fake(
    { a: OLD },
    { installFails: { a: "not_ready" }, installRemedy: REMEDY },
  );

  it.effect(
    "keeps a failed rollback's remedy on every later tick, without probing, whatever the Node answers",
    () =>
      Effect.gen(function* () {
        const failed = yield* tick(failOnce.operations, ["a"]);
        expect(outcomes(failed)).toEqual(["a:failed"]);
        expect(failed.nodes[0]?.detail).toContain(REMEDY);
        expect(failed.nodes[0]?.detail).toContain("--repaired a");

        // A restarted unit that answers ready, and one that fails its probe.
        yield* Effect.forEach([{}, { probeFails: "a" }], (faults) =>
          Effect.gen(function* () {
            const later = fake({ a: TARGET }, faults);
            const held = yield* tick(later.operations, ["a"]);
            expect(outcomes(held)).toEqual(["a:failed"]);
            expect(held.nodes[0]?.detail).toContain(REMEDY);
            expect(held.target).toBeUndefined();
            expect(later.calls).toEqual([]);
          }),
        );
        expect(savedState()).toContain(REMEDY);
      }),
  );

  it.effect(
    "refuses a state file that keeps a Node under its bare name, without a probe or install",
    () =>
      Effect.gen(function* () {
        yield* seedState({
          attempts: { b: TARGET },
          nodes: { a: { failed: TARGET } },
        });
        const { calls, operations } = fake({ a: OLD });
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed", "b:failed"]);
        expect(report.nodes[0]?.detail).toContain("remove the entries");
        expect(report.target).toBeUndefined();
        expect(calls).toEqual([]);
      }),
  );

  it.effect("keeps a local Node and an SSH host named local apart", () =>
    Effect.gen(function* () {
      yield* seedRepair({ local: true, name: "a" });
      const ssh = fake({ a: TARGET });
      const report = yield* tickOn(
        [{ host: "local", name: "a" }],
        ssh.operations,
      );
      expect(outcomes(report)).toEqual([expect.stringContaining("a|local|")]);
      expect(report.nodes[0]?.detail).toContain("matches no configured Node");
      expect(report.nodes[0]?.detail).not.toContain("fix it");
    }),
  );

  it.effect.each([
    [
      "a case change of the user",
      "CaseUser@worker.example",
      "caseuser@worker.example",
    ],
    ["a trailing dot", "worker.example", "worker.example."],
  ] as const)(
    "refuses a repair whose SSH destination differs by %s",
    ([, was, now]) =>
      Effect.gen(function* () {
        expect(stateKey({ host: was, name: "a" })).not.toBe(
          stateKey({ host: now, name: "a" }),
        );
        yield* seedRepair({ host: was, name: "a" });
        const respelled = fake({ a: TARGET });
        const report = yield* tickOn(
          [{ host: now, name: "a" }],
          respelled.operations,
        );
        expect(outcomes(report)).toEqual([
          expect.stringContaining(`ssh:${was}|`),
        ]);
        expect(report.nodes[0]?.detail).toContain("an open repair");
        expect(report.nodes[0]?.detail).toContain("no update runs");
        expect(respelled.calls).toEqual([]);
      }),
  );

  it.effect(
    "refuses an interrupted install whose destination the config respelled, without a reinstall",
    () =>
      Effect.gen(function* () {
        const was: UpdaterNode = { host: "worker.example", name: "a" };
        yield* seedState({ attempts: { [stateKey(was)]: TARGET }, nodes: {} });
        const respelled = fake({ a: OLD });
        const report = yield* tickOn(
          [{ host: "worker.example.", name: "a" }],
          respelled.operations,
        );
        expect(outcomes(report)).toEqual([
          expect.stringContaining("ssh:worker.example|"),
        ]);
        expect(report.nodes[0]?.detail).toContain("an install under way");
        expect(respelled.calls).toEqual([]);
      }),
  );

  it.effect("closes one destination's repair and not a lookalike's", () =>
    Effect.gen(function* () {
      const stateFile = scratchPath("state.json");
      const upper: UpdaterNode = { host: "CaseUser@worker.example", name: "a" };
      const lower: UpdaterNode = { host: "caseuser@worker.example", name: "a" };
      yield* seedState({
        nodes: {
          [stateKey(lower)]: repair("fix lower"),
          [stateKey(upper)]: repair("fix upper"),
        },
      });
      const closed = yield* clearRepair(stateFile, upper).pipe(
        Effect.provide(platformLayer),
      );
      expect(closed).toBe("fix upper");
      expect(savedState()).toContain("fix lower");
      expect(savedState()).not.toContain("fix upper");
    }),
  );

  it.effect(
    "refuses a repair whose host the config now names another way",
    () =>
      Effect.gen(function* () {
        yield* seedRepair({ host: "worker.example", name: "a" });
        const alias = fake({ a: TARGET });
        const report = yield* tickOn(
          [{ host: "10.0.0.7", name: "a" }],
          alias.operations,
        );
        expect(outcomes(report)).toEqual([
          expect.stringContaining("worker.example"),
        ]);
        expect(report.nodes[0]?.detail).toContain("an open repair");
        expect(alias.calls).toEqual([]);
      }),
  );

  it.effect("closes the repair of one Node only, on an explicit request", () =>
    Effect.gen(function* () {
      const stateFile = scratchPath("state.json");
      yield* seedState({
        nodes: {
          [KEY_A]: repair("fix a"),
          [stateKey(node("b"))]: repair("fix b"),
        },
      });
      const closed = yield* clearRepair(stateFile, node("a")).pipe(
        Effect.provide(platformLayer),
      );
      expect(closed).toBe("fix a");
      expect(savedState()).not.toContain("fix a");
      expect(savedState()).toContain("fix b");
      const again = yield* clearRepair(stateFile, node("a")).pipe(
        Effect.provide(platformLayer),
        Effect.flip,
      );
      expect(again.message).toContain("no open repair");
      const held = yield* tick(fake({ a: TARGET, b: TARGET }).operations, [
        "a",
        "b",
      ]);
      expect(outcomes(held)).toEqual(["b:failed"]);
    }),
  );

  it.effect(
    "fails a Node that cannot be probed or has no install, and goes no further",
    () =>
      Effect.gen(function* () {
        const probing = fake({ a: OLD, b: OLD }, { probeFails: "a" });
        expect(outcomes(yield* tick(probing.operations, ["a", "b"]))).toEqual([
          "a:failed",
        ]);
        const bare = fake({ a: undefined, b: OLD });
        expect(outcomes(yield* tick(bare.operations, ["a", "b"]))).toEqual([
          "a:failed",
        ]);
        expect(bare.calls.some((call) => call.startsWith("install"))).toBe(
          false,
        );
      }),
  );

  it.effect("installs nothing and fails the Node when verification fails", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake(
        { a: OLD, b: OLD },
        { stageFails: true },
      );
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(report.nodes[0]?.detail).toContain("artifacts_invalid");
      expect(calls.some((call) => call.startsWith("install"))).toBe(false);
    }),
  );

  it.effect("saves what it learned after each Node", () =>
    Effect.gen(function* () {
      const { operations } = fake({ a: OLD, b: OLD });
      yield* tick(operations, ["a", "b"]);
      const saved: unknown = JSON.parse(
        yield* Effect.promise(() =>
          readFile(scratchPath("state.json"), "utf8"),
        ),
      );
      expect(saved).toMatchObject({
        nodes: { [KEY_A]: { reachedAt: 0, version: TARGET } },
      });
    }),
  );

  it.effect(
    "records the attempt before the install starts and clears it after",
    () =>
      Effect.gen(function* () {
        const { calls, operations } = fake({ a: OLD });
        yield* tick(operations, ["a"]);
        expect(calls.find((call) => call.startsWith("state "))).toContain(
          `"attempts":{"${KEY_A}":"${TARGET}"}`,
        );
        expect(savedState()).not.toContain(`"attempts":{"${KEY_A}"`);
      }),
  );

  it.effect(
    "holds the release after a crash left an attempt on a Node that is not on it",
    () =>
      Effect.gen(function* () {
        yield* seedState({ attempts: { [KEY_A]: TARGET }, nodes: {} });
        const { calls, operations } = fake({ a: OLD });
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:held"]);
        expect(calls.some((call) => call.startsWith("install"))).toBe(false);
      }),
  );

  it.effect(
    "starts the soak over for a Node a crashed attempt left on the release",
    () =>
      Effect.gen(function* () {
        yield* seedState({
          attempts: { [KEY_A]: TARGET },
          nodes: {
            [KEY_A]: {
              instanceId: "instance-100",
              reachedAt: 0,
              version: TARGET,
            },
          },
        });
        yield* TestClock.adjust(61 * MINUTE);
        const { operations } = fake({ a: TARGET, b: OLD });
        const report = yield* tick(operations, ["a", "b"]);
        expect(outcomes(report)).toEqual(["a:current", "b:waiting"]);
        expect(savedState()).not.toContain(`"attempts":{"${KEY_A}"`);
      }),
  );

  it.effect("keeps a rolled-back release held and clears the attempt", () =>
    Effect.gen(function* () {
      const { calls, operations } = fake(
        { a: OLD },
        { installFails: { a: "rolled_back" } },
      );
      yield* tick(operations, ["a"]);
      expect(calls.find((call) => call.startsWith("state "))).toContain(
        `"attempts":{"${KEY_A}":"${TARGET}"}`,
      );
      expect(savedState()).toContain(`"failed":"${TARGET}"`);
      expect(savedState()).not.toContain(`"attempts":{"${KEY_A}"`);
    }),
  );

  it.effect(
    "keeps the attempt after a failure that may have changed the Node, so no later run reinstalls",
    () =>
      Effect.gen(function* () {
        const failing = fake({ a: OLD }, { installFails: { a: "not_ready" } });
        const report = yield* tick(failing.operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(savedState()).toContain(`"attempts":{"${KEY_A}":"${TARGET}"}`);
        const next = fake({ a: OLD });
        const again = yield* tick(next.operations, ["a"]);
        expect(outcomes(again)).toEqual(["a:held"]);
        expect(next.calls.some((call) => call.startsWith("install"))).toBe(
          false,
        );
      }),
  );

  it.effect("drops the attempt after a failure before the Node changed", () =>
    Effect.gen(function* () {
      const failing = fake(
        { a: OLD },
        { installFails: { a: "artifacts_invalid" } },
      );
      yield* tick(failing.operations, ["a"]);
      expect(savedState()).not.toContain(`"attempts":{"${KEY_A}"`);
      const next = fake({ a: OLD });
      const again = yield* tick(next.operations, ["a"]);
      expect(outcomes(again)).toEqual(["a:updated"]);
    }),
  );

  it.effect(
    "refuses a channel answer from another channel before any Node",
    () =>
      Effect.gen(function* () {
        const { calls, operations } = fake(
          { a: OLD },
          {},
          "1.0.0-nightly.20261101.2",
        );
        const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
        expect(error.message).toContain("not a canary release");
        expect(calls).toEqual(["resolve"]);
      }),
  );

  it.effect(
    "stops the rollout when the Node before is not ready, and restarts its soak",
    () =>
      Effect.gen(function* () {
        const { operations } = fake({ a: OLD, b: OLD }, { notReady: "a" });
        yield* tick(operations, ["a", "b"]);
        yield* TestClock.adjust(61 * MINUTE);
        const report = yield* tick(operations, ["a", "b"]);
        expect(outcomes(report)).toEqual(["a:current", "b:failed"]);
        expect(report.nodes[1]?.detail).toContain("a is not ready");
        const again = yield* tick(operations, ["a", "b"]);
        expect(outcomes(again)).toEqual(["a:current", "b:waiting"]);
      }),
  );

  it.effect("starts the soak over when the Node before restarted", () =>
    Effect.gen(function* () {
      const { instances, operations } = fake({ a: OLD, b: OLD });
      yield* tick(operations, ["a", "b"]);
      yield* TestClock.adjust(61 * MINUTE);
      instances.set("a", "instance-999");
      const restarted = yield* tick(operations, ["a", "b"]);
      expect(outcomes(restarted)).toEqual(["a:current", "b:waiting"]);
      expect(restarted.nodes[1]?.detail).toContain("restarted");
      yield* TestClock.adjust(59 * MINUTE);
      const early = yield* tick(operations, ["a", "b"]);
      expect(outcomes(early)).toEqual(["a:current", "b:waiting"]);
      yield* TestClock.adjust(2 * MINUTE);
      const later = yield* tick(operations, ["a", "b"]);
      expect(outcomes(later)).toEqual(["a:current", "b:updated"]);
    }),
  );
});

const crashTick = (
  operations: UpdateOperations,
  rule: Pick<UpdaterConfig, "crashLimit" | "crashWindowMinutes"> = {},
) =>
  runUpdate({
    config: { nodes: [node("a")], soakMinutes: 60, ...rule },
    operations,
    stateFile: scratchPath("state.json"),
  }).pipe(Effect.provide(platformLayer));

/** Puts Node a on the target through the updater, which starts its watch, then lets a minute pass. */
const updatedFake = (faults: Faults = {}) =>
  Effect.gen(function* () {
    const subject = fake({ a: OLD }, faults);
    expect(outcomes(yield* tick(subject.operations, ["a"]))).toEqual([
      "a:updated",
    ]);
    subject.calls.length = 0;
    yield* TestClock.adjust(MINUTE);
    return subject;
  });

describe("crash loop", () => {
  it.each([
    ["no crashes", [], false],
    ["two crashes", [0, 60], false],
    ["three crashes inside the window", [0, 120, 240], true],
    ["three crashes exactly the window apart", [0, 300, 600], true],
    ["three crashes one second past the window", [0, 300, 601], false],
    ["three crashes spread over the hour", [0, 1800, 3600], false],
    [
      "three crashes spread over the hour, newest first",
      [3600, 1800, 0],
      false,
    ],
    ["an unsorted ledger", [240, 0, 120], true],
    ["a loop after old crashes", [0, 5000, 5100, 5200], true],
  ])("reads %s", (_name, crashes, expected) => {
    expect(crashLoop(crashes, 3, 600)).toBe(expected);
  });

  it.effect(
    "returns a Node to the last good release after three crashes in ten minutes, and holds the crashed one",
    () =>
      Effect.gen(function* () {
        const { calls, crashes, installed, operations } = yield* updatedFake();
        expect(savedState()).toContain(`"watch":"${TARGET}"`);
        crashes.push(10, 200, 590);
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain(
          `Rolled back ${TARGET} to ${OLD} after 3 crashes in 10 min`,
        );
        expect(calls).toEqual([
          "resolve",
          "probe a",
          "crashes a",
          "rollback a",
        ]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedState()).toContain(`"failed":"${TARGET}"`);
        expect(savedState()).not.toContain("watch");
        expect(savedState()).not.toContain("repair");
      }),
  );

  it.effect.each([
    ["two crashes", [0, 60]],
    ["three crashes spread past the window", [0, 400, 800]],
    ["three crashes one second past the window", [0, 300, 601]],
    ["three crashes past the window, newest first", [800, 400, 0]],
  ] as const)("leaves a Node on its release after %s", ([, times]) =>
    Effect.gen(function* () {
      const { calls, crashes, installed, operations } = yield* updatedFake();
      crashes.push(...times);
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:current"]);
      expect(calls).toEqual(["resolve", "probe a", "crashes a"]);
      expect(installed.get("a")).toBe(TARGET);
      expect(savedState()).toContain(`"watch":"${TARGET}"`);
    }),
  );

  it.effect(
    "returns a Node to the last good release when the third crash falls exactly ten minutes after the first",
    () =>
      Effect.gen(function* () {
        const { crashes, installed, operations } = yield* updatedFake();
        crashes.push(0, 300, 600);
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain("after 3 crashes in 10 min");
        expect(installed.get("a")).toBe(OLD);
      }),
  );

  it.effect("takes the crash count and window from the configuration", () =>
    Effect.gen(function* () {
      const { crashes, operations } = yield* updatedFake();
      crashes.push(0, 50);
      expect(outcomes(yield* crashTick(operations))).toEqual(["a:current"]);
      const report = yield* crashTick(operations, {
        crashLimit: 2,
        crashWindowMinutes: 1,
      });
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(report.nodes[0]?.detail).toContain("after 2 crashes in 1 min");
    }),
  );

  it.effect(
    "never rolls the same Node back twice, even when the ledger still holds the crashes",
    () =>
      Effect.gen(function* () {
        const { calls, crashes, operations } = yield* updatedFake();
        crashes.push(0, 1, 2);
        yield* tick(operations, ["a"]);
        calls.length = 0;
        const again = yield* tick(operations, ["a"]);
        expect(outcomes(again)).toEqual(["a:held"]);
        expect(calls).toEqual(["resolve", "probe a"]);
      }),
  );

  it.effect(
    "stops watching a Node once it has run its soak without a loop",
    () =>
      Effect.gen(function* () {
        const { calls, crashes, operations } = yield* updatedFake();
        yield* TestClock.adjust(60 * MINUTE);
        expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:current"]);
        expect(savedState()).not.toContain("watch");
        crashes.push(0, 1, 2);
        calls.length = 0;
        expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:current"]);
        expect(calls).toEqual(["resolve", "probe a"]);
      }),
  );

  it.effect(
    "does not watch a Node the updater did not put on the release",
    () =>
      Effect.gen(function* () {
        yield* seedState({
          nodes: {
            [KEY_A]: {
              instanceId: "instance-100",
              reachedAt: 0,
              version: TARGET,
            },
          },
        });
        const { calls, crashes, operations } = fake({ a: TARGET });
        crashes.push(0, 1, 2);
        yield* tick(operations, ["a"]);
        expect(calls).not.toContain("crashes a");
        expect(calls).not.toContain("rollback a");
      }),
  );

  it.effect(
    "watches a Node a crashed attempt left on the release, because the update may have been the cause",
    () =>
      Effect.gen(function* () {
        yield* seedState({ attempts: { [KEY_A]: TARGET }, nodes: {} });
        const { crashes, installed, operations } = fake({ a: TARGET });
        crashes.push(0, 1, 2);
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(installed.get("a")).toBe(OLD);
      }),
  );

  it.effect(
    "keeps what was written after the backup in the report and holds updates behind a repair",
    () =>
      Effect.gen(function* () {
        const restore =
          "Restored the database from its backup. 2 journal events were written after that backup (task.created:2); they stay in the kept database.";
        const { crashes, operations } = yield* updatedFake({ restore });
        crashes.push(0, 1, 2);
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain("task.created:2");
        expect(savedState()).toContain("task.created:2");
        const held = fake({ a: OLD }, {}, "1.0.0-canary.10");
        const next = yield* tick(held.operations, ["a"]);
        expect(outcomes(next)).toEqual(["a:failed"]);
        expect(next.nodes[0]?.detail).toContain("task.created:2");
        expect(held.calls).toEqual([]);
        const closed = yield* clearRepair(
          scratchPath("state.json"),
          node("a"),
        ).pipe(Effect.provide(platformLayer));
        expect(closed).toContain("task.created:2");
        expect(outcomes(yield* tick(held.operations, ["a"]))).toEqual([
          "a:updated",
        ]);
      }),
  );

  it.effect(
    "opens a repair when the rollback itself fails, and runs no update until it is closed",
    () =>
      Effect.gen(function* () {
        const { crashes, operations } = yield* updatedFake({
          rollbackFails: true,
        });
        crashes.push(0, 1, 2);
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain(
          "Rolling back after a crash loop failed",
        );
        expect(savedState()).not.toContain("watch");
        const held = fake({ a: TARGET });
        const next = yield* tick(held.operations, ["a"]);
        expect(outcomes(next)).toEqual(["a:failed"]);
        expect(next.nodes[0]?.detail).toContain("--repaired a");
        expect(held.calls).toEqual([]);
      }),
  );

  it.effect("keeps watching when the crash ledger cannot be read", () =>
    Effect.gen(function* () {
      const { calls, operations } = yield* updatedFake({ crashesFail: true });
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(calls).not.toContain("rollback a");
      expect(savedState()).toContain(`"watch":"${TARGET}"`);
      expect(savedState()).not.toContain("repair");
    }),
  );
});

/** A confirmed rollback request for Node a, as a person's confirmation leaves it in the state file. */
const seedRequest = (from = TARGET) =>
  seedState({ nodes: { [KEY_A]: { rollback: { from }, version: TARGET } } });

describe("requested rollback", () => {
  it.effect(
    "takes the Node back even while updates are paused, and holds the version it left",
    () =>
      Effect.gen(function* () {
        yield* seedRequest();
        const { calls, installed, operations } = fake(
          { a: TARGET },
          { paused: true },
        );
        const report = yield* tick(operations, ["a"]);
        expect(report.paused).toBe(false);
        expect(outcomes(report)).toEqual(["a:held"]);
        expect(report.nodes[0]?.detail).toContain(
          `Rolled back ${TARGET} to ${OLD} on request.`,
        );
        expect(calls).toEqual(["probe a", "rollback a"]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedState()).toContain(`"failed":"${TARGET}"`);
        expect(savedState()).toContain(`"version":"${OLD}"`);
        expect(savedState()).not.toContain("rollback");
        expect(savedState()).not.toContain("repair");
      }),
  );

  it.effect("marks the version rolled back before the Node moves", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      const subject = fake({ a: TARGET });
      const operations: UpdateOperations = {
        ...subject.operations,
        rollBackCrashed: (target) => {
          subject.calls.push(`state ${savedState()}`);
          return subject.operations.rollBackCrashed(target);
        },
      };
      yield* tick(operations, ["a"]);
      const seen = subject.calls.find((call) => call.startsWith("state "));
      expect(seen).toContain(`"failed":"${TARGET}"`);
      expect(seen).toContain('"rollback"');
    }),
  );

  it.effect("never installs the rolled-back version again", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      const { calls, installed, operations } = fake({ a: TARGET });
      yield* tick(operations, ["a"]);
      calls.length = 0;
      const again = yield* tick(operations, ["a"]);
      expect(outcomes(again)).toEqual(["a:held"]);
      expect(calls).toEqual(["resolve", "probe a"]);
      expect(installed.get("a")).toBe(OLD);
    }),
  );

  it.effect(
    "closes a request for a version the Node no longer runs, without moving it",
    () =>
      Effect.gen(function* () {
        yield* seedRequest();
        const { calls, installed, operations } = fake({ a: OLD });
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:current"]);
        expect(report.nodes[0]?.detail).toContain(`no longer runs ${TARGET}`);
        expect(calls).toEqual(["probe a"]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedState()).not.toContain("rollback");
        expect(savedState()).not.toContain("failed");
      }),
  );

  it.effect(
    "keeps what was written after the backup in the report and holds updates behind a repair",
    () =>
      Effect.gen(function* () {
        const restore =
          "Restored the database from its backup. 2 journal events were written after that backup (task.created:2); they stay in the kept database.";
        yield* seedRequest();
        const { operations } = fake({ a: TARGET }, { restore });
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain("task.created:2");
        expect(savedState()).toContain("repair");
        expect(savedState()).not.toContain('"rollback"');
        const held = fake({ a: OLD }, {}, "1.0.0-canary.10");
        const next = yield* tick(held.operations, ["a"]);
        expect(outcomes(next)).toEqual(["a:failed"]);
        expect(held.calls).toEqual([]);
      }),
  );

  it.effect(
    "opens a repair when the rollback itself fails, and does not run it again once the repair is closed",
    () =>
      Effect.gen(function* () {
        yield* seedRequest();
        const failing = fake({ a: TARGET }, { rollbackFails: true });
        const report = yield* tick(failing.operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(report.nodes[0]?.detail).toContain(
          "Rolling back on request failed",
        );
        expect(savedState()).toContain("repair");
        expect(savedState()).not.toContain('"rollback"');
        const held = fake({ a: TARGET });
        expect(outcomes(yield* tick(held.operations, ["a"]))).toEqual([
          "a:failed",
        ]);
        expect(held.calls).toEqual([]);
        yield* clearRepair(scratchPath("state.json"), node("a")).pipe(
          Effect.provide(platformLayer),
        );
        const after = yield* tick(held.operations, ["a"]);
        expect(outcomes(after)).toEqual(["a:held"]);
        expect(held.calls).not.toContain("rollback a");
      }),
  );

  it.effect("keeps the request when the Node cannot be probed", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      const { calls, operations } = fake({ a: TARGET }, { probeFails: "a" });
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(calls).toEqual(["probe a"]);
      expect(savedState()).toContain('"rollback"');
    }),
  );

  it.effect("moves only the Node the request names", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      const { calls, installed, operations } = fake({ a: TARGET, b: TARGET });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:held"]);
      expect(calls).toEqual(["probe a", "rollback a"]);
      expect(installed.get("b")).toBe(TARGET);
    }),
  );

  it.effect("holds the whole tick behind an unconfigured Node's request", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      const { calls, operations } = fake({ b: OLD });
      const report = yield* tick(operations, ["b"]);
      expect(outcomes(report)).toEqual([`${KEY_A}:failed`]);
      expect(report.nodes[0]?.detail).toContain("a rollback request");
      expect(calls).toEqual([]);
    }),
  );
});

type BusyRule = Pick<UpdaterConfig, "busyRestartMinutes" | "idleWaitMinutes">;

const busyTick = (operations: UpdateOperations, rule: BusyRule = {}) =>
  runUpdate({
    config: { nodes: [node("a")], soakMinutes: 60, ...rule },
    operations,
    stateFile: scratchPath("state.json"),
  }).pipe(Effect.provide(platformLayer));

/** The state file's text for a busy record. */
const busyRecord = (since: number, version = TARGET): string =>
  `"busy":{"since":${String(since)},"version":"${version}"}`;

const FIVE = 5 * MINUTE;

/** Runs one tick after each gap, in minutes, and gives the outcomes. */
const ticksAfter = (
  operations: UpdateOperations,
  gaps: readonly number[],
  rule: BusyRule = {},
) =>
  Effect.forEach(gaps, (gap) =>
    TestClock.adjust(gap * MINUTE).pipe(
      Effect.andThen(busyTick(operations, rule)),
      Effect.map((report) => outcomes(report).join(",")),
    ),
  );

/** The fake's operations with an install that spends its idle wait before it answers, as the real drain does with a busy Node. */
const spendingWait = (operations: UpdateOperations): UpdateOperations => ({
  ...operations,
  install: (target, release) =>
    (release.restartBusy
      ? Effect.void
      : TestClock.adjust(release.idleWait)
    ).pipe(Effect.andThen(operations.install(target, release))),
});

/** The minutes from the end of one run to the start of the next on the shipped timer (`scripts/update/maia-update.timer`). */
const TIMER_MINUTES = 15;

/** Runs on the shipped timer until the Node updates, for 6 runs at most; gives each run's start and end minute and outcome. */
const onTimer = (
  operations: UpdateOperations,
  log: readonly string[] = [],
): Effect.Effect<readonly string[], unknown> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const outcome = outcomes(yield* busyTick(operations)).join(",");
    const endedAt = yield* Clock.currentTimeMillis;
    const next = [
      ...log,
      `${String(startedAt / MINUTE)}-${String(endedAt / MINUTE)} ${outcome}`,
    ];
    if (outcome === "a:updated" || next.length >= 6) return next;
    yield* TestClock.adjust(TIMER_MINUTES * MINUTE);
    return yield* onTimer(operations, next);
  });

describe("a Node that stays busy", () => {
  it.effect(
    "defers with no restart until the cap, then restarts it while busy and clears the record",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        const { operations, restarts } = fake({ a: OLD }, { busy: 2 });
        expect(outcomes(yield* busyTick(operations))).toEqual(["a:busy"]);
        expect(savedState()).toContain(busyRecord(FIVE));
        expect(yield* ticksAfter(operations, [15])).toEqual(["a:busy"]);
        expect(restarts).toEqual([false, false]);
        expect(savedState()).toContain(busyRecord(FIVE));
        yield* TestClock.adjust(15 * MINUTE);
        const forced = yield* busyTick(operations);
        expect(outcomes(forced)).toEqual(["a:updated"]);
        expect(forced.nodes[0]?.detail).toBe(
          "restarted while busy after 30 minutes (busy Sessions: 2); those Sessions resume with a note",
        );
        expect(restarts).toEqual([false, false, true]);
        expect(savedState()).not.toContain("busy");
        expect(savedState()).toContain(`"watch":"${TARGET}"`);
      }),
  );

  it.effect(
    "restarts a Node busy since minute 0 at minute 30 when runs come 15 minutes after the last ended and each install spends its idle wait",
    () =>
      Effect.gen(function* () {
        const subject = fake({ a: OLD }, { busy: 1 });
        const log = yield* onTimer(spendingWait(subject.operations));
        expect(log).toEqual(["0-10 a:busy", "25-30 a:updated"]);
        expect(subject.idleWaits).toEqual([10 * MINUTE, FIVE, 10 * MINUTE]);
        expect(subject.restarts).toEqual([false, false, true]);
        expect(savedState()).not.toContain("busy");
      }),
  );

  it.effect(
    "waits the minutes left to the cap rounded up, so the restart never comes before it",
    () =>
      Effect.gen(function* () {
        const subject = fake({ a: OLD }, { busy: 1 });
        const operations = spendingWait(subject.operations);
        expect(outcomes(yield* busyTick(operations))).toEqual(["a:busy"]);
        yield* TestClock.adjust(15 * MINUTE + 30_000);
        const forced = yield* busyTick(operations);
        expect(outcomes(forced)).toEqual(["a:updated"]);
        expect(subject.idleWaits).toEqual([10 * MINUTE, FIVE, 10 * MINUTE]);
        expect(yield* Clock.currentTimeMillis).toBe(30 * MINUTE + 30_000);
        expect(forced.nodes[0]?.detail).toContain("after 30 minutes");
      }),
  );

  it.effect(
    "does not restart in a run whose idle wait ends 1 ms before the cap",
    () =>
      Effect.gen(function* () {
        const subject = fake({ a: OLD }, { busy: 1 });
        const operations = spendingWait(subject.operations);
        yield* busyTick(operations);
        yield* TestClock.adjust(10 * MINUTE - 1);
        expect(outcomes(yield* busyTick(operations))).toEqual(["a:busy"]);
        expect(yield* Clock.currentTimeMillis).toBe(30 * MINUTE - 1);
        expect(subject.idleWaits).toEqual([10 * MINUTE, 10 * MINUTE]);
        expect(subject.restarts).toEqual([false, false]);
        expect(savedState()).toContain(busyRecord(0));
      }),
  );

  it.effect("does not restart a run that starts 1 ms before the cap", () =>
    Effect.gen(function* () {
      const { operations, restarts } = fake({ a: OLD }, { busy: 1 });
      const rule = { idleWaitMinutes: 0 };
      yield* busyTick(operations, rule);
      yield* TestClock.adjust(30 * MINUTE - 1);
      expect(outcomes(yield* busyTick(operations, rule))).toEqual(["a:busy"]);
      expect(restarts).toEqual([false, false]);
      yield* TestClock.adjust(1);
      expect(outcomes(yield* busyTick(operations, rule))).toEqual([
        "a:updated",
      ]);
      expect(restarts).toEqual([false, false, true]);
    }),
  );

  it.effect(
    "does not restart when a pause opens while the run waits for the cap",
    () =>
      Effect.gen(function* () {
        const subject = fake({ a: OLD }, { busy: 1 });
        const operations: UpdateOperations = {
          ...spendingWait(subject.operations),
          // The pause opens at minute 28: after the run's start, inside its wait to the cap.
          assertNotPaused: Effect.flatMap(Clock.currentTimeMillis, (now) =>
            now >= 28 * MINUTE
              ? Effect.fail(
                  new RemoteInstallError({ code: "paused", message: "paused" }),
                )
              : Effect.void,
          ),
        };
        yield* busyTick(operations);
        yield* TestClock.adjust(15 * MINUTE);
        const report = yield* busyTick(operations);
        expect(report.nodes[0]).toEqual({
          detail: "paused",
          name: "a",
          outcome: "busy",
        });
        expect(subject.restarts).toEqual([false, false]);
        expect(savedState()).toContain(busyRecord(0));
      }),
  );

  it.effect("takes the cap from the configuration", () =>
    Effect.gen(function* () {
      const { operations, restarts } = fake({ a: OLD }, { busy: 1 });
      const rule = { busyRestartMinutes: 45 };
      expect(yield* ticksAfter(operations, [0, 30, 15], rule)).toEqual([
        "a:busy",
        "a:busy",
        "a:updated",
      ]);
      expect(restarts).toEqual([false, false, true]);
    }),
  );

  it.effect("defers for ever when the cap is 0", () =>
    Effect.gen(function* () {
      const { operations, restarts } = fake({ a: OLD }, { busy: 1 });
      const gaps = [0, 15, 1440, 1440];
      expect(
        yield* ticksAfter(operations, gaps, { busyRestartMinutes: 0 }),
      ).toEqual(gaps.map(() => "a:busy"));
      expect(restarts).toEqual(gaps.map(() => false));
    }),
  );

  it.effect(
    "starts the count again when the target changes while the Node is busy",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        yield* busyTick(fake({ a: OLD }, { busy: 1 }).operations);
        yield* TestClock.adjust(25 * MINUTE);
        const newer = fake({ a: OLD }, { busy: 1 }, NEXT);
        expect(outcomes(yield* busyTick(newer.operations))).toEqual(["a:busy"]);
        expect(savedState()).toContain(busyRecord(30 * MINUTE, NEXT));
        expect(savedState()).not.toContain(busyRecord(FIVE));
        expect(yield* ticksAfter(newer.operations, [25, 5])).toEqual([
          "a:busy",
          "a:updated",
        ]);
        expect(newer.restarts).toEqual([false, false, true]);
      }),
  );

  it.effect(
    "starts no record when a pause stops the install, and never restarts it",
    () =>
      Effect.gen(function* () {
        const { operations, restarts } = fake(
          { a: OLD },
          { busy: 1, installFails: { a: "paused" } },
        );
        const gaps = [0, 15, 15, 15, 1440];
        expect(yield* ticksAfter(operations, gaps)).toEqual(
          gaps.map(() => "a:busy"),
        );
        expect(restarts).toEqual(gaps.map(() => false));
        expect(savedState()).not.toContain("busy");
      }),
  );

  it.effect(
    "installs nothing under a pause that opens at the run's start, and counts on from the clock after it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        yield* busyTick(fake({ a: OLD }, { busy: 1 }).operations);
        yield* TestClock.adjust(45 * MINUTE);
        const paused = fake({ a: OLD }, { busy: 1, paused: true });
        expect(yield* busyTick(paused.operations)).toEqual({
          nodes: [],
          paused: true,
        });
        expect(paused.calls).toEqual([]);
        expect(savedState()).toContain(busyRecord(FIVE));
        const resumed = fake({ a: OLD }, { busy: 1 });
        expect(outcomes(yield* busyTick(resumed.operations))).toEqual([
          "a:updated",
        ]);
        expect(resumed.restarts).toEqual([true]);
      }),
  );

  it.effect(
    "updates the normal way and clears the record when the Node goes idle before the cap",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        const subject = fake({ a: OLD }, { busy: 3 });
        yield* busyTick(subject.operations);
        expect(savedState()).toContain(busyRecord(FIVE));
        yield* TestClock.adjust(15 * MINUTE);
        subject.busy.sessions = 0;
        const report = yield* busyTick(subject.operations);
        expect(outcomes(report)).toEqual(["a:updated"]);
        expect(report.nodes[0]?.detail).toBeUndefined();
        expect(subject.restarts).toEqual([false, false]);
        expect(savedState()).not.toContain("busy");
      }),
  );

  it.effect(
    "clears the record when the Node reaches the release another way",
    () =>
      Effect.gen(function* () {
        const subject = fake({ a: OLD }, { busy: 1 });
        yield* busyTick(subject.operations);
        expect(savedState()).toContain("busy");
        subject.installed.set("a", TARGET);
        expect(outcomes(yield* busyTick(subject.operations))).toEqual([
          "a:current",
        ]);
        expect(savedState()).not.toContain("busy");
      }),
  );

  it.effect(
    "clears the record when the Node rolls back after a crash loop",
    () =>
      Effect.gen(function* () {
        yield* updatedFake();
        const newer = fake({ a: TARGET }, { busy: 1 }, NEXT);
        expect(outcomes(yield* busyTick(newer.operations))).toEqual(["a:busy"]);
        expect(savedState()).toContain(busyRecord(MINUTE, NEXT));
        newer.crashes.push(10, 200, 590);
        expect(outcomes(yield* busyTick(newer.operations))).toEqual([
          "a:failed",
        ]);
        expect(savedState()).not.toContain("busy");
        expect(savedState()).toContain(`"failed":"${TARGET}"`);
      }),
  );

  it.effect(
    "holds the release and clears the record when a restart while busy rolls back",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        yield* busyTick(fake({ a: OLD }, { busy: 1 }).operations);
        yield* TestClock.adjust(30 * MINUTE);
        const rolled = fake({ a: OLD }, { installFails: { a: "rolled_back" } });
        expect(outcomes(yield* busyTick(rolled.operations))).toEqual([
          "a:failed",
        ]);
        expect(rolled.restarts).toEqual([true]);
        expect(savedState()).toContain(`"failed":"${TARGET}"`);
        expect(savedState()).not.toContain("busy");
      }),
  );

  it.effect(
    "keeps the first deferral's time when the restart is itself deferred",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(FIVE);
        const subject = fake({ a: OLD }, { installFails: { a: "busy" } });
        expect(yield* ticksAfter(subject.operations, [0, 30, 1])).toEqual([
          "a:busy",
          "a:busy",
          "a:busy",
        ]);
        expect(subject.restarts).toEqual([false, true, true]);
        expect(savedState()).toContain(busyRecord(FIVE));
      }),
  );

  it.effect("counts a clock that went backwards as no time passed", () =>
    Effect.gen(function* () {
      yield* seedState({
        nodes: { [KEY_A]: { busy: { since: 60 * MINUTE, version: TARGET } } },
      });
      const subject = fake({ a: OLD }, { busy: 1 });
      expect(yield* ticksAfter(subject.operations, [0, 89, 1])).toEqual([
        "a:busy",
        "a:busy",
        "a:updated",
      ]);
      expect(subject.restarts).toEqual([false, false, true]);
    }),
  );

  it.effect("reads a state file written before the busy record existed", () =>
    Effect.gen(function* () {
      yield* seedState({ nodes: { [KEY_A]: { reachedAt: 0, version: OLD } } });
      const subject = fake({ a: OLD }, { busy: 1 });
      expect(outcomes(yield* busyTick(subject.operations))).toEqual(["a:busy"]);
      expect(savedState()).toContain(busyRecord(0));
      expect(savedState()).toContain(`"version":"${OLD}"`);
    }),
  );
});

describe("updater soak identity", () => {
  it.effect("starts the soak over when no instance was recorded", () =>
    Effect.gen(function* () {
      yield* seedState({
        nodes: { [KEY_A]: { reachedAt: 0, version: TARGET } },
      });
      yield* TestClock.adjust(61 * MINUTE);
      const { operations } = fake({ a: TARGET, b: OLD });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:current", "b:waiting"]);
      expect(report.nodes[1]?.detail).toContain("restarted");
    }),
  );
});

/** A person's request to install the target on Node a, made at test time 0. */
const INSTALL_REQUEST = {
  nodes: { [KEY_A]: { requested: { at: 0, version: TARGET } } },
};

/** A person's request to take Node a back from the target. */
const ROLLBACK_REQUEST = {
  nodes: { [KEY_A]: { rollback: { from: TARGET }, version: TARGET } },
};

/** The modes that let the group, the others or both write the file. */
const WRITABLE_BY_OTHERS = [
  { label: "0666", mode: 0o666 },
  { label: "0620", mode: 0o620 },
  { label: "0602", mode: 0o602 },
];

/** A state file that holds `state` and has `mode`, whatever the umask. */
const seedWithMode = (state: unknown, mode: number) =>
  Effect.promise(async () => {
    await writeFile(scratchPath("state.json"), JSON.stringify(state));
    await chmod(scratchPath("state.json"), mode);
  });

describe("updater state file", () => {
  it.effect.each([
    ["corrupt", "{not json"],
    ["not the state shape", '{"nodes":[]}'],
    ["oversized", " ".repeat(70 * 1024)],
    [
      "a busy record without its version",
      JSON.stringify({ nodes: { [KEY_A]: { busy: { since: 1 } } } }),
    ],
    [
      "a busy record with a text time",
      JSON.stringify({
        nodes: { [KEY_A]: { busy: { since: "now", version: TARGET } } },
      }),
    ],
    [
      "a request without its version",
      JSON.stringify({ nodes: { [KEY_A]: { requested: { at: 1 } } } }),
    ],
    [
      "a request with a text time",
      JSON.stringify({
        nodes: { [KEY_A]: { requested: { at: "now", version: TARGET } } },
      }),
    ],
  ])("stops the run when the file is %s", ([, text]) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        writeFile(scratchPath("state.json"), text ?? "", { mode: 0o600 }),
      );
      const { calls, operations } = fake({ a: OLD });
      const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
      expect(error.message).toContain("state file");
      expect(error.message).not.toContain(scratch.directory);
      expect(calls.some((call) => call.startsWith("install"))).toBe(false);
    }),
  );

  it.effect.each(WRITABLE_BY_OTHERS)(
    "refuses a mode $label file that asks for an install, before any install (SEC-18)",
    ({ mode }) =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedWithMode(INSTALL_REQUEST, mode);
        const { calls, installed, operations } = fake({ a: OLD });
        const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "blocked" });
        expect(error.message).toContain("state file");
        expect(error.message).not.toContain(scratch.directory);
        expect(error.message.indexOf("'chmod 600'")).toBeGreaterThan(-1);
        expect(error.message.indexOf("'chmod 600'")).toBeLessThan(
          error.message.indexOf("remove it"),
        );
        expect(error.message).toContain("rollback and repair records");
        expect(calls).toEqual([]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedState()).toBe(JSON.stringify(INSTALL_REQUEST));
      }),
  );

  it.effect.each(WRITABLE_BY_OTHERS)(
    "refuses a mode $label file that asks for a rollback, before any rollback (SEC-18)",
    ({ mode }) =>
      Effect.gen(function* () {
        yield* seedWithMode(ROLLBACK_REQUEST, mode);
        const { calls, installed, operations } = fake({ a: TARGET });
        const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "blocked" });
        expect(calls).toEqual([]);
        expect(installed.get("a")).toBe(TARGET);
        expect(savedState()).toBe(JSON.stringify(ROLLBACK_REQUEST));
      }),
  );

  it.effect(
    "refuses a symbolic link to a file of the owner alone (SEC-18)",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* Effect.promise(async () => {
          await writeFile(
            scratchPath("elsewhere.json"),
            JSON.stringify(INSTALL_REQUEST),
            { mode: 0o600 },
          );
          await symlink(
            scratchPath("elsewhere.json"),
            scratchPath("state.json"),
          );
        });
        const { calls, operations } = fake({ a: OLD });
        const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "blocked" });
        expect(calls).toEqual([]);
      }),
  );

  it.effect(
    "refuses a dangling link at the state path instead of reading it as empty (SEC-18b)",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          symlink(scratchPath("gone.json"), scratchPath("state.json")),
        );
        const { calls, operations } = fake({ a: OLD });
        const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "blocked" });
        expect(error.message).toContain("'chmod 600'");
        expect(calls).toEqual([]);
        const gone = yield* Effect.promise(() =>
          stat(scratchPath("gone.json")).then(
            () => false,
            () => true,
          ),
        );
        expect(gone).toBe(true);
      }),
  );

  it.effect(
    "fails the write when its temporary path is taken and leaves the file as it was (SEC-18b)",
    () =>
      Effect.gen(function* () {
        const stateFile = scratchPath("state.json");
        const temporary = `${stateFile}.${String(process.pid)}.tmp`;
        yield* seedRepair(node("a"));
        const before = savedState();
        yield* Effect.promise(() =>
          writeFile(temporary, "someone else's", { mode: 0o600 }),
        );
        const error = yield* clearRepair(stateFile, node("a")).pipe(
          Effect.provide(platformLayer),
          Effect.flip,
        );
        expect(error).toMatchObject({ code: "blocked" });
        expect(error.message).toContain("cannot be written");
        expect(savedState()).toBe(before);
        expect(yield* Effect.promise(() => readFile(temporary, "utf8"))).toBe(
          "someone else's",
        );
      }),
  );

  it.effect(
    "carries out the requests of a mode 0600 file as before (SEC-18)",
    () =>
      Effect.gen(function* () {
        yield* setPolicy("manual");
        yield* seedWithMode(INSTALL_REQUEST, 0o600);
        const asked = fake({ a: OLD });
        const installing = yield* tick(asked.operations, ["a"]);
        expect(outcomes(installing)).toEqual(["a:updated"]);
        expect(asked.installed.get("a")).toBe(TARGET);
        yield* seedWithMode(ROLLBACK_REQUEST, 0o600);
        const back = fake({ a: TARGET });
        const rolling = yield* tick(back.operations, ["a"]);
        expect(outcomes(rolling)).toEqual(["a:held"]);
        expect(back.calls).toEqual(["probe a", "rollback a"]);
        expect(back.installed.get("a")).toBe(OLD);
      }),
  );

  it.effect(
    "writes the file for its owner alone under a permissive umask",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => process.umask(0)),
        () =>
          Effect.gen(function* () {
            const { operations } = fake({ a: OLD });
            yield* tick(operations, ["a"]);
            const info = yield* Effect.promise(() =>
              stat(scratchPath("state.json")),
            );
            expect(info.mode & 0o777).toBe(0o600);
          }),
        (previous) => Effect.sync(() => process.umask(previous)),
      ),
  );
});

/** What the state file says the last run found. */
const savedAvailable = (): unknown => {
  const saved: unknown = JSON.parse(savedState());
  return Reflect.get(new Object(saved), "available");
};

describe("update policy", () => {
  it.effect.each([{ policy: "notify" }, { policy: "manual" }])(
    "installs nothing under $policy and reports the release as available",
    ({ policy }) =>
      Effect.gen(function* () {
        yield* setPolicy(policy);
        const { calls, installed, operations } = fake({ a: OLD });
        const report = yield* tick(operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:available"]);
        expect(report.nodes[0]?.detail).toContain(`${TARGET} is available`);
        expect(report.nodes[0]?.detail).toContain(`policy is ${policy}`);
        expect(calls).toEqual(["resolve", "probe a"]);
        expect(installed.get("a")).toBe(OLD);
        expect(savedAvailable()).toEqual({
          channel: "canary",
          checkedAt: 0,
          version: TARGET,
        });
        expect(savedState()).not.toContain("attempts");
        expect(savedState()).not.toContain("watch");
      }),
  );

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

  it.effect("reports every Node that needs it, with no soak wait", () =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      const { calls, operations } = fake({ a: OLD, b: OLD });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:available", "b:available"]);
      expect(calls.some((call) => /^(install|stage|ready)/u.test(call))).toBe(
        false,
      );
    }),
  );

  it.effect("reports a Node already on the release as current", () =>
    Effect.gen(function* () {
      yield* setPolicy("notify");
      const { calls, operations } = fake({ a: TARGET, b: OLD });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:current", "b:available"]);
      expect(calls.some((call) => /^(install|stage)/u.test(call))).toBe(false);
    }),
  );

  it.effect("records the release under automatic and installs it", () =>
    Effect.gen(function* () {
      const { operations } = fake({ a: OLD });
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:updated"]);
      expect(savedAvailable()).toEqual({
        channel: "canary",
        checkedAt: 0,
        version: TARGET,
      });
    }),
  );

  it.effect("records each newer release and the time it was found", () =>
    Effect.gen(function* () {
      yield* setPolicy("notify");
      yield* tick(fake({ a: OLD }).operations, ["a"]);
      yield* TestClock.adjust(5 * MINUTE);
      yield* tick(fake({ a: OLD }, {}, NEXT).operations, ["a"]);
      expect(savedAvailable()).toEqual({
        channel: "canary",
        checkedAt: 5 * MINUTE,
        version: NEXT,
      });
    }),
  );

  it.effect("installs on the next run once the policy is automatic again", () =>
    Effect.gen(function* () {
      yield* setPolicy("manual");
      const { installed, operations } = fake({ a: OLD });
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:available"]);
      yield* setPolicy("automatic");
      expect(outcomes(yield* tick(operations, ["a"]))).toEqual(["a:updated"]);
      expect(installed.get("a")).toBe(TARGET);
    }),
  );

  it.effect.each([
    { name: "an unknown word", text: "sometimes" },
    { name: "an empty file", text: "" },
    { name: "two words", text: "automatic notify" },
  ])("treats $name as manual and installs nothing", ({ text }) =>
    Effect.gen(function* () {
      yield* setPolicy(text);
      const { calls, installed, operations } = fake({ a: OLD });
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:available"]);
      expect(report.nodes[0]?.detail).toContain("policy is manual");
      expect(calls).toEqual(["resolve", "probe a"]);
      expect(installed.get("a")).toBe(OLD);
    }),
  );

  it.effect("lets a pause win: nothing is resolved or recorded", () =>
    Effect.gen(function* () {
      yield* setPolicy("notify");
      const { calls, operations } = fake({ a: OLD }, { paused: true });
      const report = yield* tick(operations, ["a"]);
      expect(report).toEqual({ nodes: [], paused: true });
      expect(calls).toEqual([]);
      expect(savedState()).not.toContain("available");
    }),
  );

  it.effect("runs a confirmed rollback under manual while paused", () =>
    Effect.gen(function* () {
      yield* seedRequest();
      yield* setPolicy("manual");
      const { calls, installed, operations } = fake(
        { a: TARGET },
        { paused: true },
      );
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:held"]);
      expect(calls).toEqual(["probe a", "rollback a"]);
      expect(installed.get("a")).toBe(OLD);
      expect(savedState()).toContain(`"failed":"${TARGET}"`);
    }),
  );

  it.effect("still rolls a Node back after a crash loop under manual", () =>
    Effect.gen(function* () {
      const { calls, crashes, installed, operations } = yield* updatedFake();
      yield* setPolicy("manual");
      crashes.push(10, 200, 590);
      const report = yield* tick(operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(report.nodes[0]?.detail).toContain(
        `Rolled back ${TARGET} to ${OLD} after 3 crashes in 10 min`,
      );
      expect(calls).toEqual(["resolve", "probe a", "crashes a", "rollback a"]);
      expect(installed.get("a")).toBe(OLD);
      expect(savedState()).toContain(`"failed":"${TARGET}"`);
    }),
  );

  it.effect("keeps watching a fresh install while a newer release waits", () =>
    Effect.gen(function* () {
      yield* updatedFake();
      yield* setPolicy("notify");
      const newer = fake({ a: TARGET }, {}, NEXT);
      newer.crashes.push(0, 60);
      const report = yield* tick(newer.operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:available"]);
      expect(newer.calls).toEqual(["resolve", "probe a", "crashes a"]);
      expect(savedState()).toContain(`"watch":"${TARGET}"`);
    }),
  );

  it.effect("rolls back a crash-looping install while a newer one waits", () =>
    Effect.gen(function* () {
      yield* updatedFake();
      yield* setPolicy("notify");
      const newer = fake({ a: TARGET }, {}, NEXT);
      newer.crashes.push(10, 200, 590);
      const report = yield* tick(newer.operations, ["a"]);
      expect(outcomes(report)).toEqual(["a:failed"]);
      expect(newer.calls).toEqual([
        "resolve",
        "probe a",
        "crashes a",
        "rollback a",
      ]);
      expect(newer.installed.get("a")).toBe(OLD);
    }),
  );
});
