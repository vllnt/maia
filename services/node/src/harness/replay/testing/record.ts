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
  observeScenario,
  type RecordingHost,
  REPLAYED_EXECUTORS,
} from "./fixture.js";
import { SCENARIOS } from "./scenarios.js";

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

/** Records every scenario of one executor; a recording the scan rejects never reaches the answer. */
export const recordExecutor = (
  directory: string,
  executorId: string,
  host?: RecordingHost,
) =>
  Effect.forEach(SCENARIOS, (scenario) =>
    Effect.gen(function* () {
      const lines = yield* observeScenario(executorId, scenario, host);
      const path = fixturePath(directory, executorId, scenario.name);
      const file = { path, text: `${lines.join("\n")}\n` };
      yield* requireRedacted(directory, file, host);
      return file;
    }),
  );

/** Writes the recordings of the named executors under `directory`, which must be replayable ones. */
export const writeFixtures = (
  directory: string,
  executorIds: readonly string[],
  host?: RecordingHost,
) =>
  Effect.gen(function* () {
    const unsupported = executorIds.find(
      (id) => !REPLAYED_EXECUTORS.includes(id),
    );
    if (unsupported !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${unsupported} executor has no recording adapter on this node.`,
        ),
      );
    const fileSystem = yield* FileSystem.FileSystem;
    const files = yield* Effect.forEach(executorIds, (id) =>
      recordExecutor(directory, id, host),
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
