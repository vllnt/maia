import { Effect, type FileSystem } from "effect";

import { type NodeRuntimeError, ProfilePaths } from "../../runtime/index.js";
import { inspectDatabaseFile } from "../../storage/database/index.js";
import {
  LATEST_SCHEMA_VERSION,
  type StorageCompatibility,
  type StorageVerdict,
} from "../../storage/schema/index.js";

const STATE_CHECK_SCHEMA = "maia.state-check/v1";

export type NodeStateCheckResult = {
  readonly command: "state.check";
  readonly profiles: readonly {
    readonly database: {
      readonly present: boolean;
      /** The schema number found; missing when there is no database or SQLite fails to read it. */
      readonly schemaVersion?: number;
      readonly verdict: StorageVerdict;
    };
    readonly profile: string;
  }[];
  readonly reads: { readonly schemaVersion: number };
  readonly schema: typeof STATE_CHECK_SCHEMA;
  /**
   * Declares that this build checks its own start: from an installed tree it
   * runs as the selected version for the profile the home serves, and stops
   * otherwise. `release use` refuses a build that lacks this declaration.
   */
  readonly startGuard: true;
  readonly version: string;
};

export type StateCheckOptions = {
  readonly profile: string;
  readonly runtimeRootOverride?: string;
  readonly version: string;
};

const resultFor = (
  options: StateCheckOptions,
  { schemaVersion, verdict }: StorageCompatibility,
): NodeStateCheckResult => ({
  command: "state.check",
  profiles: [
    {
      database: {
        present: verdict !== "absent",
        ...(schemaVersion === undefined ? {} : { schemaVersion }),
        verdict,
      },
      profile: options.profile,
    },
  ],
  reads: { schemaVersion: LATEST_SCHEMA_VERSION },
  schema: STATE_CHECK_SCHEMA,
  startGuard: true,
  version: options.version,
});

/**
 * Tells whether this build can read a profile's data from reads alone: it
 * creates no directory, takes no instance lock and changes no database byte.
 * The file system it reads through is the caller's to provide.
 */
export const checkState = (
  options: StateCheckOptions,
): Effect.Effect<
  NodeStateCheckResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths;
    const databasePath = yield* paths.locateDatabase({
      profile: options.profile,
      ...(options.runtimeRootOverride === undefined
        ? {}
        : { runtimeRootOverride: options.runtimeRootOverride }),
    });
    return resultFor(options, yield* inspectDatabaseFile(databasePath));
  }).pipe(Effect.provide(ProfilePaths.layer));
