import { Schema } from "effect";

import { type InboxPosting, present } from "./items.js";

/** An empty text binds as the column's NULL. */
const INSERT_ITEM = `INSERT OR IGNORE INTO inbox_items(
    item_id, principal_id, kind, state, approval_id, session_id, turn_id,
    secret_name, created_at, updated_at
  ) VALUES (?, ?, ?, 'open', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?)`;

/**
 * A must-read item's statement: it alone names the title and text
 * columns (v138), so the other kinds' inserts keep to the columns they need.
 */
const INSERT_MUST_READ = `INSERT OR IGNORE INTO inbox_items(
    item_id, principal_id, kind, state, session_id, title, markdown,
    created_at, updated_at
  ) VALUES (?, ?, 'must_read', 'open', ?, ?, ?, ?, ?)`;

/** The event of a new item: the IDs of its source, no title and no text. */
export const postedPayload = ({
  approvalId,
  kind,
  principalId,
  proposedBy,
  secretName,
  sessionId,
  turnId,
}: InboxPosting): string =>
  JSON.stringify(
    present({
      approvalId,
      kind,
      principalId,
      proposedBy,
      secretName,
      sessionId,
      turnId,
    }),
  );

/** The statement and values that store `posting`, without its ID and times. */
export const insertOf = ({
  approvalId,
  kind,
  markdown,
  principalId,
  secretName,
  sessionId,
  title,
  turnId,
}: InboxPosting): readonly [string, readonly string[]] =>
  kind === "must_read"
    ? [
        INSERT_MUST_READ,
        [principalId, sessionId ?? "", title ?? "", markdown ?? ""],
      ]
    : [
        INSERT_ITEM,
        [
          principalId,
          kind,
          approvalId ?? "",
          sessionId ?? "",
          turnId ?? "",
          secretName ?? "",
        ],
      ];

export const newestGoalDriftSchema = Schema.Struct({
  state: Schema.String,
  updatedAt: Schema.String,
});

/** One principal's ask for one item, at the time of the ask. */
export type InboxLookup = {
  readonly itemId: string;
  readonly now: string;
  readonly principalId: string;
};
