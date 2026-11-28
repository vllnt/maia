import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  FIXTURE_PATTERNS,
  namePattern,
  NEUTRAL_HOSTNAME,
} from "../../../../scripts/harness-fixture-scan.mjs";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { ECHO_EXECUTOR_ID } from "../../../testing/echo-executor.js";

import { runScenario } from "./drive.js";
import { type Scenario, SCENARIOS } from "./scenarios.js";
import type { TraceEvent } from "./trace.js";
import {
  recordVendorScenario,
  replayVendorScenario,
  VENDOR_EXECUTORS,
  type VendorCli,
} from "./vendor.js";
import { mergeTape } from "./wire.js";

/**
 * The executors that take every scenario from their fixtures. The test
 * executor runs in the Node's own process. A vendor executor replays what its
 * CLI put on the wire: the real adapter runs with the recording in place of
 * the vendor process.
 */
export const REPLAYED_EXECUTORS: readonly string[] = [ECHO_EXECUTOR_ID];

/** Why an executor is not in `REPLAYED_EXECUTORS`, and the scenarios it replays all the same. */
export type KnownGap = {
  readonly reason: string;
  /** Scenarios with a fixture: the suite replays them and lists the rest. */
  readonly recorded: readonly string[];
};

const SPAWN_GAP: KnownGap = {
  reason:
    "it runs through session.spawn and the Pi runtime, which no Session runtime port drives",
  recorded: [],
};

/**
 * The executors the suite lists as a known gap, each with the reason and the
 * scenarios it replays all the same. An executor registered in neither list
 * fails the suite. A vendor recording needs the vendor CLI's own sandbox on
 * the recording host: bubblewrap, socat and unprivileged user namespaces.
 */
export const KNOWN_GAPS: Readonly<Record<string, KnownGap>> = {
  [EXECUTOR_IDS.claudeCode]: {
    reason:
      "its approval scenario needs a Session that may write, and that Session's sandbox could not start on the recording host",
    recorded: SCENARIOS.map(({ name }) => name).filter(
      (name) => name !== "approval",
    ),
  },
  [EXECUTOR_IDS.codex]: {
    reason:
      "its CLI starts no thread without its sandbox helper, which could not start on the recording host",
    recorded: [],
  },
  [EXECUTOR_IDS.maiaAgent]: SPAWN_GAP,
  [EXECUTOR_IDS.pi]: SPAWN_GAP,
};

/** The scenarios an executor has a fixture for: each one for a replayed executor, else what its gap records. */
export const recordedScenarios = (executorId: string): readonly Scenario[] =>
  SCENARIOS.filter(
    ({ name }) =>
      REPLAYED_EXECUTORS.includes(executorId) ||
      (KNOWN_GAPS[executorId]?.recorded.includes(name) ?? false),
  );

/** Where the committed fixtures live, one folder per executor. */
export const FIXTURES_DIRECTORY = fileURLToPath(
  new URL("../fixtures", import.meta.url),
);

export const fixturePath = (
  directory: string,
  executorId: string,
  scenario: string,
): string => join(directory, executorId, `${scenario}.jsonl`);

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
    ? replayVendorScenario({
        executorId,
        fixture: committed,
        redact: (text) => redactLine(text),
        scenario,
      }).pipe(
        Effect.scoped,
        Effect.map(({ events, wire }) => fixtureText(events, wire)),
      )
    : Effect.scoped(runScenario(executorId, scenario)).pipe(
        Effect.map((events) => fixtureText(events, [])),
      );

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
  if ((yield* replayScenario(executorId, scenario, text)) !== text)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        `The recording of ${executorId} ${scenario.name} does not replay to itself.`,
      ),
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
