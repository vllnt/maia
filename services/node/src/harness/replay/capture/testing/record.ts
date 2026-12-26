import { dirname } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  describeFindings,
  scanFixtureText,
} from "../../../../../scripts/harness-fixture-scan.mjs";
import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  launchesPath,
  type ScenarioText,
  shareLaunches,
  withoutLaunches,
} from "../../testing/tape/index.js";

import {
  fixturePath,
  hostNames,
  readFixture,
  recordedScenarios,
  type Recorder,
  type RecordingHost,
  recordScenario,
  relaunchScenario,
  unreplayed,
} from "./fixture.js";

/** Fails naming the file, the line and the kind of a leak the scan finds, never the value. */
export const requireRedacted = (
  directory: string,
  file: { readonly path: string; readonly text: string },
  host?: RecordingHost,
) => {
  const findings = scanFixtureText(file.path, file.text, hostNames(host));
  return findings.length === 0
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `A recording is not redacted:\n${describeFindings(findings, directory)}`,
        ),
      );
};

/**
 * The files of an executor's fixtures: each scenario's text with its launches
 * named by key, and the launches file when any scenario launches a process.
 */
const executorFiles = (
  directory: string,
  executorId: string,
  texts: readonly ScenarioText[],
) => {
  const { launches, texts: named } = shareLaunches(texts);
  return [
    ...named.map(({ scenario, text }) => ({
      path: fixturePath(directory, executorId, scenario),
      text,
    })),
    ...(launches === ""
      ? []
      : [{ path: launchesPath(directory, executorId), text: launches }]),
  ];
};

/** Answers the files once the scan passes each one. */
const requireEachRedacted = (
  directory: string,
  files: readonly { readonly path: string; readonly text: string }[],
  host?: RecordingHost,
) =>
  Effect.as(
    Effect.forEach(files, (file) => requireRedacted(directory, file, host), {
      discard: true,
    }),
    files,
  );

/**
 * Records every scenario an executor has a fixture for, one at a time; a
 * recording the scan rejects never reaches the answer.
 */
export const recordExecutor = (
  directory: string,
  executorId: string,
  recorder: Recorder = {},
) =>
  Effect.forEach(recordedScenarios(executorId), (scenario) =>
    Effect.map(recordScenario(executorId, scenario, recorder), (text) => ({
      scenario: scenario.name,
      text,
    })),
  ).pipe(
    Effect.flatMap((texts) =>
      requireEachRedacted(
        directory,
        executorFiles(directory, executorId, texts),
        recorder.host,
      ),
    ),
  );

/**
 * Replays every committed fixture of a vendor executor, taking each launch
 * its adapter makes now in place of the committed one. Fails naming the
 * first scenario whose replay changes anything but a launch: that change
 * needs a new recording. Every file must pass the scan for `host`'s names.
 */
export const relaunchExecutor = (
  directory: string,
  executorId: string,
  host?: RecordingHost,
) =>
  Effect.forEach(recordedScenarios(executorId), (scenario) =>
    Effect.gen(function* () {
      const committed = yield* readFixture(
        directory,
        executorId,
        scenario.name,
      );
      const text = yield* relaunchScenario(executorId, scenario, committed);
      const before = withoutLaunches(committed);
      const after = withoutLaunches(text);
      if (before !== after)
        return yield* Effect.fail(
          unreplayed(`${executorId} ${scenario.name}`, before, after),
        );
      return { scenario: scenario.name, text };
    }),
  ).pipe(
    Effect.flatMap((texts) =>
      requireEachRedacted(
        directory,
        executorFiles(directory, executorId, texts),
        host,
      ),
    ),
  );

/** Fails naming the first executor that has no scenario to record. */
const requireRecordable = (executorIds: readonly string[]) => {
  const unsupported = executorIds.find(
    (id) => recordedScenarios(id).length === 0,
  );
  return unsupported === undefined
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${unsupported} executor has no scenario to record on this node.`,
        ),
      );
};

/** Writes each file once every one is ready, and answers their paths. */
const writeFiles = (
  files: readonly { readonly path: string; readonly text: string }[],
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      files,
      ({ path, text }) =>
        fileSystem
          .makeDirectory(dirname(path), { recursive: true })
          .pipe(Effect.andThen(fileSystem.writeFileString(path, text))),
      { discard: true },
    );
    return files.map(({ path }) => path);
  });

/** Writes the recordings of the named executors under `directory`; each must have a scenario to record. */
export const writeFixtures = (
  directory: string,
  executorIds: readonly string[],
  recorder: Recorder = {},
) =>
  Effect.gen(function* () {
    yield* requireRecordable(executorIds);
    const files = yield* Effect.forEach(executorIds, (id) =>
      recordExecutor(directory, id, recorder),
    );
    return yield* writeFiles(files.flat());
  });

/**
 * Rewrites the committed fixtures of the named executors with the launches
 * their adapters make now, as `relaunchExecutor` replays them. Writes nothing
 * unless every scenario replays; a second run changes nothing.
 */
export const writeLaunches = (
  directory: string,
  executorIds: readonly string[],
  host?: RecordingHost,
) =>
  Effect.forEach(executorIds, (id) =>
    relaunchExecutor(directory, id, host),
  ).pipe(Effect.flatMap((files) => writeFiles(files.flat())));
