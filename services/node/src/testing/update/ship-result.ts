import { Config, Effect, FileSystem, Option } from "effect";

import type { UpdateReport } from "../../remote/update/index.js";

/**
 * The result of one canary reaching test Nodes through the update run: counts,
 * seconds, the commit and the install path of the update, so it holds no host
 * name, no file path and nothing a Session wrote. The upgrade suite writes it
 * when `MAIA_NODE_SHIP_RESULT` names a file, and `scripts/metrics/dx/dx.mjs
 * collect --ship-result` reads it. A result of the packed install, and no
 * other, fills metrics 1 and 5 of a canary report; metric 1 also needs the
 * timing file of the same canary (`--canary-timing`).
 */
export const SHIP_RESULT_SCHEMA = "maia.ship-result/v2";

/** The variable that names the file the upgrade suite writes its result to; unset, it writes none. */
export const SHIP_RESULT_VARIABLE = "MAIA_NODE_SHIP_RESULT";

/** What the suite saw of one Node's Session: `live` before the update, and `kept` by it. */
export type ShipSession = { readonly kept: boolean; readonly live: boolean };

/** The version a Node itself answered with over its bridge, and the process that answered. */
export type ShipBuild = {
  readonly instanceId: string;
  readonly version: string;
};

/** What holds for every packed result until the previous build comes from an earlier commit. */
export const SAME_COMMIT_LIMIT =
  "The previous build is the same commit packed as an earlier version: both builds hold the same code, so the run proves the install and what it keeps, not a change of code.";

/**
 * How the update reached the Nodes, a closed set. `packed-local-canary`: the
 * updater's own install step put the packed packages of the commit on each
 * Node, and `reported` holds what each Node answered before and after;
 * `after` is absent when the Node answered with neither version.
 * `in-process-restart`: the stand-in, a stop and start of the same code in
 * the test process, which installs nothing.
 */
export type ShipInstall =
  | {
      readonly canary: string;
      readonly limit: typeof SAME_COMMIT_LIMIT;
      readonly path: "packed-local-canary";
      readonly previous: string;
      readonly reported: readonly {
        readonly after?: ShipBuild;
        readonly before: ShipBuild;
        readonly node: string;
      }[];
    }
  | { readonly path: "in-process-restart" };

export type ShipRun = {
  /** False when a tracked file differs from the commit, so the build is not the commit's. */
  readonly clean: boolean;
  /** The commit of the build the Nodes run after the update. */
  readonly commit: string;
  readonly install: ShipInstall;
  /** The Nodes in the updater's config. */
  readonly nodes: number;
  readonly recordedAt: string;
  /** Every updater run of this canary, in order. */
  readonly reports: readonly UpdateReport[];
  /** `build`: the build of the commit the suite makes itself. `update`: from the start of the first updater run to the end of the last. */
  readonly seconds: { readonly build: number; readonly update: number };
  readonly sessions: readonly ShipSession[];
};

export type ShipResult = Omit<ShipRun, "reports" | "sessions"> & {
  readonly schema: typeof SHIP_RESULT_SCHEMA;
  readonly sessions: {
    readonly after: number;
    readonly before: number;
    readonly dropped: number;
  };
  readonly updates: {
    readonly failedOrRolledBack: number;
    readonly updated: number;
  };
};

/**
 * Counts a run. A Session live before the update that the update did not keep
 * counts as dropped. Each Node report with the outcome `failed` counts once:
 * the updater gives that outcome to an install that failed, an install that
 * rolled back and a rollback after a crash loop. A Node the updater holds back
 * afterwards (`held`) counted when it failed.
 */
export const shipResult = ({
  reports,
  sessions,
  ...run
}: ShipRun): ShipResult => {
  const outcomes = reports.flatMap(({ nodes }) =>
    nodes.map(({ outcome }) => outcome),
  );
  const count = (wanted: string) =>
    outcomes.filter((outcome) => outcome === wanted).length;
  const before = sessions.filter(({ live }) => live).length;
  const after = sessions.filter(({ kept, live }) => live && kept).length;
  return {
    ...run,
    schema: SHIP_RESULT_SCHEMA,
    sessions: { after, before, dropped: before - after },
    updates: { failedOrRolledBack: count("failed"), updated: count("updated") },
  };
};

/** Writes the result as JSON to `path`. */
export const writeShipResult = (path: string, result: ShipResult) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.writeFileString(
      path,
      `${JSON.stringify(result, undefined, 2)}\n`,
    ),
  );

const shipResultPath = Config.option(Config.String(SHIP_RESULT_VARIABLE));

/**
 * Removes the file `MAIA_NODE_SHIP_RESULT` names before a run, so a run that
 * ends without a result leaves no earlier run's file for a reader to take as
 * that run's.
 */
export const clearShipResult = Effect.gen(function* () {
  const path = yield* shipResultPath;
  if (Option.isSome(path)) {
    yield* FileSystem.FileSystem.use((fileSystem) =>
      fileSystem.remove(path.value, { force: true }),
    );
  }
});

/** Writes the result to the file `MAIA_NODE_SHIP_RESULT` names and gives that path; unset, it writes nothing. */
export const recordShipResult = (result: ShipResult) =>
  Effect.gen(function* () {
    const path = yield* shipResultPath;
    if (Option.isSome(path)) yield* writeShipResult(path.value, result);
    return Option.getOrUndefined(path);
  });
