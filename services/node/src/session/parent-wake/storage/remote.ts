import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { recordRemoteChildWake, type RemoteChildWakeEvent } from "./storage.js";

const watchRowSchema = Schema.Struct({
  childSessionId: Schema.String,
  cursor: Schema.String,
  node: Schema.String,
  parentSessionId: Schema.String,
});
const decodeWatchRow = Schema.decodeUnknownSync(watchRowSchema);

/**
 * A child on another Node whose parent here takes its wakes, and the last
 * event of it this Node read.
 */
export type RemoteChildWatch = typeof watchRowSchema.Type;

/**
 * Every linked child on another Node whose parent opted in to its wakes and
 * is not archived. An orphaned child's Node did not answer a cancel; this
 * Node reads it no more.
 */
export const listRemoteChildWatches = (
  database: DatabaseSync,
): readonly RemoteChildWatch[] =>
  database
    .prepare(
      `SELECT r.child_session_id AS childSessionId, r.wake_cursor AS cursor,
        r.node, r.parent_session_id AS parentSessionId
      FROM session_remote_children r
      JOIN sessions p ON p.session_id = r.parent_session_id
      WHERE r.state = 'linked' AND p.wake_on_child_settle = 1
        AND p.archived_at IS NULL
      ORDER BY r.linked_at, r.child_session_id`,
    )
    .all()
    .map((row) => decodeWatchRow(row));

/**
 * Records the wakes one read of a child on another Node found and moves its
 * cursor past the events read, in one transaction the caller opens, so a
 * restart reads no event twice and skips none. A cursor never moves back.
 */
export const recordRemoteChildRead = (
  database: DatabaseSync,
  input: {
    readonly cursor: string;
    readonly events: readonly RemoteChildWakeEvent[];
    readonly recordedAt: string;
    readonly watch: RemoteChildWatch;
  },
): void => {
  const { childSessionId, node, parentSessionId } = input.watch;
  input.events.forEach((event) => {
    recordRemoteChildWake(database, {
      ...event,
      childNode: node,
      childSessionId,
      parentSessionId,
      recordedAt: input.recordedAt,
    });
  });
  database
    .prepare(
      `UPDATE session_remote_children SET wake_cursor = ?
      WHERE child_session_id = ? AND CAST(wake_cursor AS INTEGER) < CAST(? AS INTEGER)`,
    )
    .run(input.cursor, childSessionId, input.cursor);
};
