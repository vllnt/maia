import { dirname } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  describeFindings,
  scanFixtureText,
} from "../../../../scripts/harness-fixture-scan.mjs";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  fixturePath,
  hostNames,
  recordedScenarios,
  type Recorder,
  type RecordingHost,
  recordScenario,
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
 * Records every scenario an executor has a fixture for, one at a time; a
 * recording the scan rejects never reaches the answer.
 */
export const recordExecutor = (
  directory: string,
  executorId: string,
  recorder: Recorder = {},
) =>
  Effect.forEach(recordedScenarios(executorId), (scenario) =>
    Effect.gen(function* () {
      const text = yield* recordScenario(executorId, scenario, recorder);
      const path = fixturePath(directory, executorId, scenario.name);
      const file = { path, text };
      yield* requireRedacted(directory, file, recorder.host);
      return file;
    }),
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

/** Writes the recordings of the named executors under `directory`; each must have a scenario to record. */
export const writeFixtures = (
  directory: string,
  executorIds: readonly string[],
  recorder: Recorder = {},
) =>
  Effect.gen(function* () {
    yield* requireRecordable(executorIds);
    const fileSystem = yield* FileSystem.FileSystem;
    const files = yield* Effect.forEach(executorIds, (id) =>
      recordExecutor(directory, id, recorder),
    );
    yield* Effect.forEach(
      files.flat(),
      ({ path, text }) =>
        fileSystem
          .makeDirectory(dirname(path), { recursive: true })
          .pipe(Effect.andThen(fileSystem.writeFileString(path, text))),
      { discard: true },
    );
    return files.flat().map(({ path }) => path);
  });
