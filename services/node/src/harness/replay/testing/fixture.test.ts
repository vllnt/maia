import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import {
  fixtureFiles,
  scanFixtures,
} from "../../../../scripts/harness-fixture-scan.mjs";
import {
  ECHO_EXECUTOR_ID,
  QUIET_ECHO_EXECUTOR_ID,
} from "../../../testing/echo-executor.js";

import { registeredExecutors, runScenario } from "./drive.js";
import {
  fixturePath,
  FIXTURES_DIRECTORY,
  KNOWN_GAPS,
  observeScenario,
  REPLAYED_EXECUTORS,
} from "./fixture.js";
import { type Scenario, SCENARIOS } from "./scenarios.js";

const RECORD = "node services/node/scripts/record-harness-fixtures.mjs";

const scenarioNames = SCENARIOS.map(({ name }) => name);

/** The scenario of a name, or a defect when the test names one that does not exist. */
const scenarioNamed = (name: string) => {
  const found = SCENARIOS.find((scenario) => scenario.name === name);
  return found === undefined
    ? Effect.die(`unknown scenario ${name}`)
    : Effect.succeed<Scenario>(found);
};

/** The committed fixture of one pair, or a failure that says how to record it. */
const committed = (executorId: string, scenario: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.readFileString(
        fixturePath(FIXTURES_DIRECTORY, executorId, scenario),
      ),
    ),
    Effect.mapError(
      () =>
        new Error(
          `No fixture for ${executorId} ${scenario}: record it with ${RECORD} ${executorId}`,
        ),
    ),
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

describe.each(REPLAYED_EXECUTORS)("replay of %s", (executorId) => {
  it.live.each(scenarioNames)(
    "takes the %s scenario from its fixture through the registry and the adapter",
    (name) =>
      Effect.gen(function* () {
        const observed = yield* Effect.flatMap(
          scenarioNamed(name),
          (scenario) => observeScenario(executorId, scenario),
        );
        expect(`${observed.join("\n")}\n`).toBe(
          yield* committed(executorId, name),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe("replay fixtures", () => {
  it("hold exactly the nine scenarios of each replayed executor, and no unredacted value", () => {
    expect(fixtureFiles(FIXTURES_DIRECTORY)).toEqual(
      REPLAYED_EXECUTORS.flatMap((id) =>
        scenarioNames.map((name) => fixturePath(FIXTURES_DIRECTORY, id, name)),
      ).toSorted(),
    );
    expect(scanFixtures(FIXTURES_DIRECTORY)).toEqual([]);
  });

  it.live(
    "leave no registered executor outside the matrix, and list each known gap",
    () =>
      Effect.gen(function* () {
        const registered = yield* registeredExecutors;
        expect(registered.toSorted()).toEqual(
          [
            ...REPLAYED_EXECUTORS,
            ...Object.keys(KNOWN_GAPS),
            QUIET_ECHO_EXECUTOR_ID,
          ].toSorted(),
        );
        // The suite prints each known gap, so a missing pair never passes in silence.
        Object.entries(KNOWN_GAPS).forEach(([id, reason]) => {
          console.info(
            `Known replay gap: ${id} has no fixture for ${scenarioNames.join(", ")}: ${reason}.`,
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
