import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_SECRET_HEADER,
  INBOX_AGGREGATE_TYPE,
  SECRET_AGGREGATE_TYPE,
  type SecretHttpParameters,
  type SecretRequestParameters,
  type SecretSetConfirmParameters,
  secretUsedSchema,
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
/** The journal stream of one use: one stream for each reference. */
const SECRET_USE_AGGREGATE_TYPE = "secret_use";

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
 * Where a stored secret may go and which Sessions may use it: those of the
 * exact Workspace and Project. A secret set without an origin goes nowhere,
 * and one set without a Workspace reaches no Session.
 */
export type SecretBinding = {
  readonly header?: string;
  readonly origin?: string;
  readonly projectId?: string;
  readonly workspaceId?: string;
};

/** The Workspace and Project a secret is usable in. */
export type SecretScope = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/**
 * What a preview binds: the operation, the actor, the secret, its revision,
 * the expiry, the origin and header the value may go to and the Workspace
 * and Project whose Sessions may use it. It holds no
 * value, so a stored digest gives nothing to guess one from. A preview with
 * no origin keeps the digest it always had.
 */
export const secretSetInputDigest = (
  input: SecretBinding & {
    readonly actorId: string;
    readonly expiresAt: string;
    readonly name: string;
  },
): string =>
  `sha256:${hash([
    "secret.set",
    input.actorId,
    input.name,
    "0",
    input.expiresAt,
    ...(input.origin === undefined
      ? []
      : [input.origin, input.header ?? DEFAULT_SECRET_HEADER]),
    ...(input.origin === undefined || input.workspaceId === undefined
      ? []
      : [input.workspaceId, input.projectId ?? ""]),
  ])}`;

/**
 * A confirmation as the journal knows it: its digest binds the name and the
 * binding, never the value or the preview's expiry, so a retry through a
 * fresh preview of the same set replays the first receipt.
 */
const confirmCommand = (
  actorId: string,
  parameters: SecretSetConfirmParameters,
) => ({
  actorId,
  commandId: parameters.commandId,
  method: "secret.set.confirm",
  requestDigest: hash([
    "secret.set.confirm",
    parameters.name,
    storedBinding(parameters),
  ]),
});

const commandTaken = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

/**
 * The binding a set this actor confirmed under `commandId` stored for `name`,
 * or nothing when no receipt holds the command. A receipt of another actor,
 * operation or name is a conflict.
 */
export const readSetOfCommand = (
  database: DatabaseSync,
  { actorId, commandId, name }: SecretSetCommand,
): SecretBinding | undefined => {
  const row = database
    .prepare(
      `SELECT actor_id AS actorId, method, result_json AS resultJson,
         target_id AS targetId FROM command_receipts WHERE command_id = ?`,
    )
    .get(commandId);
  if (row === undefined) return undefined;
  if (
    row.actorId !== actorId ||
    row.method !== "secret.set.confirm" ||
    row.targetId !== name ||
    typeof row.resultJson !== "string"
  )
    throw commandTaken();
  return bindingOf(row.resultJson);
};

/** Who sets which name under which command. */
export type SecretSetCommand = {
  readonly actorId: string;
  readonly commandId: string;
  readonly name: string;
};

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

/** The origin, header and scope a set records; without an origin it binds nothing. */
export const storedBinding = ({
  header,
  origin,
  projectId,
  workspaceId,
}: SecretBinding) => {
  if (origin === undefined) return {};
  const bound = { header: header ?? DEFAULT_SECRET_HEADER, origin };
  return projectId === undefined || workspaceId === undefined
    ? bound
    : { ...bound, projectId, workspaceId };
};

/**
 * The Sessions whose open cards ask for the name and that have not ended
 * (stopped, failed or archived): the set answers them. A card whose Session
 * ended before the answer names no one.
 */
const liveAskersOf = (
  database: DatabaseSync,
  name: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT DISTINCT inbox_items.session_id AS sessionId
         FROM inbox_items JOIN sessions ON sessions.session_id = inbox_items.session_id
        WHERE inbox_items.kind = 'secret_request' AND inbox_items.state <> 'settled'
          AND inbox_items.secret_name = ?
          AND sessions.state NOT IN ('stopped', 'failed') AND sessions.archived_at IS NULL
        ORDER BY sessionId`,
    )
    .all(name)
    .map((row) => String(row.sessionId));

/**
 * Records that a secret holds a value: one receipt and one event that carry
 * the name and no value. The revision moves from 0 to 1, so a second set is a
 * conflict, and every open request card for the name settles in the same commit.
 * The receipt names the live Sessions whose cards the set answered.
 */
export const commitSecretSet = (
  database: DatabaseSync,
  { actorId, now, parameters }: SecretSetWrite,
): PersistedCommandResult => {
  const { name } = parameters;
  if (readSecretRevision(database, name) !== "0") throw secretAlreadySet(name);
  const answered = liveAskersOf(database, name);
  return commitCommandWithMutation({
    database,
    input: {
      ...confirmCommand(actorId, parameters),
      aggregateId: name,
      aggregateType: SECRET_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ actorId, name }),
      eventType: "secret.set",
      expectedRevision: 0n,
      resultJson: JSON.stringify({
        name,
        ...storedBinding(parameters),
        ...(answered.length === 0 ? {} : { answeredSessionIds: answered }),
      }),
      targetId: name,
      targetType: SECRET_AGGREGATE_TYPE,
    },
    mutate: () => {
      settleInboxItemsOfSecret(database, name, now);
    },
    recordedAt: now,
  });
};

const bindingSchema = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      header: Schema.optional(Schema.String),
      origin: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String),
      workspaceId: Schema.optional(Schema.String),
    }),
  ),
);

/**
 * The origin and header a person bound when they set the secret, read from
 * the receipt of that set; undefined while the name holds no value. The Node
 * keeps receipts, so the binding lives as long as the value.
 */
export const readSecretBinding = (
  database: DatabaseSync,
  name: string,
): SecretBinding | undefined => {
  const row = database
    .prepare(
      `SELECT result_json AS resultJson FROM command_receipts
        WHERE method = 'secret.set.confirm' AND target_type = ? AND target_id = ?`,
    )
    .get(SECRET_AGGREGATE_TYPE, name);
  return row === undefined || typeof row.resultJson !== "string"
    ? undefined
    : bindingOf(row.resultJson);
};

/** The binding a set's receipt recorded. */
const bindingOf = (resultJson: string): SecretBinding => {
  const { header, origin, projectId, workspaceId } = bindingSchema(resultJson);
  return {
    ...(header === undefined ? {} : { header }),
    ...(origin === undefined ? {} : { origin }),
    ...(projectId === undefined || workspaceId === undefined
      ? {}
      : { projectId, workspaceId }),
  };
};

const answeredSchema = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      answeredSessionIds: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);

/**
 * Whether the set of the name answered a card of this Session while the
 * Session ran, as the set's receipt records it: the one secret a
 * host-authority Session may use (D-198, amended).
 */
export const readSecretAnswered = (
  database: DatabaseSync,
  { name, sessionId }: { readonly name: string; readonly sessionId: string },
): boolean => {
  const row = database
    .prepare(
      `SELECT result_json AS resultJson FROM command_receipts
        WHERE method = 'secret.set.confirm' AND target_type = ? AND target_id = ?`,
    )
    .get(SECRET_AGGREGATE_TYPE, name);
  if (row === undefined || typeof row.resultJson !== "string") return false;
  return (
    answeredSchema(row.resultJson).answeredSessionIds?.includes(sessionId) ??
    false
  );
};

const scopeRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ projectId: Schema.String, workspaceId: Schema.String }),
  ),
);

/**
 * The Workspaces and Projects of the Sessions whose open cards ask for the
 * name, each once: a set from a request binds the secret to that scope.
 */
export const readRequestScopes = (
  database: DatabaseSync,
  name: string,
): readonly SecretScope[] =>
  scopeRows(
    database
      .prepare(
        `SELECT DISTINCT sessions.workspace_id AS workspaceId, workspaces.project_id AS projectId
           FROM inbox_items
           JOIN sessions ON sessions.session_id = inbox_items.session_id
           JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
          WHERE inbox_items.kind = 'secret_request' AND inbox_items.state <> 'settled'
            AND inbox_items.secret_name = ?
          ORDER BY workspaceId, projectId`,
      )
      .all(name),
  );

/** The Project of a Workspace, or undefined for an unknown Workspace. */
export const readWorkspaceProject = (
  database: DatabaseSync,
  workspaceId: string,
): string | undefined => {
  const row = database
    .prepare(
      "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = ?",
    )
    .get(workspaceId);
  return typeof row?.projectId === "string" ? row.projectId : undefined;
};

/** What decides whether a Session may use a secret: its scope and whether it runs as the Node's user. */
export type SecretUser = SecretScope & { readonly hostAuthority: boolean };

/**
 * The Session's Workspace, Project and host authority, read from the Node's
 * own records. An unknown Session reads as undefined, and any host authority but
 * a plain 0 counts as host authority, so an unreadable row fails closed.
 */
export const readSecretUser = (
  database: DatabaseSync,
  sessionId: string,
): SecretUser | undefined => {
  const row = database
    .prepare(
      `SELECT sessions.workspace_id AS workspaceId, workspaces.project_id AS projectId,
              sessions.host_authority AS hostAuthority
         FROM sessions JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
        WHERE sessions.session_id = ?`,
    )
    .get(sessionId);
  if (typeof row?.workspaceId !== "string" || typeof row.projectId !== "string")
    return undefined;
  return {
    hostAuthority: Number(row.hostAuthority) !== 0,
    projectId: row.projectId,
    workspaceId: row.workspaceId,
  };
};

/**
 * How a request with a secret ended, as the `secret.used` event schema names
 * it: the origin answered, answered with a refused redirect, did not answer in
 * time, the connection or the body read failed, or the Node stopped before it
 * learned the end.
 */
export type SecretUseOutcome =
  "redirect_refused" | "responded" | "timeout" | "transport_failed" | "unknown";

/** One request the Node sent with a secret, as its receipt records it. */
export type SecretUseRecord = {
  readonly method: SecretHttpParameters["method"];
  readonly name: string;
  readonly origin: string;
  readonly outcome: SecretUseOutcome;
  readonly sessionId: string;
  readonly status?: number;
};

/** The command of one use: the Session, its command ID and the digest of the reference it spent. */
export type SecretUseCommand = {
  readonly actorId: string;
  readonly commandId: string;
  readonly referenceDigest: string;
};

/** A use as the journal knows it: its digest binds the reference, never the value. */
const useCommand = ({
  actorId,
  commandId,
  referenceDigest,
}: SecretUseCommand) => ({
  actorId,
  commandId,
  method: "secret.http",
  requestDigest: hash(["secret.http", referenceDigest]),
});

/** The receipt of an earlier use with this command ID and reference, or nothing. */
export const findSecretUse = (
  database: DatabaseSync,
  command: SecretUseCommand,
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, useCommand(command));

/** A use to record once the request went out, whatever its end. */
export type SecretUseWrite = {
  readonly command: SecretUseCommand;
  /** The command ID the receipt takes when another operation took the use's own. */
  readonly fallbackCommandId: string;
  readonly now: string;
  readonly record: SecretUseRecord;
};

/** A request about to leave: everything its record names but the end. */
export type SecretUseStart = Omit<SecretUseRecord, "outcome" | "status">;

const commandIdTaken = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

/** Whether a receipt or another request's intent already holds the command ID. */
const commandIdHeld = (database: DatabaseSync, commandId: string): boolean =>
  database
    .prepare(
      `SELECT 1 FROM command_receipts WHERE command_id = ?
       UNION ALL SELECT 1 FROM secret_use_intents WHERE command_id = ?`,
    )
    .get(commandId, commandId) !== undefined;

/**
 * Writes the intent of one request before it leaves (SECRET-USE-DURABLE), so
 * a Node that stops before it records the end still knows the request went.
 * A command ID that a receipt or another request holds sends nothing.
 */
export const startSecretUse = (
  database: DatabaseSync,
  {
    command,
    now,
    start,
  }: {
    readonly command: SecretUseCommand;
    readonly now: string;
    readonly start: SecretUseStart;
  },
): void => {
  if (commandIdHeld(database, command.commandId)) throw commandIdTaken();
  database
    .prepare(
      `INSERT INTO secret_use_intents(command_id, actor_id, reference_digest,
         session_id, name, origin, method, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      command.commandId,
      command.actorId,
      command.referenceDigest,
      start.sessionId,
      start.name,
      start.origin,
      start.method,
      now,
    );
};

/**
 * The command ID a use's receipt goes under: its own, unless another
 * operation took that ID while the request was out. Then the fallback, a
 * fresh ID no Session can guess and take first, so the request still gets its
 * receipt; the use's stream starts at revision 0, which refuses a second one.
 */
const receiptCommandId = (
  database: DatabaseSync,
  { command, fallbackCommandId }: SecretUseWrite,
): string => {
  const own = useCommand(command);
  const held = database
    .prepare(
      "SELECT method, request_digest AS requestDigest FROM command_receipts WHERE command_id = ?",
    )
    .get(command.commandId);
  return held === undefined ||
    (held.method === own.method && held.requestDigest === own.requestDigest)
    ? command.commandId
    : fallbackCommandId;
};

/**
 * Records one request the Node sent with a secret: one receipt on the secret
 * and one `secret.used` event, each naming the Session, the secret, the
 * origin, the method, the outcome and any status, never a value, a path or a
 * body. The same commit clears the request's intent; a use already recorded
 * keeps its first receipt.
 */
export const commitSecretUse = (
  database: DatabaseSync,
  write: SecretUseWrite,
): PersistedCommandResult => {
  const { command, now, record } = write;
  return commitCommandWithMutation({
    database,
    input: {
      ...useCommand(command),
      aggregateId: command.referenceDigest,
      aggregateType: SECRET_USE_AGGREGATE_TYPE,
      commandId: receiptCommandId(database, write),
      eventPayloadJson: JSON.stringify(record),
      eventType: "secret.used",
      expectedRevision: 0n,
      resultJson: JSON.stringify(record),
      targetId: record.name,
      targetType: SECRET_AGGREGATE_TYPE,
    },
    mutate: () => {
      database
        .prepare("DELETE FROM secret_use_intents WHERE command_id = ?")
        .run(command.commandId);
    },
    recordedAt: now,
  });
};

const intentRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      actorId: Schema.String,
      commandId: Schema.String,
      method: Schema.String,
      name: Schema.String,
      origin: Schema.String,
      referenceDigest: Schema.String,
      sessionId: Schema.String,
    }),
  ),
);

/**
 * Every request a stopped Node left without an end, as its use with the
 * outcome `unknown`: the value may have left, so each needs its one receipt.
 */
export const readUnfinishedSecretUses = (
  database: DatabaseSync,
): readonly Omit<SecretUseWrite, "fallbackCommandId" | "now">[] =>
  intentRows(
    database
      .prepare(
        `SELECT command_id AS commandId, actor_id AS actorId,
                reference_digest AS referenceDigest, session_id AS sessionId,
                name, origin, method
           FROM secret_use_intents ORDER BY started_at, command_id`,
      )
      .all(),
  ).map(({ actorId, commandId, referenceDigest, ...start }) => ({
    command: { actorId, commandId, referenceDigest },
    record: secretUsedSchema.parse({ ...start, outcome: "unknown" }),
  }));
