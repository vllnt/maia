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

const failure = (code: RemoteInstallErrorCode) =>
  new RemoteInstallError({ code, message: `fake ${code}` });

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
      if (code !== undefined) return Effect.fail(failure(code));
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
        nodes: { a: { reachedAt: 0, version: TARGET } },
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
          `"attempts":{"a":"${TARGET}"}`,
        );
        expect(savedState()).not.toContain('"attempts":{"a"');
      }),
  );

  it.effect(
    "holds the release after a crash left an attempt on a Node that is not on it",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          writeFile(
            join(directory, "state.json"),
            JSON.stringify({ attempts: { a: TARGET }, nodes: {} }),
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
              attempts: { a: TARGET },
              nodes: {
                a: {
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
        expect(savedState()).not.toContain('"attempts":{"a"');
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
        `"attempts":{"a":"${TARGET}"}`,
      );
      expect(savedState()).toContain(`"failed":"${TARGET}"`);
      expect(savedState()).not.toContain('"attempts":{"a"');
    }),
  );

  it.effect(
    "keeps the attempt after a failure that may have changed the Node, so no later run reinstalls",
    () =>
      Effect.gen(function* () {
        const failing = fake({ a: OLD }, { installFails: { a: "not_ready" } });
        const report = yield* tick(failing.operations, ["a"]);
        expect(outcomes(report)).toEqual(["a:failed"]);
        expect(savedState()).toContain(`"attempts":{"a":"${TARGET}"}`);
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
      expect(savedState()).not.toContain('"attempts":{"a"');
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
            nodes: { a: { reachedAt: 0, version: TARGET } },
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
