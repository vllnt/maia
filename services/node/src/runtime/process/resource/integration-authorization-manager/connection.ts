import { DatabaseSync } from "node:sqlite";

import { Effect, Option, Ref, type Semaphore } from "effect";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../storage/schema/index.js";
import type { TurnAdmission } from "../../../admission/index.js";
import type { NodeRuntimeError } from "../../../errors/index.js";

import { nowIso } from "./commands.js";
import { launchLocallyFenced, storageFailure } from "./errors.js";

/** The raw connection, named here once so that no other file of this scope imports `node:sqlite`. */
export type AuthorizationDatabase = DatabaseSync;

export type AuthorizationManagerRuntime = {
  readonly connection: Ref.Ref<HeldConnection>;
  readonly databasePath: string;
  readonly lifecycleFence: Ref.Ref<boolean>;
  readonly probeTurns: TurnAdmission;
  readonly semaphore: Semaphore.Semaphore;
};

const openAuthorizationDatabase = (
  databasePath: string,
): Effect.Effect<DatabaseSync, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      storageFailure(
        error,
        "Failed to open integration authorization storage.",
      ),
    try: () => {
      const database = new DatabaseSync(databasePath);
      configureDatabase(database);
      database.exec("PRAGMA busy_timeout = 2000;");
      applyMigrations(database, LATEST_SCHEMA_VERSION, nowIso());
      return database;
    },
  });

const closeAuthorizationDatabase = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.close();
  }).pipe(Effect.result, Effect.asVoid);

/**
 * The connection the manager keeps between operations. Opening one checks the
 * schema, and its first write syncs the log and its folder, all on the Node's
 * event loop; a launch, a probe and each settlement would pay that again. The
 * manager keeps the connection its last operation used while its scope is
 * open. The scope closes it under the operations' permit, so never under a
 * running operation; `kept` is then false and an operation after that, such
 * as a tree settling during shutdown, opens and closes its own.
 */
export type HeldConnection = {
  readonly database: Option.Option<DatabaseSync>;
  readonly kept: boolean;
};

/** Open and outside a transaction, as one a failed rollback would leave it. */
const reusable = (database: DatabaseSync): boolean =>
  database.isOpen && !database.isTransaction;

export const releaseHeldConnection = (connection: Ref.Ref<HeldConnection>) =>
  Ref.getAndSet(connection, { database: Option.none(), kept: false }).pipe(
    Effect.flatMap(({ database }) =>
      Option.match(database, {
        onNone: () => Effect.void,
        onSome: closeAuthorizationDatabase,
      }),
    ),
  );

/** Runs `use` alone on the kept connection, opening one when the manager keeps none. */
export const withSerializedDatabase = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  runtime.semaphore.withPermit(
    Effect.flatMap(Ref.get(runtime.connection), ({ database, kept }) =>
      Effect.acquireUseRelease(
        Option.match(database, {
          onNone: () => openAuthorizationDatabase(runtime.databasePath),
          onSome: Effect.succeed,
        }),
        use,
        (used) =>
          kept && reusable(used)
            ? Ref.set(runtime.connection, {
                database: Option.some(used),
                kept,
              })
            : Ref.set(runtime.connection, {
                database: Option.none(),
                kept,
              }).pipe(Effect.andThen(closeAuthorizationDatabase(used))),
      ),
    ),
  );

export const requireLocalFenceOpen = (
  runtime: AuthorizationManagerRuntime,
): Effect.Effect<void, NodeRuntimeError> =>
  Ref.get(runtime.lifecycleFence).pipe(
    Effect.flatMap((fenced) =>
      fenced ? Effect.fail(launchLocallyFenced()) : Effect.void,
    ),
  );

const isDurableLifecycleFailure = (error: NodeRuntimeError): boolean =>
  error.code === "resource_not_found" ||
  error.code === "storage_conflict" ||
  error.code === "storage_corrupt" ||
  error.code === "storage_failed";

const engageLocalFence = (
  runtime: AuthorizationManagerRuntime,
): Effect.Effect<void> => Ref.set(runtime.lifecycleFence, true);

export const runLifecycleOperation = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  withSerializedDatabase(runtime, use).pipe(
    Effect.catch((error) =>
      isDurableLifecycleFailure(error)
        ? engageLocalFence(runtime).pipe(Effect.andThen(Effect.fail(error)))
        : Effect.fail(error),
    ),
  );
