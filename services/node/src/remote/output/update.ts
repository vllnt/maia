import { Effect, type FileSystem } from "effect";

import {
  migrateUpdaterFiles,
  pauseFilesOf,
  RemoteInstallError,
} from "../install/index.js";
import {
  clearRepair,
  liveOperations,
  type LivePlatform,
  lockPathOf,
  readUpdaterConfig,
  runUpdate,
  stateFileOf,
  type UpdaterConfig,
  type UpdateReport,
  updaterProfileOf,
  withUpdateLock,
} from "../update/index.js";

import { EXIT_FAILED, EXIT_OK, EXIT_TEMPORARY, type Reply } from "./reply.js";

const updateLines = (report: UpdateReport): string => {
  if (report.paused)
    return "Updates are paused on this machine; nothing was checked.\n";
  const nodes = report.nodes.map(
    ({ detail, name, outcome }) =>
      `  ${name}: ${outcome}${detail === undefined ? "" : ` (${detail})`}`,
  );
  const web =
    report.web === undefined
      ? []
      : [
          `  web: ${report.web.outcome}${report.web.detail === undefined ? "" : ` (${report.web.detail})`}`,
        ];
  const header =
    report.target === undefined
      ? "Updates are held until an open repair is closed:"
      : `Channel release ${report.target}:`;
  return [header, ...nodes, ...web, ""].join("\n");
};

/**
 * The exit code of one updater tick: 70 when a Node failed, 75 when a Node was
 * busy and nothing failed, else 0. The packaged unit treats 75 as success, so
 * the timer tries again on its next tick.
 */
export const updateExitCode = (report: UpdateReport): number => {
  if (report.nodes.some(({ outcome }) => outcome === "failed")) {
    return EXIT_FAILED;
  }
  return report.nodes.some(({ outcome }) => outcome === "busy")
    ? EXIT_TEMPORARY
    : EXIT_OK;
};

/** `remote update --repaired`: closes one Node's open repair and says what it closed. */
const repairedReply = (
  config: UpdaterConfig,
  stateFile: string,
  name: string,
) =>
  Effect.gen(function* () {
    const node = config.nodes.find((candidate) => candidate.name === name);
    if (node === undefined) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: `The updater config has no Node ${name}.`,
        }),
      );
    }
    const repair = yield* withUpdateLock(
      lockPathOf(stateFile),
      clearRepair(stateFile, node),
    );
    return {
      code: EXIT_OK,
      human: `Closed the repair of ${name}: ${repair}\nUpdates go on at the next tick.\n`,
      result: { command: "remote.update", repair, repaired: name },
    };
  });

/** `remote update`: its config, the profile whose updater files it uses, and the repair it closes. */
type UpdateCommand = {
  readonly config: string;
  readonly profile?: string;
  readonly repaired?: string;
};

/**
 * `remote update`: one tick of the updater. It exits 70 when a Node failed and
 * 75 when a Node was busy; waiting, paused and already-current Nodes exit 0.
 * The timer tries again on its next tick.
 */
export const updateReply = (
  command: UpdateCommand,
  operationsFor: typeof liveOperations = liveOperations,
): Effect.Effect<
  Reply,
  RemoteInstallError,
  FileSystem.FileSystem | LivePlatform
> =>
  Effect.gen(function* () {
    const config = yield* readUpdaterConfig(command.config);
    const profile = yield* updaterProfileOf(config, command.profile);
    yield* migrateUpdaterFiles(profile);
    const stateFile = yield* stateFileOf(profile);
    if (command.repaired !== undefined) {
      return yield* repairedReply(config, stateFile, command.repaired);
    }
    const operations = yield* operationsFor(config, command.config, {
      pauseFiles: yield* pauseFilesOf(profile),
    });
    const report = yield* withUpdateLock(
      lockPathOf(stateFile),
      runUpdate({ config, operations, stateFile }),
    );
    return {
      code: updateExitCode(report),
      human: updateLines(report),
      result: { command: "remote.update", ...report },
    };
  });
