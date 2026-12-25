import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeStorageIncompatibleError,
} from "../../../runtime/errors/index.js";
import { inspectDatabaseFile } from "../file/index.js";

/**
 * Refuses data this build cannot use before the writable open, so a newer,
 * diverged or unreadable database keeps its bytes, permissions, journal mode
 * and log: the check reads through its own connection that cannot write,
 * before `configureDatabase`, the backup, the permission change and the
 * instance's other first steps.
 */
export const requireCompatibleStorage = (
  databasePath: string,
  targetVersion: number,
) =>
  inspectDatabaseFile(databasePath, targetVersion).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.flatMap(({ schemaVersion, verdict }) => {
      if (verdict === "unreadable") {
        return Effect.fail(
          asNodeRuntimeError(
            undefined,
            "storage_corrupt",
            "The Maia database could not be read before opening it.",
          ),
        );
      }
      return verdict === "newer" || verdict === "diverged"
        ? Effect.fail(
            makeStorageIncompatibleError({
              databaseSchemaVersion: schemaVersion ?? 0,
              reason: verdict,
              supportedSchemaVersion: targetVersion,
            }),
          )
        : Effect.void;
    }),
  );
