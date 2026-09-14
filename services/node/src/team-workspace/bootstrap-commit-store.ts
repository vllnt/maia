import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import { Clock, Context, Effect, Layer, Schema } from "effect";

import {
  type BootstrapCommitRecord,
  decodeCommitRecord,
  decodePrepared,
  identitySnapshot,
  validPrepared,
} from "./bootstrap-commit-schema.js";

/** Staged DDL: absent from live Node migrations/composition.
 * Apply once in the existing migration transaction, never as repair-on-open.
 * Revision zero is an explicit row, not an inference from missing ownership data.
 */
export const bootstrapCommitMigrationSql = `
CREATE TABLE internal_bootstrap_aggregate (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision IN (0, 1)),
  snapshot_json TEXT CHECK (snapshot_json IS NULL OR json_valid(snapshot_json)),
  CHECK ((revision = 0 AND snapshot_json IS NULL) OR
         (revision = 1 AND snapshot_json IS NOT NULL))
) STRICT;
INSERT INTO internal_bootstrap_aggregate VALUES (1, 0, NULL);
`;
export class BootstrapCommitError extends Error {
  readonly _tag = "BootstrapCommitError";
  constructor(
    readonly code:
      | "bootstrap_already_completed"
      | "bootstrap_binding_mismatch"
      | "bootstrap_integrity_failed"
      | "bootstrap_preview_expired"
      | "idempotency_conflict"
      | "storage_failed",
  ) {
    super(`Internal bootstrap commit rejected: ${code}.`);
  }
}
const fail = (code: BootstrapCommitError["code"]): never => {
  throw new BootstrapCommitError(code);
};
const rowSchema = Schema.Struct({
  revision: Schema.Literals([0, 1]),
  snapshotJson: Schema.NullOr(Schema.String),
});
const decodeRow = Schema.decodeUnknownSync(rowSchema, {
  onExcessProperty: "error",
  reportInput: false,
});
export type BootstrapCommitInput = {
  /** Explicit trusted policy input; this store issues no credential. */
  readonly deviceExpiresAt: string;
  readonly expectedNodeEpoch: string;
  readonly prepared: unknown;
  readonly profileOwnerBinding: string;
};
export class BootstrapCommitStore extends Context.Service<
  BootstrapCommitStore,
  {
    readonly commit: (input: BootstrapCommitInput) => Effect.Effect<
      {
        readonly delivery: "duplicate" | "new";
        readonly record: BootstrapCommitRecord;
      },
      BootstrapCommitError
    >;
    readonly readOwnership: Effect.Effect<
      "inconsistent" | "owned" | "unowned",
      BootstrapCommitError
    >;
  }
>()("@maiaos/node/team-workspace/BootstrapCommitStore") {
  /** Borrow the existing Node-owned connection; never open/close another database.
   * INTERNAL: prepared data is not proof. Future trusted Node composition MUST
   * hold the SAME exclusive profile-ownership critical section from OS/profile and
   * confirmation revalidation through this call's completion. The epoch and owner
   * binding must come from that revalidation, not a transport request. This layer
   * supplies no authorization, migration, receipt, event, or public apply handler.
   */
  static readonly layer = (database: DatabaseSync) =>
    Layer.succeed(BootstrapCommitStore, {
      commit: (input) =>
        Effect.gen(function* () {
          const clock = yield* Clock.Clock;
          return yield* Effect.try({
            catch: (error) =>
              error instanceof BootstrapCommitError
                ? error
                : new BootstrapCommitError("storage_failed"),
            try: () => commit(database, input, clock),
          });
        }),
      readOwnership: Effect.try({
        catch: () => new BootstrapCommitError("storage_failed"),
        try: () => readOwnership(database),
      }),
    });
}
const readOwnership = (database: DatabaseSync) => {
  // Query failure (including absent staged DDL) is unavailable, not unowned.
  const rows = database
    .prepare(
      "SELECT revision, snapshot_json AS snapshotJson FROM internal_bootstrap_aggregate LIMIT 2",
    )
    .all();
  try {
    if (rows.length !== 1) return "inconsistent" as const;
    const row = decodeRow(rows[0]);
    if (row.revision === 0)
      return row.snapshotJson === null
        ? ("unowned" as const)
        : ("inconsistent" as const);
    decodeCommitRecord(JSON.parse(row.snapshotJson ?? "null"));
    return "owned" as const;
  } catch {
    return "inconsistent" as const;
  }
};
const decode = <TValue>(run: () => TValue): TValue => {
  try {
    return run();
  } catch {
    return fail("bootstrap_integrity_failed");
  }
};
const commit = (
  database: DatabaseSync,
  input: BootstrapCommitInput,
  clock: Clock.Clock,
) => {
  const prepared = decode(() => decodePrepared(input.prepared));
  if (!validPrepared(prepared)) return fail("bootstrap_binding_mismatch");
  // Synchronous BEGIN IMMEDIATE serializes revision-zero contenders across connections.
  // Sample the injected Effect clock after lock acquisition too: lock waits cannot
  // extend preview lifetime. No yield occurs inside the synchronous transaction.
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = commitLocked(
      database,
      { ...input, prepared },
      clock.currentTimeMillisUnsafe(),
    );
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};
const commitLocked = (
  database: DatabaseSync,
  input: BootstrapCommitInput & {
    readonly prepared: ReturnType<typeof decodePrepared>;
  },
  now: number,
) => {
  const rows = database
    .prepare(
      "SELECT revision, snapshot_json AS snapshotJson FROM internal_bootstrap_aggregate",
    )
    .all();
  if (rows.length !== 1) return fail("bootstrap_integrity_failed");
  const row = decode(() => decodeRow(rows[0]));
  if (row.revision === 1) return replay(input, row.snapshotJson);
  if (row.snapshotJson !== null) return fail("bootstrap_integrity_failed");
  return writeInitial(database, input, now);
};
const replay = (
  input: BootstrapCommitInput & {
    readonly prepared: ReturnType<typeof decodePrepared>;
  },
  json: null | string,
) => {
  const { deviceExpiresAt, prepared, profileOwnerBinding } = input;
  const record = decode(() => decodeCommitRecord(JSON.parse(json ?? "null")));
  if (record.profileOwnerBinding !== profileOwnerBinding)
    return fail("bootstrap_binding_mismatch");
  if (record.prepared.intent.commandId !== prepared.intent.commandId)
    return fail("bootstrap_already_completed");
  if (record.prepared.intent.inputDigest !== prepared.intent.inputDigest)
    return fail("idempotency_conflict");
  if (
    !isDeepStrictEqual(record.prepared, prepared) ||
    record.identity.device.expiresAt !== deviceExpiresAt
  )
    return fail("bootstrap_binding_mismatch");
  return { delivery: "duplicate" as const, record };
};
const writeInitial = (
  database: DatabaseSync,
  input: BootstrapCommitInput & {
    readonly prepared: ReturnType<typeof decodePrepared>;
  },
  now: number,
) => {
  const { expectedNodeEpoch, prepared } = input;
  if (prepared.preview.nodeEpoch !== expectedNodeEpoch)
    return fail("bootstrap_binding_mismatch");
  if (
    now < Date.parse(prepared.preview.issuedAt) ||
    now >= Date.parse(prepared.preview.expiresAt)
  )
    return fail("bootstrap_preview_expired");
  const record = initialRecord(input, now);
  const changed = database
    .prepare(
      `UPDATE internal_bootstrap_aggregate
    SET revision = 1, snapshot_json = ? WHERE singleton = 1 AND revision = 0 AND snapshot_json IS NULL`,
    )
    .run(JSON.stringify(record));
  if (changed.changes !== 1) return fail("bootstrap_integrity_failed");
  return { delivery: "new" as const, record };
};
const initialRecord = (
  input: BootstrapCommitInput & {
    readonly prepared: ReturnType<typeof decodePrepared>;
  },
  now: number,
) =>
  decode(() =>
    decodeCommitRecord({
      bootstrapRevision: "1",
      committedAt: new Date(now).toISOString(),
      identity: identitySnapshot(input.prepared, input.deviceExpiresAt),
      kind: "internal-bootstrap-commit",
      prepared: input.prepared,
      profileOwnerBinding: input.profileOwnerBinding,
      schemaVersion: 1,
    }),
  );
