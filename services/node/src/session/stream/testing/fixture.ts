import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_STREAM_SCHEMA_VERSION,
  type SessionStreamRecord,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { makeSessionStreamDatabaseOperations } from "../database-operations.js";

/** A Session row the attach operation can find, in the seeded test Workspace. */
export const seedStreamSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(sessionId, sessionTestRecordedAt, sessionTestRecordedAt);
};

/** Real SQLite with every migration and the stream's store over it. */
export const makeStreamTestStore = (sessionIds: readonly string[] = []) => {
  const database = makeSessionTestDatabase();
  sessionIds.forEach((sessionId) => {
    seedStreamSession(database, sessionId);
  });
  const store = makeSessionStreamDatabaseOperations(
    database,
    Effect.runSync(Semaphore.make(1)),
  );
  return { database, store };
};

type Envelope =
  "epoch" | "recordedAt" | "schemaVersion" | "sequence" | "sessionId";
type RecordFields = SessionStreamRecord extends infer TRecord
  ? TRecord extends SessionStreamRecord
    ? Omit<TRecord, Envelope>
    : never
  : never;

/** A durable record of the test Session, as the store keeps it. */
export const streamRecord = (
  sequence: number,
  fields: RecordFields,
  input: { readonly epoch?: string; readonly sessionId?: string } = {},
): SessionStreamRecord => ({
  ...fields,
  epoch: input.epoch ?? "instance_old",
  recordedAt: sessionTestRecordedAt,
  schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
  sequence,
  sessionId: input.sessionId ?? "session_stream",
});
