import { join } from "node:path";

import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

/**
 * Each launch of an executor lives once, in this file of its fixture folder:
 * one line per distinct launch, under the key of the scenario and process
 * that made it first. A scenario's launch line names its launch by that key,
 * so a change to the launch arguments (a worker tool, a sandbox flag) rewrites
 * this one file and no scenario.
 */
export const LAUNCHES_FILE = "launches.jsonl";

export const launchesPath = (directory: string, executorId: string): string =>
  join(directory, executorId, LAUNCHES_FILE);

/** A launch line with the whole launch, as a replay compares it. */
export const WHOLE_LAUNCH =
  /^\{"launch":(\{.*\}),"process":(\d+),"wire":"launch"\}$/u;

/** A launch line that names its launch by key, as a fixture keeps it. */
const NAMED_LAUNCH = /^\{"launch":"([^"]+)",/u;

/** One line of the launches file. */
const SHARED_LAUNCH = /^\{"key":"([^"]+)","launch":(\{.*\})\}$/u;

/** One scenario's fixture text. */
export type ScenarioText = { readonly scenario: string; readonly text: string };

/**
 * An executor's fixture texts with each whole launch named by key, and the
 * text of its launches file: each distinct launch once, keyed by the
 * scenario and process where it first appears, in the order given. The
 * file is empty when no scenario launches anything.
 */
export const shareLaunches = (files: readonly ScenarioText[]) => {
  const keys = new Map<string, string>();
  const texts = files.map(({ scenario, text }) => ({
    scenario,
    text: text
      .split("\n")
      .map((line) => {
        const [, body, process] = WHOLE_LAUNCH.exec(line) ?? [];
        if (body === undefined || process === undefined) return line;
        const key = keys.get(body) ?? `${scenario}/${process}`;
        keys.set(body, key);
        return `{"launch":"${key}",${line.slice(`{"launch":${body},`.length)}`;
      })
      .join("\n"),
  }));
  const launches = [...keys]
    .map(([body, key]) => `{"key":"${key}","launch":${body}}\n`)
    .join("");
  return { launches, texts };
};

/**
 * A fixture text with each launch it names by key written out whole, as the
 * replay compares it. Fails naming a key the launches file lacks.
 */
export const withLaunches = (label: string, text: string, launches: string) =>
  Effect.gen(function* () {
    const shared = new Map(
      launches.split("\n").flatMap((line) => {
        const [, key, body] = SHARED_LAUNCH.exec(line) ?? [];
        return key === undefined || body === undefined ? [] : [[key, body]];
      }),
    );
    const lines = text.split("\n");
    const missing = lines
      .map((line) => NAMED_LAUNCH.exec(line)?.[1])
      .find((key) => key !== undefined && !shared.has(key));
    if (missing !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          `The fixture of ${label} names the launch ${missing}, which its ${LAUNCHES_FILE} lacks.`,
        ),
      );
    return lines
      .map((line) =>
        line.replace(
          NAMED_LAUNCH,
          (_, key: string) => `{"launch":${shared.get(key) ?? ""},`,
        ),
      )
      .join("\n");
  });

/** A fixture text without its launch lines: what a launch refresh must leave unchanged. */
export const withoutLaunches = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !WHOLE_LAUNCH.test(line))
    .join("\n");
