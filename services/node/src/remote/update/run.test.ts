import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import {
  RemoteInstallError,
  type RemoteInstallErrorCode,
} from "../install/index.js";
import { platformLayer } from "../testing/host.js";

import type { UpdaterConfig, UpdaterNode } from "./config.js";
import { runUpdate, type UpdateOperations } from "./run.js";
import { clearRepair, stateKey } from "./state.js";

const MINUTE = 60_000;
const TARGET = "1.0.0-canary.9";
const OLD = "1.0.0-canary.8";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-run-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const failure = (code: RemoteInstallErrorCode, remedy?: string) =>
  new RemoteInstallError({
    code,
    message: `fake ${code}`,
    ...(remedy === undefined ? {} : { remedy }),
  });

type Fake = {
  readonly calls: string[];
  /** The version each Node reports; an install moves it to the target. */
  readonly installed: Map<string, string | undefined>;
  /** The process each Node answers with; change one to simulate a restart. */
  readonly instances: Map<string, string>;
  readonly operations: UpdateOperations;
};

type Faults = {
  readonly installFails?: Readonly<Record<string, RemoteInstallErrorCode>>;
  /** An install that fails with this remedy, as a rollback that could not run does. */
  readonly installRemedy?: string;
  readonly notReady?: string;
  readonly paused?: boolean;
  readonly probeFails?: string;
  readonly stageFails?: boolean;
};

/** The state file's text right now. */
const savedState = (): string => {
  try {
    return readFileSync(join(directory, "state.json"), "utf8");
  } catch {
    return "none";
  }
};

const fake = (
  versions: Readonly<Record<string, string | undefined>>,
  faults: Faults = {},
  target = TARGET,
): Fake => {
  const calls: string[] = [];
  const installed = new Map(Object.entries(versions));
  const instances = new Map(
    Object.keys(versions).map((name) => [name, "instance-100"]),
  );
  const operations: UpdateOperations = {
    assertNotPaused: faults.paused
      ? Effect.fail(failure("paused"))
      : Effect.void,
    install: (node, _manifest, version) => {
      calls.push(`install ${node.name} ${version}`);
      calls.push(`state ${savedState()}`);
      const code = faults.installFails?.[node.name];
      if (code !== undefined)
        return Effect.fail(failure(code, faults.installRemedy));
      installed.set(node.name, target);
      instances.set(node.name, "instance-200");
      return Effect.succeed({ instanceId: "instance-200" });
    },
    installedVersion: (node) => {
      calls.push(`probe ${node.name}`);
      return faults.probeFails === node.name
        ? Effect.fail(failure("probe_failed"))
        : Effect.succeed(installed.get(node.name));
    },
    ready: (node) => {
      calls.push(`ready ${node.name}`);
      return faults.notReady === node.name
        ? Effect.fail(failure("not_ready"))
        : Effect.succeed({ instanceId: instances.get(node.name) ?? "none" });
    },
    resolve: () => {
      calls.push("resolve");
      return Effect.succeed(target);
    },
    stage: (version) =>
      Effect.suspend(() => {
        calls.push(`stage ${version}`);
        return faults.stageFails
          ? Effect.fail(failure("artifacts_invalid"))
          : Effect.succeed("/staged/maia-node.release.json");
      }),
  };
  return { calls, installed, instances, operations };
};

const node = (name: string): UpdaterNode => ({ local: true, name });
const KEY_A = stateKey(node("a"));
const repair = (text: string) => ({ repair: { text } });
const config = (...names: readonly string[]): UpdaterConfig => ({
  nodes: names.map(node),
  soakMinutes: 60,
});

const tick = (operations: UpdateOperations, names: readonly string[]) =>
  runUpdate({
    config: config(...names),
    operations,
    stateFile: join(directory, "state.json"),
  }).pipe(Effect.provide(platformLayer));

const outcomes = (report: {
  readonly nodes: readonly {
    readonly name: string;
    readonly outcome: string;
  }[];
}) => report.nodes.map(({ name, outcome }) => `${name}:${outcome}`);

const tickOn = (nodes: UpdaterConfig["nodes"], operations: UpdateOperations) =>
  runUpdate({
    config: { nodes, soakMinutes: 60 },
    operations,
    stateFile: join(directory, "state.json"),
  }).pipe(Effect.provide(platformLayer));
const seedRepair = (node: UpdaterNode) =>
  Effect.promise(() =>
    writeFile(
      join(directory, "state.json"),
      JSON.stringify({ nodes: { [stateKey(node)]: repair("fix it") } }),
    ),
  );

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
        stateFile: join(directory, "state.json"),
      }).pipe(Effect.provide(platformLayer));
      expect(calls.filter((call) => call.startsWith("stage"))).toHaveLength(1);
      expect(calls.filter((call) => call.startsWith("install"))).toEqual([
        `install a ${TARGET}`,
        `install b ${TARGET}`,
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
        yield* Effect.promise(() =>
          writeFile(
            join(directory, "state.json"),
            JSON.stringify({
              attempts: { b: TARGET },
              nodes: { a: { failed: TARGET } },
            }),
          ),
        );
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
        yield* Effect.promise(() =>
          writeFile(
            join(directory, "state.json"),
            JSON.stringify({
              attempts: { [stateKey(was)]: TARGET },
              nodes: {},
            }),
          ),
        );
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
      const stateFile = join(directory, "state.json");
      const upper: UpdaterNode = { host: "CaseUser@worker.example", name: "a" };
      const lower: UpdaterNode = { host: "caseuser@worker.example", name: "a" };
      yield* Effect.promise(() =>
        writeFile(
          stateFile,
          JSON.stringify({
            nodes: {
              [stateKey(lower)]: repair("fix lower"),
              [stateKey(upper)]: repair("fix upper"),
            },
          }),
        ),
      );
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
      const stateFile = join(directory, "state.json");
      yield* Effect.promise(() =>
        writeFile(
          stateFile,
          JSON.stringify({
            nodes: {
              [KEY_A]: repair("fix a"),
              [stateKey(node("b"))]: repair("fix b"),
            },
          }),
        ),
      );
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
          readFile(join(directory, "state.json"), "utf8"),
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
        yield* Effect.promise(() =>
          writeFile(
            join(directory, "state.json"),
            JSON.stringify({ attempts: { [KEY_A]: TARGET }, nodes: {} }),
          ),
        );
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
        yield* Effect.promise(() =>
          writeFile(
            join(directory, "state.json"),
            JSON.stringify({
              attempts: { [KEY_A]: TARGET },
              nodes: {
                [KEY_A]: {
                  instanceId: "instance-100",
                  reachedAt: 0,
                  version: TARGET,
                },
              },
            }),
          ),
        );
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

describe("updater soak identity", () => {
  it.effect("starts the soak over when no instance was recorded", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        writeFile(
          join(directory, "state.json"),
          JSON.stringify({
            nodes: { [KEY_A]: { reachedAt: 0, version: TARGET } },
          }),
        ),
      );
      yield* TestClock.adjust(61 * MINUTE);
      const { operations } = fake({ a: TARGET, b: OLD });
      const report = yield* tick(operations, ["a", "b"]);
      expect(outcomes(report)).toEqual(["a:current", "b:waiting"]);
      expect(report.nodes[1]?.detail).toContain("restarted");
    }),
  );
});

describe("updater state file", () => {
  it.effect.each([
    ["corrupt", "{not json"],
    ["not the state shape", '{"nodes":[]}'],
    ["oversized", " ".repeat(70 * 1024)],
  ])("stops the run when the file is %s", ([, text]) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        writeFile(join(directory, "state.json"), text ?? ""),
      );
      const { calls, operations } = fake({ a: OLD });
      const error = yield* tick(operations, ["a"]).pipe(Effect.flip);
      expect(error.message).toContain("state file");
      expect(error.message).not.toContain(directory);
      expect(calls.some((call) => call.startsWith("install"))).toBe(false);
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
              stat(join(directory, "state.json")),
            );
            expect(info.mode & 0o777).toBe(0o600);
          }),
        (previous) => Effect.sync(() => process.umask(previous)),
      ),
  );
});
