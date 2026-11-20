import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  FIXTURE_PATTERNS,
  namePattern,
  NEUTRAL_HOSTNAME,
} from "../../../../scripts/harness-fixture-scan.mjs";
import { ECHO_EXECUTOR_ID } from "../../../testing/echo-executor.js";

import { runScenario } from "./drive.js";
import type { Scenario } from "./scenarios.js";
import type { TraceEvent } from "./trace.js";

/**
 * The executors with a replay adapter. Each one takes every scenario from its
 * fixtures. An executor outside this list has no adapter a replay can drive
 * without a process, so the suite lists its scenarios as a known gap until a
 * vendor recording and its replay adapter land together.
 */
export const REPLAYED_EXECUTORS: readonly string[] = [ECHO_EXECUTOR_ID];

const VENDOR_GAP =
  "its adapter needs a recording from a real session and a wire replay, which land together";
const SPAWN_GAP =
  "it runs through session.spawn and the Pi runtime, which no Session runtime port drives";

/**
 * The executors the suite lists as a known gap, each with the reason: no
 * fixtures exist for them yet. An executor registered in neither list fails the suite.
 */
export const KNOWN_GAPS: Readonly<Record<string, string>> = {
  [EXECUTOR_IDS.claudeCode]: VENDOR_GAP,
  [EXECUTOR_IDS.codex]: VENDOR_GAP,
  [EXECUTOR_IDS.maiaAgent]: SPAWN_GAP,
  [EXECUTOR_IDS.pi]: SPAWN_GAP,
};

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

/** The redacted lines a scenario produces on an executor; the recorder writes them and a replay compares them. */
export const observeScenario = (
  executorId: string,
  scenario: Scenario,
  host?: RecordingHost,
) =>
  Effect.scoped(runScenario(executorId, scenario)).pipe(
    Effect.map((events: readonly TraceEvent[]) =>
      events.map((event) => redactLine(JSON.stringify(event), host)),
    ),
  );
