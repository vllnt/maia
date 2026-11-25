import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  INBOX_AGGREGATE_TYPE,
  SECRET_AGGREGATE_TYPE,
  type SecretRequestParameters,
  type SecretSetConfirmParameters,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  countOpenSecretRequests,
  INBOX_PERSON_PRINCIPAL,
  inboxItemIdOf,
  postInboxItem,
  settleInboxItemsOfSecret,
} from "../inbox/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

/** Secret requests one Session may have waiting for a person at once. */
export const MAX_OPEN_SECRET_REQUESTS_PER_SESSION = 16;

/** The journal stream of one request, apart from the card it posts. */
const SECRET_REQUEST_AGGREGATE_TYPE = "secret_request";

const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const requestResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ itemId: Schema.String, name: Schema.String }),
  ),
);

/**
 * The revision of a secret's journal stream: `0` means no one has set a value
 * and `1` means a person has.
 */
export const readSecretRevision = (
  database: DatabaseSync,
  name: string,
): string =>
  getAggregateRevision(database, {
    aggregateId: name,
    aggregateType: SECRET_AGGREGATE_TYPE,
  }) ?? "0";

/** The refusal for a name that already holds a value. */
export const secretAlreadySet = (name: string) =>
  makeNodeRuntimeError(
    "secret_already_set",
    `A secret named ${name} already holds a value on this Node, and this Node does not replace one.`,
  );

/** A request one Session makes, as the Session. */
export type SecretRequestWrite = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: SecretRequestParameters;
  readonly sessionId: string;
};

/** The card a request posted, and the receipt that names it. */
export type SecretRequestCommit = {
  readonly itemId: string;
  readonly persisted: PersistedCommandResult;
};

/** The journal command of a request: its digest binds the name, so a command ID cannot ask for another secret. */
const requestCommand = (
  actorId: string,
  { commandId, name }: SecretRequestParameters,
) => ({
  actorId,
  commandId,
  method: "secret.request",
  requestDigest: hash(["secret.request", name]),
});

/** A name that holds a value takes no request, and a Session past its limit takes no more. */
const requireRoomToAsk = (
  database: DatabaseSync,
  name: string,
  sessionId: string,
): void => {
  if (readSecretRevision(database, name) !== "0") throw secretAlreadySet(name);
  if (
    countOpenSecretRequests(database, sessionId) >=
    MAX_OPEN_SECRET_REQUESTS_PER_SESSION
  )
    throw makeNodeRuntimeError(
      "secret_request_limit",
      `The Session already has ${String(MAX_OPEN_SECRET_REQUESTS_PER_SESSION)} secret requests waiting for a person.`,
    );
};

/** The card a request posts: it holds the secret's name and the Session, and no text. */
const requestPosting = (
  { commandId, name }: SecretRequestParameters,
  sessionId: string,
) =>
  ({
    kind: "secret_request",
    principalId: INBOX_PERSON_PRINCIPAL,
    requestId: commandId,
    secretName: name,
    sessionId,
  }) as const;

/** The card and the receipt of a request, in one commit: the event names the card, the name and the Session. */
const postRequest = (
  database: DatabaseSync,
  { actorId, now, parameters, sessionId }: SecretRequestWrite,
): SecretRequestCommit => {
  const { name } = parameters;
  const posting = requestPosting(parameters, sessionId);
  const itemId = inboxItemIdOf(posting);
  const persisted = commitCommandWithMutation({
    database,
    input: {
      ...requestCommand(actorId, parameters),
      aggregateId: itemId,
      aggregateType: SECRET_REQUEST_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ itemId, name, sessionId }),
      eventType: "secret.requested",
      expectedRevision: 0n,
      resultJson: JSON.stringify({ itemId, name }),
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

/**
 * Posts one card for a secret a Session asks for, with one receipt that names
 * the card. A retry with the same command ID replays that receipt. A name that
 * already holds a value, or a Session past its limit of open requests, gets a
 * refusal and no card. Nothing here reads or stores a value.
 */
export const commitSecretRequest = (
  database: DatabaseSync,
  write: SecretRequestWrite,
): SecretRequestCommit => {
  const replayed = findPersistedCommand(
    database,
    requestCommand(write.actorId, write.parameters),
  );
  if (replayed !== undefined)
    return {
      itemId: requestResult(replayed.resultJson).itemId,
      persisted: replayed,
    };
  requireRoomToAsk(database, write.parameters.name, write.sessionId);
  return postRequest(database, write);
};

/**
 * What a preview binds: the operation, the actor, the secret, its revision and
 * the expiry. It holds no value, so a stored digest gives nothing to guess one from.
 */
export const secretSetInputDigest = (input: {
  readonly actorId: string;
  readonly expiresAt: string;
  readonly name: string;
}): string =>
  `sha256:${hash(["secret.set", input.actorId, input.name, "0", input.expiresAt])}`;

/** A confirmation as the journal knows it: its digest binds the preview and never the value. */
const confirmCommand = (
  actorId: string,
  { commandId, inputDigest, name }: SecretSetConfirmParameters,
) => ({
  actorId,
  commandId,
  method: "secret.set.confirm",
  requestDigest: hash(["secret.set.confirm", name, inputDigest]),
});

/** The receipt of an earlier confirmation with this command ID, or nothing. */
export const findSecretSet = (
  database: DatabaseSync,
  actorId: string,
  parameters: SecretSetConfirmParameters,
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, confirmCommand(actorId, parameters));

/** A confirmation to record once the store holds the value. */
export type SecretSetWrite = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: SecretSetConfirmParameters;
};

/**
 * Records that a secret holds a value: one receipt and one event that carry
 * the name and no value. The revision moves from 0 to 1, so a second set is a
 * conflict, and every open request card for the name settles in the same commit.
 */
export const commitSecretSet = (
  database: DatabaseSync,
  { actorId, now, parameters }: SecretSetWrite,
): PersistedCommandResult => {
  const { name } = parameters;
  if (readSecretRevision(database, name) !== "0") throw secretAlreadySet(name);
  return commitCommandWithMutation({
    database,
    input: {
      ...confirmCommand(actorId, parameters),
      aggregateId: name,
      aggregateType: SECRET_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ actorId, name }),
      eventType: "secret.set",
      expectedRevision: 0n,
      resultJson: JSON.stringify({ name }),
      targetId: name,
      targetType: SECRET_AGGREGATE_TYPE,
    },
    mutate: () => {
      settleInboxItemsOfSecret(database, name, now);
    },
    recordedAt: now,
  });
};
