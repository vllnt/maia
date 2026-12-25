import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  configureDatabase,
  readPragmaNumber,
  verifyIntegrity,
} from "../../schema/index.js";

/** The one name of the database handle; the other files of this scope and the Node import it. */
export type SqliteDatabase = DatabaseSync;

type NodeSqliteRuntime = readonly [database: typeof DatabaseSync];

export const loadSqliteModule = Effect.tryPromise({
  catch: (error) =>
    asNodeRuntimeError(
      error,
      "storage_corrupt",
      "The Maia database runtime could not be loaded.",
    ),
  try: () => import("node:sqlite"),
}).pipe(
  Effect.map((sqlite) => [sqlite.DatabaseSync] satisfies NodeSqliteRuntime),
);

export const makeOpenDatabase =
  (load: Effect.Effect<NodeSqliteRuntime, NodeRuntimeError>) =>
  (path: string) =>
    load.pipe(
      Effect.flatMap(([databaseConstructor]) =>
        Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_corrupt",
              "The Maia database could not be opened.",
            ),
          try: () =>
            new databaseConstructor(path, {
              allowExtension: false,
              enableDoubleQuotedStringLiterals: false,
              enableForeignKeyConstraints: true,
            }),
        }),
      ),
    );

export const configureAndInspect = (database: DatabaseSync) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The Maia database could not be configured or inspected.",
      ),
    try: () => {
      configureDatabase(database);
      verifyIntegrity(database);
      return readPragmaNumber(database, "PRAGMA user_version");
    },
  });
