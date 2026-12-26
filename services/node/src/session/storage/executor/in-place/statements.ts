import { Schema } from "effect";

import type { Db, SqlValue } from "./contract.js";

export const AGGREGATE = "session" as const;

export const S = Schema.String;

export const dAct = Schema.decodeUnknownSync(
  Schema.Struct({ cid: S, model: Schema.NullOr(S), status: S, wd: S }),
);

export const q1 = (db: Db, sql: string, ...values: SqlValue[]) =>
  db.prepare(sql).get(...values);

export const exec = (db: Db, sql: string, values: readonly SqlValue[]) =>
  db.prepare(sql).run(...values);

export const readAct = (db: Db, id: string) => {
  const row = q1(
    db,
    "SELECT command_id cid, status, working_directory wd, model FROM session_runtime_activations WHERE session_id=?",
    id,
  );
  return row ? dAct(row) : undefined;
};

export const SQL_FENCE_A =
  "UPDATE session_runtime_activations SET status='stopped', updated_at=max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds')) WHERE session_id=?";
