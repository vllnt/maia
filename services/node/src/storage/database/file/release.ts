import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import { asNodeRuntimeError } from "../../../runtime/errors/index.js";

import { ensureOwnedRegularFile } from "./files.js";

export const releaseDatabase = (database: DatabaseSync, path: string) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "resource_cleanup_failed",
        "The Maia database could not be closed safely.",
      ),
    try: () => {
      try {
        database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        // A failed checkpoint must not keep this handle or its transaction open.
        // Preserve the error so the owner cannot infer successful cleanup.
        database.close();
      }
    },
  }).pipe(
    Effect.andThen(
      Effect.tryPromise({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "resource_cleanup_failed",
            "The Maia database permissions could not be finalized.",
          ),
        try: () => ensureOwnedRegularFile(path),
      }),
    ),
  );
