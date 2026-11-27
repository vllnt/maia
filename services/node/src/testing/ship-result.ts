import { FileSystem } from "effect";

import type { UpdateReport } from "../remote/update/index.js";

/**
 * The result of one canary reaching test Nodes through the update run: counts,
 * seconds and the commit alone, so it holds no host name, no path and nothing
 * a Session wrote. The upgrade suite writes it when `MAIA_NODE_SHIP_RESULT`
 * names a file, and `scripts/metrics/dx/dx.mjs collect --ship-result` turns it
 * into metric 5 of a DX report; metric 1 also needs the timed runs of the
 * local-canary path (`--canary-seconds`).
 */
export const SHIP_RESULT_SCHEMA = "maia.ship-result/v1";

/** The variable that names the file the upgrade suite writes its result to; unset, it writes none. */
export const SHIP_RESULT_VARIABLE = "MAIA_NODE_SHIP_RESULT";

/** What the suite saw of one Node's Session: `live` before the update, and `kept` by it. */
export type ShipSession = { readonly kept: boolean; readonly live: boolean };

export type ShipRun = {
  /** False when a tracked file differs from the commit, so the build is not the commit's. */
  readonly clean: boolean;
  /** The commit of the build the Nodes run after the update. */
  readonly commit: string;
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
