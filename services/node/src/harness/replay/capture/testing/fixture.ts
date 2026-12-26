import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { Effect, FileSystem } from "effect";

import {
  FIXTURE_PATTERNS,
  namePattern,
  NEUTRAL_HOSTNAME,
} from "../../../../../scripts/harness-fixture-scan.mjs";
import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { ECHO_EXECUTOR_ID } from "../../../../testing/test-echo/index.js";
import { runScenario } from "../../testing/drive.js";
import { type Scenario, SCENARIOS } from "../../testing/scenarios.js";
import type { TraceEvent } from "../../testing/tape/index.js";
import { launchesPath, withLaunches } from "../../testing/tape/index.js";
import { mergeTape } from "../../testing/tape/index.js";

import {
  recordVendorScenario,
  replayVendorScenario,
  VENDOR_EXECUTORS,
  type VendorCli,
} from "./vendor.js";

/**
 * The executors that take every scenario from their fixtures. The test
 * executor runs in the Node's own process. A vendor executor replays what its
 * CLI put on the wire: the real adapter runs with the recording in place of
 * the vendor process.
 */
export const REPLAYED_EXECUTORS: readonly string[] = [
  ECHO_EXECUTOR_ID,
  ...VENDOR_EXECUTORS,
];

/** Why an executor is not in `REPLAYED_EXECUTORS`, and the scenarios it replays all the same. */
export type KnownGap = {
  readonly reason: string;
  /** Scenarios with a fixture: the suite replays them and lists the rest. */
  readonly recorded: readonly string[];
};

/**
 * The executors the suite lists as a known gap, each with the reason and the
 * scenarios it replays all the same. An executor registered in neither list
 * fails the suite. Every executor replays today (H5).
 */
export const KNOWN_GAPS: Readonly<Record<string, KnownGap>> = {};

/** The scenarios an executor has a fixture for: each one for a replayed executor, else what its gap records. */
export const recordedScenarios = (executorId: string): readonly Scenario[] =>
  SCENARIOS.filter(
    ({ name }) =>
      REPLAYED_EXECUTORS.includes(executorId) ||
      (KNOWN_GAPS[executorId]?.recorded.includes(name) ?? false),
  );

/** Where the committed fixtures live, one folder per executor. */
export const FIXTURES_DIRECTORY = fileURLToPath(
  new URL("../../fixtures", import.meta.url),
);

export const fixturePath = (
  directory: string,
  executorId: string,
  scenario: string,
): string => join(directory, executorId, `${scenario}.jsonl`);

/** The command that records an executor's fixtures anew. */
const RECORD = "node services/node/scripts/harness/record-harness-fixtures.mjs";

/**
 * The committed fixture of one pair as a replay compares it: each launch it
 * names written out whole from the executor's launches file.
 */
export const readFixture = (
  directory: string,
  executorId: string,
  scenario: string,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const read = (path: string) =>
      fileSystem
        .readFileString(path)
        .pipe(
          Effect.mapError(() =>
            makeNodeRuntimeError(
              "configuration_invalid",
              `No fixture for ${executorId} ${scenario}: record it with ${RECORD} ${executorId}`,
            ),
          ),
        );
    const text = yield* read(fixturePath(directory, executorId, scenario));
    const launches = launchesPath(directory, executorId);
    const shared = (yield* fileSystem
      .exists(launches)
      .pipe(Effect.orElseSucceed(() => false)))
      ? yield* read(launches)
      : "";
    return yield* withLaunches(`${executorId} ${scenario}`, text, shared);
  });

/** The recording host's own home directory, hostname and user name, which a fixture must not hold. */
export type RecordingHost = {
  readonly home: string;
  readonly hostname: string;
  readonly user: string;
};

/** What a vendor recording needs beyond the host's names: each CLI and the clean variables it runs in. */
export type VendorRecorder = {
  readonly clis: Readonly<Record<string, VendorCli>>;
  readonly environment: Readonly<Record<string, string>>;
};

/** Who records: the host whose names a fixture must not hold, and the vendor CLIs it has. */
export type Recorder = {
  readonly host?: RecordingHost;
  readonly vendors?: VendorRecorder;
};

/** The host's values as the scan sees them. */
export const hostNames = (
  host: RecordingHost | undefined,
): readonly string[] =>
  host === undefined ? [] : [host.home, host.hostname, host.user];

/** Redacts a line with the patterns the scan rejects, then with the recording host's own names. */
export const redactLine = (line: string, host?: RecordingHost): string => {
  const patterned = FIXTURE_PATTERNS.reduce(
    (text, { pattern, placeholder }) => text.replace(pattern, placeholder),
    line,
  );
  const named: readonly (readonly [string, string])[] =
    host === undefined
      ? []
      : [
          [host.home, "<home>"],
          [host.hostname, NEUTRAL_HOSTNAME],
          [host.user, "<user>"],
        ];
  return named.reduce(
    (text, [name, placeholder]) =>
      name === "" ? text : text.replace(namePattern(name), placeholder),
    patterned,
  );
};

/** A fixture's text: each redacted trace line, and each wire line after the trace lines that came before it. */
const fixtureText = (
  events: readonly TraceEvent[],
  wire: readonly { readonly at: number; readonly text: string }[],
  host?: RecordingHost,
) =>
  `${mergeTape(
    events.map((event) => redactLine(JSON.stringify(event), host)),
    wire,
  ).join("\n")}\n`;

/** The fixture text of a vendor replay; see `replayVendorScenario`. */
const replayVendor = (input: {
  readonly committed: string;
  readonly executorId: string;
  readonly relaunch: boolean;
  readonly scenario: Scenario;
}) =>
  replayVendorScenario({
    executorId: input.executorId,
    fixture: input.committed,
    redact: (text) => redactLine(text),
    relaunch: input.relaunch,
    scenario: input.scenario,
  }).pipe(
    Effect.scoped,
    Effect.map(({ events, wire }) => fixtureText(events, wire)),
  );

/**
 * The fixture text a scenario produces on an executor now; a replay compares
 * it with the committed text. A vendor executor takes its wire from
 * `committed`, in place of its process.
 */
export const replayScenario = (
  executorId: string,
  scenario: Scenario,
  committed: string,
) =>
  VENDOR_EXECUTORS.includes(executorId)
    ? replayVendor({ committed, executorId, relaunch: false, scenario })
    : Effect.scoped(runScenario(executorId, scenario)).pipe(
        Effect.map((events) => fixtureText(events, [])),
      );

/**
 * The fixture text of a vendor executor's replay that takes each launch its
 * adapter makes now in place of the committed one.
 */
export const relaunchScenario = (
  executorId: string,
  scenario: Scenario,
  committed: string,
) => replayVendor({ committed, executorId, relaunch: true, scenario });

/** How much of a line a failed recording shows. */
const SHOWN = 400;

/**
 * The failure of a recording whose replay leaves it, with the first line at
 * which the two fixture texts differ, both already redacted.
 */
export const unreplayed = (
  label: string,
  recorded: string,
  replayed: string,
) => {
  const [left, right] = [recorded.split("\n"), replayed.split("\n")];
  const at = left.findIndex((line, index) => line !== right[index]);
  const line = at === -1 ? left.length : at;
  return makeNodeRuntimeError(
    "frame_invalid",
    `The recording of ${label} does not replay to itself: at line ${String(line + 1)} the recording holds\n${(left[line] ?? "(its end)").slice(0, SHOWN)}\nand the replay\n${(right[line] ?? "(its end)").slice(0, SHOWN)}`,
  );
};

/** The fixture text of a vendor recording, which must replay to the same text before anything keeps it. */
const recordVendor = Effect.fn("HarnessReplay.recordVendorFixture")(function* (
  executorId: string,
  scenario: Scenario,
  { host, vendors }: Recorder,
) {
  const cli = vendors?.clis[executorId];
  if (vendors === undefined || cli === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        `The ${executorId} CLI is not installed on this host, so nothing records it.`,
      ),
    );
  const { events, wire } = yield* recordVendorScenario({
    cli,
    environment: vendors.environment,
    executorId,
    redact: (text) => redactLine(text, host),
    scenario,
  }).pipe(Effect.scoped);
  const text = fixtureText(events, wire, host);
  const replayed = yield* replayScenario(executorId, scenario, text);
  if (replayed !== text)
    return yield* Effect.fail(
      unreplayed(`${executorId} ${scenario.name}`, text, replayed),
    );
  return text;
});

/**
 * The fixture text of a new recording. A vendor executor runs its real CLI
 * against the scripted model, and its recording must replay to the same text
 * before anything keeps it.
 */
export const recordScenario = (
  executorId: string,
  scenario: Scenario,
  recorder: Recorder = {},
) =>
  VENDOR_EXECUTORS.includes(executorId)
    ? recordVendor(executorId, scenario, recorder)
    : Effect.scoped(runScenario(executorId, scenario)).pipe(
        Effect.map((events) => fixtureText(events, [], recorder.host)),
      );
