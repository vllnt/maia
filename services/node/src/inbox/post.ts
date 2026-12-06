import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  INBOX_AGGREGATE_TYPE,
  INBOX_POST_LIMIT_ERROR_CODE,
  type InboxPostParameters,
  MAX_OPEN_MUST_READ_PER_SESSION,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  countUnreadMustRead,
  INBOX_PERSON_PRINCIPAL,
  inboxItemIdOf,
  postInboxItem,
} from "./store.js";

/** The journal stream of one post, apart from the item it makes. */
const MUST_READ_AGGREGATE_TYPE = "inbox_must_read";

/** A post one Session makes, as the Session. */
export type InboxPostWrite = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: InboxPostParameters;
  readonly sessionId: string;
};

/**
 * The journal command of a post. Its digest binds the title and the text, so
 * a command ID cannot post another text; the text stays out of the journal.
 */
const postCommand = (
  actorId: string,
  { commandId, markdown, title }: InboxPostParameters,
) => ({
  actorId,
  commandId,
  method: "inbox.post",
  requestDigest: createHash("sha256")
    .update(JSON.stringify(["inbox.post", title, markdown]))
    .digest("hex"),
});

/** The item a post makes: its Session, its title and its text, for the Node's one person. */
const postingOf = (
  { commandId, markdown, title }: InboxPostParameters,
  sessionId: string,
) =>
  ({
    kind: "must_read",
    markdown,
    principalId: INBOX_PERSON_PRINCIPAL,
    requestId: commandId,
    sessionId,
    title,
  }) as const;

/** A Session with its limit of unread items takes no more. */
const requireRoomToPost = (database: DatabaseSync, sessionId: string) => {
  if (
    countUnreadMustRead(database, sessionId) >= MAX_OPEN_MUST_READ_PER_SESSION
  )
    throw makeNodeRuntimeError(
      INBOX_POST_LIMIT_ERROR_CODE,
      `The Session already has ${String(MAX_OPEN_MUST_READ_PER_SESSION)} must-read items its person has not read.`,
    );
};

/**
 * Posts one must-read item with one receipt that names it, and replays that
 * receipt for a retry with the same command ID. A Session with its limit of
 * unread items gets a refusal and no item. The event names the item and the
 * Session; the title and the text stay in the item alone.
 */
export const commitInboxPost = (
  database: DatabaseSync,
  { actorId, now, parameters, sessionId }: InboxPostWrite,
): { readonly itemId: string; readonly persisted: PersistedCommandResult } => {
  const command = postCommand(actorId, parameters);
  const posting = postingOf(parameters, sessionId);
  const itemId = inboxItemIdOf(posting);
  const replayed = findPersistedCommand(database, command);
  if (replayed !== undefined) return { itemId, persisted: replayed };
  requireRoomToPost(database, sessionId);
  const persisted = commitCommandWithMutation({
    database,
    input: {
      ...command,
      aggregateId: itemId,
      aggregateType: MUST_READ_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ itemId, sessionId }),
      eventType: "inbox.must-read.posted",
      expectedRevision: 0n,
      resultJson: JSON.stringify({ itemId }),
      targetId: itemId,
      targetType: INBOX_AGGREGATE_TYPE,
    },
    mutate: () => {
      postInboxItem(database, posting, now);
    },
    recordedAt: now,
  });
  return { itemId, persisted };
};
