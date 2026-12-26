import childProcess, { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { afterAll, afterEach, beforeAll, describe, expect, vi } from "vitest";

import {
  fixtureFiles,
  scanFixtures,
} from "../../../../../scripts/harness-fixture-scan.mjs";
import {
  ECHO_EXECUTOR_ID,
  QUIET_ECHO_EXECUTOR_ID,
} from "../../../../testing/test-echo/index.js";
import { registeredExecutors, runScenario } from "../../testing/drive.js";
import { type Scenario, SCENARIOS } from "../../testing/scenarios.js";
import { launchesPath, shareLaunches } from "../../testing/tape/index.js";
import { splitTape, traceLine } from "../../testing/tape/index.js";

import {
  fixturePath,
  FIXTURES_DIRECTORY,
  KNOWN_GAPS,
  readFixture,
  recordedScenarios,
  REPLAYED_EXECUTORS,
  replayScenario,
} from "./fixture.js";
import { VENDOR_EXECUTORS } from "./vendor.js";

const scenarioNames = SCENARIOS.map(({ name }) => name);

/** Every executor with a fixture, and each pair of an executor and a scenario it has one for. */
const FIXTURE_EXECUTORS = [...REPLAYED_EXECUTORS, ...Object.keys(KNOWN_GAPS)];
const PAIRS = FIXTURE_EXECUTORS.flatMap((id) =>
  recordedScenarios(id).map(({ name }) => [id, name] as const),
);

/** The ways a process starts; a replay takes none of them. */
const STARTS = [
  "exec",
  "execFile",
  "execFileSync",
  "execSync",
  "fork",
  "spawn",
  "spawnSync",
] as const;

const started: string[] = [];

beforeAll(() => {
  STARTS.forEach((name) => {
    vi.spyOn(childProcess, name).mockImplementation(() => {
      started.push(name);
      throw new Error(`A replay started a process through ${name}.`);
    });
  });
  syncBuiltinESMExports();
});

afterEach(() => {
  expect(started.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

/** The scenario of a name, or a defect when the test names one that does not exist. */
const scenarioNamed = (name: string) => {
  const found = SCENARIOS.find((scenario) => scenario.name === name);
  return found === undefined
    ? Effect.die(`unknown scenario ${name}`)
    : Effect.succeed<Scenario>(found);
};

/** The committed fixture of one pair with its launches whole, or a failure that says how to record it. */
const committed = (executorId: string, scenario: string) =>
  readFixture(FIXTURES_DIRECTORY, executorId, scenario);

/** The trace lines of a committed fixture. */
const traceOf = (executorId: string, scenario: string) =>
  Effect.map(committed(executorId, scenario), (text) =>
    splitTape(text).trace.map(traceLine),
  );

/** The failure of a scenario on the executor that declares too little to run it. */
const quiet = (name: string) =>
  Effect.flatMap(scenarioNamed(name), (scenario) =>
    Effect.flip(Effect.scoped(runScenario(QUIET_ECHO_EXECUTOR_ID, scenario))),
  );

/** The path each line of a scenario took, on the test executor. */
const viaOf = (name: string) =>
  Effect.flatMap(scenarioNamed(name), (scenario) =>
    Effect.scoped(runScenario(ECHO_EXECUTOR_ID, scenario)),
  ).pipe(Effect.map((lines) => lines.map((line) => line.via)));

/**
 * Longer than the kit's own 20 second limits, so a replay that stalls fails
 * naming the wire line or the trace line it waits for, never as a bare
 * test timeout.
 */
const REPLAY_TIMEOUT = 60_000;

describe("replay", () => {
  it.live.each(PAIRS)(
    "takes %s %s from its fixture through the registry and the adapter",
    ([executorId, name]) =>
      Effect.gen(function* () {
        const fixture = yield* committed(executorId, name);
        const replayed = yield* Effect.flatMap(
          scenarioNamed(name),
          (scenario) => replayScenario(executorId, scenario, fixture),
        );
        expect(replayed).toBe(fixture);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    { timeout: REPLAY_TIMEOUT },
  );

  it("starts no process: the guard fails the test that starts one", () => {
    expect(() => spawn("true")).toThrow(
      "A replay started a process through spawn.",
    );
    expect(started.splice(0)).toEqual(["spawn"]);
  });
});

describe("a steer", () => {
  const steering = FIXTURE_EXECUTORS.filter((id) =>
    recordedScenarios(id).some(({ name }) => name === "steer"),
  );

  it.live.each(steering)(
    "on %s leaves no source turn running after its path is confirmed, and is refused once the Session is idle",
    (executorId) =>
      Effect.gen(function* () {
        const lines = yield* traceOf(executorId, "steer");
        const [steer, late] = lines.filter((line) => line.do === "steer");
        const native = VENDOR_EXECUTORS.includes(executorId);
        expect(steer?.via).toBe(native ? "native" : "interrupt-restart");
        /* Native: the input joined the running turn, which no interrupt cut and no second turn followed. */
        expect(
          lines
            .filter((line) => line.saw === "interrupted")
            .map((line) => line.turn),
        ).toEqual(native ? [] : ["turn_1"]);
        expect(
          lines
            .filter((line) => line.saw === "started")
            .map((line) => line.turn),
        ).toEqual(native ? ["turn_1"] : ["turn_1", "turn_2"]);
        /* Native: the Session confirms the steer, and the one turn completes once with no second turn. */
        expect(lines.filter((line) => line.saw === "steered")).toHaveLength(
          native ? 1 : 0,
        );
        expect(
          lines
            .filter((line) => line.saw === "completed")
            .map((line) => line.turn),
        ).toEqual([native ? "turn_1" : "turn_2"]);
        /* Fallback: after the interrupt the source turn reports its closed stream and nothing more. */
        const cut = lines.findIndex((line) => line.saw === "interrupted");
        const idle = lines.indexOf(late ?? {});
        expect(
          lines
            .slice(cut === -1 ? idle : cut + 1, idle)
            .filter((line) => line.turn === "turn_1")
            .map(({ event, saw, status }) => ({ event, saw, status })),
        ).toEqual(
          native
            ? []
            : [
                {
                  event: "turn-completed",
                  saw: "stream",
                  status: "interrupted",
                },
              ],
        );
        /* Idle: the late steer comes last, and the one line after that steer refuses it. */
        expect(lines.slice(idle + 1)).toEqual([
          expect.objectContaining({ saw: "steer-refused", turn: "turn_1" }),
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe("replay fixtures", () => {
  it("hold exactly the recorded scenarios of each executor, the launches of each vendor executor, and no unredacted value", () => {
    expect(fixtureFiles(FIXTURES_DIRECTORY)).toEqual(
      [
        ...PAIRS.map(([id, name]) => fixturePath(FIXTURES_DIRECTORY, id, name)),
        ...VENDOR_EXECUTORS.map((id) => launchesPath(FIXTURES_DIRECTORY, id)),
      ].toSorted(),
    );
    expect(scanFixtures(FIXTURES_DIRECTORY)).toEqual([]);
  });

  it.live.each(VENDOR_EXECUTORS)(
    "of %s name each launch once, as the launch refresh writes them",
    (executorId) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const scenarios = recordedScenarios(executorId).map(({ name }) => name);
        const whole = yield* Effect.forEach(scenarios, (scenario) =>
          Effect.map(committed(executorId, scenario), (text) => ({
            scenario,
            text,
          })),
        );
        const kept = yield* Effect.forEach(scenarios, (scenario) =>
          fileSystem.readFileString(
            fixturePath(FIXTURES_DIRECTORY, executorId, scenario),
          ),
        );
        const shared = shareLaunches(whole);
        expect(shared.texts.map(({ text }) => text)).toEqual(kept);
        expect(shared.launches).toBe(
          yield* fileSystem.readFileString(
            launchesPath(FIXTURES_DIRECTORY, executorId),
          ),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it("hold all nine scenarios of each replayed executor", () => {
    REPLAYED_EXECUTORS.forEach((id) => {
      expect(recordedScenarios(id).map(({ name }) => name)).toEqual(
        scenarioNames,
      );
    });
  });

  it.live(
    "leave no registered executor outside the matrix, and list each known gap",
    () =>
      Effect.gen(function* () {
        const registered = yield* registeredExecutors;
        expect(registered.toSorted()).toEqual(
          [...FIXTURE_EXECUTORS, QUIET_ECHO_EXECUTOR_ID].toSorted(),
        );
        // The suite prints each known gap, so a missing pair never passes in silence.
        Object.entries(KNOWN_GAPS).forEach(([id, { reason, recorded }]) => {
          const missing = scenarioNames.filter(
            (name) => !recorded.includes(name),
          );
          console.info(
            `Known replay gap: ${id} has no fixture for ${missing.join(", ")}: ${reason}.`,
          );
        });
      }),
  );
});

describe("an undeclared capability without a fallback", () => {
  const refusals: readonly (readonly [string, string])[] = [
    ["queued-turn", "interrupt"],
    ["interrupt", "interrupt"],
    ["tool-call", "streaming"],
    ["approval", "approvals"],
  ];

  it.live.each(refusals)(
    "fails the %s scenario naming the executor and the %s capability",
    ([name, capability]) =>
      Effect.gen(function* () {
        expect((yield* quiet(name)).message).toBe(
          `The ${QUIET_ECHO_EXECUTOR_ID} executor cannot run the ${name} scenario: it declares no ${capability}.`,
        );
      }),
  );

  it.live("fails a steer with no interrupt to restart from", () =>
    Effect.gen(function* () {
      expect((yield* quiet("steer")).message).toBe(
        `The ${QUIET_ECHO_EXECUTOR_ID} executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.`,
      );
    }),
  );

  it.live(
    "takes the declared fallback for a steer and a fork on the test executor",
    () =>
      Effect.gen(function* () {
        expect(yield* viaOf("steer")).toContain("interrupt-restart");
        expect(yield* viaOf("fork")).toContain("context-handoff");
      }),
  );
});
