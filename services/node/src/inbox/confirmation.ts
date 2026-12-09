import type { DatabaseSync } from "node:sqlite";

import {
  BOT_CONFIRMATION_TTL_MILLISECONDS,
  BOT_ROLE_SESSION_GRANTS,
  type BotConfirmationRequired,
  botConfirmationRequiredSchema,
  type BotRole,
  type CommandReceipt,
  INBOX_AGGREGATE_TYPE,
  type InboxConfirmation,
  inboxConfirmationSchema,
  type InboxRespondParameters,
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  SESSION_ROLE_DENIED_ERROR_CODE,
  sessionGrantWithin,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { botStanding } from "../principal/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  getPersistedCommand,
  markReceiptProposedBy,
  type PersistedCommandResult,
  withProposer,
} from "../storage/journal/index.js";

import {
  INBOX_PERSON_PRINCIPAL,
  inboxItemIdOf,
  type InboxPosting,
  postInboxItem,
} from "./store.js";

/**
 * Who a proposal comes from: a bot, as its token resolved, or a Session, as
 * its credential did (`actor_<session id>`). A Session's person is the Node's.
 */
export type ProposingBot = {
  readonly principalId: string;
  readonly role: "session" | BotRole;
};

/** One change a bot asks for: an operation and its input, checked against the operation's schema. */
export type BotProposal = {
  readonly bot: ProposingBot;
  readonly now: string;
  readonly operation: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

const rowSchema = Schema.Struct({
  botName: Schema.NullOr(Schema.String),
  botPrincipalId: Schema.String,
  createdAt: Schema.String,
  decisionReason: Schema.NullOr(Schema.String),
  executedReceiptId: Schema.NullOr(Schema.String),
  expectedRevision: Schema.NullOr(Schema.String),
  expiresAt: Schema.String,
  input: Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
  itemId: Schema.String,
  operation: Schema.String,
  requestDigest: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
  resolvedBy: Schema.NullOr(Schema.String),
  status: Schema.Literals(["confirmed", "denied", "pending"]),
  targets: Schema.fromJsonString(Schema.Unknown),
});
const decodeRow = Schema.decodeUnknownSync(rowSchema);
type Row = typeof rowSchema.Type;

const SELECT = `SELECT c.item_id AS itemId, c.bot_principal_id AS botPrincipalId,
    p.name AS botName, c.operation AS operation, c.input_json AS input,
    c.expected_revision AS expectedRevision, c.targets_json AS targets,
    c.request_digest AS requestDigest, c.status AS status,
    c.created_at AS createdAt, c.expires_at AS expiresAt,
    c.resolved_by AS resolvedBy, c.resolved_at AS resolvedAt,
    c.decision_reason AS decisionReason, r.receipt_id AS executedReceiptId
  FROM inbox_confirmations c
  LEFT JOIN command_receipts r ON r.command_id = c.executed_command_id
  LEFT JOIN node_principals p ON p.principal_id = c.bot_principal_id`;

const TARGET_KEY = /^[a-z][A-Za-z]*Id$/u;
const snakeCase = (name: string): string =>
  name.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

/** What the input names by ID, besides its own command: `sessionId` reads `{ type: "session" }`. */
const targetsOf = (input: Readonly<Record<string, unknown>>) =>
  Object.entries(input)
    .filter(
      (entry): entry is [string, string] =>
        entry[0] !== "commandId" &&
        TARGET_KEY.test(entry[0]) &&
        typeof entry[1] === "string",
    )
    .map(([key, id]) => ({ id, type: snakeCase(key.slice(0, -2)) }))
    .toSorted((left, right) =>
      left.type < right.type ? -1 : Number(left.type > right.type),
    );

/**
 * A bot's role holds no host authority and so no permission mode (a mode
 * needs host authority): the Node refuses a proposal that asks for either
 * before any person sees it.
 */
const requireWithinRole = (
  role: ProposingBot["role"],
  input: Readonly<Record<string, unknown>>,
): void => {
  if (
    input.permission !== undefined ||
    !sessionGrantWithin(
      { hostAuthority: input.hostAuthority === true },
      role === "session"
        ? { hostAuthority: false }
        : BOT_ROLE_SESSION_GRANTS[role],
    )
  )
    throw makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A bot's role holds no host authority or permission mode: a person starts that Session.",
    );
};

const proposer = (
  database: DatabaseSync,
  { principalId, role }: ProposingBot,
) => {
  if (role === "session") return { ownerId: INBOX_PERSON_PRINCIPAL };
  const standing = botStanding(database, principalId);
  if (standing?.state !== "active")
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The bot token is not valid.",
    );
  return standing;
};

/**
 * The input a person confirms: the bot's input with the command ID the Node
 * derives from the item, so the operation's receipt is this proposal's alone
 * and a bot cannot point it at a receipt that already exists. The input must
 * still be one the operation takes.
 */
const normalizedInput = (
  operation: string,
  parameters: Readonly<Record<string, unknown>>,
  itemId: string,
): Readonly<Record<string, unknown>> => {
  const input =
    typeof parameters.commandId === "string"
      ? { ...parameters, commandId: `command_${itemId.slice("inbox_".length)}` }
      : parameters;
  if (
    !localNodeRequestPayloadSchema.safeParse({
      method: operation,
      parameters: input,
    }).success
  )
    throw makeNodeRuntimeError(
      "frame_invalid",
      `The input is not one ${operation} takes.`,
    );
  return input;
};

/** The digest a person repeats to confirm: it binds the item, operation, input digest, bot, revision, targets and expiry. */
export const confirmationRequestDigest = (
  fields: Pick<
    InboxConfirmation,
    | "expiresAt"
    | "inputDigest"
    | "itemId"
    | "operation"
    | "principalId"
    | "revision"
    | "targets"
  >,
): string =>
  `sha256:${hash(
    canonicalJson({
      expiresAt: fields.expiresAt,
      inputDigest: fields.inputDigest,
      itemId: fields.itemId,
      operation: fields.operation,
      principalId: fields.principalId,
      ...(fields.revision === undefined ? {} : { revision: fields.revision }),
      targets: fields.targets,
    }),
  )}`;

/** Who decided and when, the operation's receipt for a confirmation, and the person's reason for a denial. */
const resolutionOf = (row: Row) =>
  row.resolvedBy === null || row.resolvedAt === null
    ? {}
    : {
        resolution: {
          actorId: row.resolvedBy,
          ...(row.executedReceiptId === null
            ? {}
            : { executedReceiptId: row.executedReceiptId }),
          ...(row.decisionReason === null
            ? {}
            : { reason: row.decisionReason }),
          resolvedAt: row.resolvedAt,
        },
      };

const confirmationOf = (row: Row, now: string): InboxConfirmation => {
  const expired = row.status === "pending" && now >= row.expiresAt;
  return inboxConfirmationSchema.parse({
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    input: row.input,
    inputDigest: hash(canonicalJson(row.input)),
    itemId: row.itemId,
    operation: row.operation,
    principalId: row.botPrincipalId,
    ...(row.botName === null ? {} : { principalName: row.botName }),
    requestDigest: row.requestDigest,
    ...resolutionOf(row),
    ...(row.expectedRevision === null
      ? {}
      : { revision: row.expectedRevision }),
    status: expired ? "expired" : row.status,
    targets: row.targets,
  });
};

/** The proposal a `confirmation` item holds, as its person reads it now. */
export const readConfirmation = (
  database: DatabaseSync,
  itemId: string,
  now: string,
): InboxConfirmation | undefined => {
  const row = database.prepare(`${SELECT} WHERE c.item_id = ?`).get(itemId);
  if (row === undefined) return undefined;
  try {
    return confirmationOf(decodeRow(row), now);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored bot proposal is invalid.",
    );
  }
};

const requiredOf = (confirmation: InboxConfirmation): BotConfirmationRequired =>
  botConfirmationRequiredSchema.parse({
    confirmation: { by: "person", itemId: confirmation.itemId },
    operation: confirmation.operation,
    preview: {
      expiresAt: confirmation.expiresAt,
      input: confirmation.input,
      inputDigest: confirmation.inputDigest,
      requestDigest: confirmation.requestDigest,
      ...(confirmation.revision === undefined
        ? {}
        : { revision: confirmation.revision }),
      targets: confirmation.targets,
    },
    principalId: confirmation.principalId,
    status: "confirmation_required",
  });

const INSERT = `INSERT INTO inbox_confirmations(
    item_id, bot_principal_id, operation, input_json, input_digest,
    expected_revision, targets_json, request_digest, status, created_at,
    expires_at
  ) VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, 'pending', ?, ?)`;

type ProposalFields = Pick<
  InboxConfirmation,
  "input" | "inputDigest" | "itemId" | "operation" | "principalId"
> & { readonly now: string };

/** The stored record: the expiry, and the revision and targets the input names. */
const recordOf = ({ input, now, ...fields }: ProposalFields) => ({
  ...fields,
  expiresAt: new Date(
    Date.parse(now) + BOT_CONFIRMATION_TTL_MILLISECONDS,
  ).toISOString(),
  input,
  ...(typeof input.expectedRevision === "string"
    ? { revision: input.expectedRevision }
    : {}),
  targets: targetsOf(input),
});

/** Stores a new proposal and its item, and reads back what the person will read. */
const storeProposal = (
  database: DatabaseSync,
  posting: InboxPosting,
  fields: ProposalFields,
): BotConfirmationRequired => {
  const record = recordOf(fields);
  postInboxItem(database, posting, fields.now);
  database
    .prepare(INSERT)
    .run(
      record.itemId,
      record.principalId,
      record.operation,
      JSON.stringify(record.input),
      record.inputDigest,
      record.revision ?? "",
      JSON.stringify(record.targets),
      confirmationRequestDigest(record),
      fields.now,
      record.expiresAt,
    );
  const created = readConfirmation(database, record.itemId, fields.now);
  if (created === undefined)
    throw makeNodeRuntimeError(
      "internal_error",
      "The bot proposal was not stored.",
    );
  return requiredOf(created);
};

/** The item a proposal posts: one per bot, operation and command ID, in the owner's inbox. */
const postingOf = (
  ownerId: string,
  { bot, operation, parameters }: BotProposal,
): InboxPosting => ({
  confirmationKey: [
    operation,
    typeof parameters.commandId === "string"
      ? parameters.commandId
      : hash(canonicalJson(parameters)),
  ].join("\n"),
  kind: "confirmation",
  principalId: ownerId,
  proposedBy: bot.principalId,
  ...(typeof parameters.sessionId === "string"
    ? { sessionId: parameters.sessionId }
    : {}),
});

/** A retry finds its own proposal; another input under that command ID gets a refusal. */
const sameProposal = (
  stored: InboxConfirmation,
  inputDigest: string,
): BotConfirmationRequired => {
  if (stored.inputDigest !== inputDigest)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "This command ID already names another proposal; use a new one.",
    );
  return requiredOf(stored);
};

/**
 * Stores a bot's proposal as a `confirmation` item in the inbox of the person
 * who added the bot, and answers with what that person will read. Nothing
 * runs. A retry with the same command ID, or with the same input when the
 * operation takes none, finds the proposal it made; another input under the
 * same command ID gets a refusal. Precondition: one write transaction.
 */
export const proposeBotChange = (
  database: DatabaseSync,
  proposal: BotProposal,
): BotConfirmationRequired => {
  const { bot, now, operation, parameters } = proposal;
  requireWithinRole(bot.role, parameters);
  const posting = postingOf(proposer(database, bot).ownerId, proposal);
  const itemId = inboxItemIdOf(posting);
  const input = normalizedInput(operation, parameters, itemId);
  const inputDigest = hash(canonicalJson(input));
  const stored = readConfirmation(database, itemId, now);
  if (stored !== undefined) return sameProposal(stored, inputDigest);
  return storeProposal(database, posting, {
    input,
    inputDigest,
    itemId,
    now,
    operation,
    principalId: bot.principalId,
  });
};

/** A person's decision on one proposal, at the time of the decision. */
export type ConfirmationDecision = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: InboxRespondParameters;
};

const decisionCommand = ({ actorId, parameters }: ConfirmationDecision) => ({
  actorId,
  commandId: parameters.commandId,
  method: "inbox.respond",
  requestDigest: hash(
    canonicalJson({
      decision: parameters.decision,
      itemId: parameters.itemId,
      requestDigest: parameters.requestDigest,
      ...(parameters.reason === undefined ? {} : { reason: parameters.reason }),
    }),
  ),
});

/** The receipt of a decision this command already made, for a replay. */
export const findConfirmationDecision = (
  database: DatabaseSync,
  decision: ConfirmationDecision,
): PersistedCommandResult | undefined => {
  const prior = findPersistedCommand(database, decisionCommand(decision));
  return prior === undefined ? undefined : withProposer(database, prior);
};

const closed = (status: string) =>
  makeNodeRuntimeError("approval_closed", `The proposal is already ${status}.`);

/**
 * A proposal this principal may decide now: no bot decides one, a decided
 * proposal stays decided, the person read this exact proposal, and it takes
 * approve or deny. A confirmation also needs the bot still active. `admitted`
 * skips the expiry for a decision whose operation already ran.
 */
const openProposal = (
  database: DatabaseSync,
  { actorId, now, parameters }: ConfirmationDecision,
  admitted: boolean,
): InboxConfirmation => {
  if (botStanding(database, actorId) !== undefined)
    throw makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A bot never confirms a proposal; the person who added it does.",
    );
  const confirmation = readConfirmation(database, parameters.itemId, now);
  if (confirmation === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The inbox item was not found.",
    );
  if (confirmation.status === "confirmed" || confirmation.status === "denied")
    throw closed(confirmation.status);
  if (confirmation.status === "expired" && !admitted)
    throw makeNodeRuntimeError(
      "approval_expired",
      "The proposal expired; ask the bot to propose it again.",
    );
  return confirmation;
};

export const requireDecidable = (
  database: DatabaseSync,
  decision: ConfirmationDecision,
  admitted = false,
): InboxConfirmation => {
  const { parameters } = decision;
  const confirmation = openProposal(database, decision, admitted);
  if (confirmation.requestDigest !== parameters.requestDigest)
    throw makeNodeRuntimeError(
      "approval_request_changed",
      "The proposal differs from the one you read; show it again.",
    );
  if (parameters.decision !== "approve" && parameters.decision !== "deny")
    throw makeNodeRuntimeError(
      "frame_invalid",
      "A bot's proposal takes approve or deny.",
    );
  // A Session's proposal outlives its credential, which ends with its run.
  if (
    parameters.decision === "approve" &&
    !confirmation.principalId.startsWith("actor_session_") &&
    botStanding(database, confirmation.principalId)?.state !== "active"
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The bot that proposed this change was revoked; deny it.",
    );
  return confirmation;
};

/** The request a confirmation runs, as the person, from the stored input. */
export const proposedRequest = (
  confirmation: InboxConfirmation,
): LocalNodeRequestPayload => {
  const parsed = localNodeRequestPayloadSchema.safeParse({
    method: confirmation.operation,
    parameters: confirmation.input,
  });
  if (!parsed.success)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored bot proposal is invalid.",
    );
  return parsed.data;
};

const RESOLVE = `UPDATE inbox_confirmations
  SET status = ?, resolved_by = ?, resolved_at = ?, executed_command_id = NULLIF(?, ''),
    decision_reason = NULLIF(?, ''), decision_command_id = ?
  WHERE item_id = ? AND status = 'pending'`;
const SETTLE =
  "UPDATE inbox_items SET state = 'settled', snoozed_until = NULL, updated_at = ? WHERE item_id = ?";

/** The one `inbox.respond` receipt of a decision, and its `inbox.settled` event. */
const commitDecisionReceipt = (
  database: DatabaseSync,
  decision: ConfirmationDecision,
  { bot, status }: { readonly bot: string; readonly status: string },
): PersistedCommandResult => {
  const { itemId, reason } = decision.parameters;
  return commitCommandInCurrentTransaction(
    database,
    {
      ...decisionCommand(decision),
      aggregateId: itemId,
      aggregateType: INBOX_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        by: "principal",
        proposedBy: bot,
        status,
      }),
      eventType: "inbox.settled",
      resultJson: JSON.stringify({
        itemId,
        ...(reason === undefined ? {} : { reason }),
        status,
      }),
      targetId: itemId,
      targetType: INBOX_AGGREGATE_TYPE,
    },
    decision.now,
  );
};

/** Resolves the proposal by the person, with their reason and command ID, and settles its item. */
const resolveProposal = (
  database: DatabaseSync,
  {
    actorId,
    executed,
    now,
    parameters,
  }: ConfirmationDecision & { readonly executed?: CommandReceipt },
  status: "confirmed" | "denied",
): void => {
  database
    .prepare(RESOLVE)
    .run(
      status,
      actorId,
      now,
      executed?.commandId ?? "",
      parameters.reason ?? "",
      parameters.commandId,
      parameters.itemId,
    );
  database.prepare(SETTLE).run(now, parameters.itemId);
};

/**
 * Commits a person's decision once: the proposal resolved by that person, the
 * item settled and one `inbox.respond` receipt, all in the caller's write
 * transaction. The receipt names the person as its actor and the bot as its
 * proposer, and so does the receipt of the operation a confirmation ran. A
 * confirmation needs that receipt to settle: an operation that answered
 * without one did not run, so the proposal stays open and the Node records
 * no decision.
 */
export const commitConfirmationDecision = (
  database: DatabaseSync,
  decision: ConfirmationDecision & { readonly executed?: CommandReceipt },
): PersistedCommandResult => {
  const prior = findConfirmationDecision(database, decision);
  if (prior !== undefined) return prior;
  const { actorId, executed, parameters } = decision;
  const { principalId: bot } = requireDecidable(database, decision, true);
  const status = parameters.decision === "approve" ? "confirmed" : "denied";
  if (status === "confirmed" && executed === undefined)
    throw makeNodeRuntimeError(
      "internal_error",
      "The confirmed operation left no receipt, so the proposal stays open.",
    );
  if (executed !== undefined && executed.actorId !== actorId)
    throw makeNodeRuntimeError(
      "internal_error",
      "The confirmed operation ran for another principal.",
    );
  resolveProposal(database, decision, status);
  const persisted = commitDecisionReceipt(database, decision, { bot, status });
  markReceiptProposedBy(database, persisted.receiptId, bot);
  if (executed !== undefined)
    markReceiptProposedBy(database, executed.receiptId, bot);
  return { ...persisted, proposedBy: bot };
};

const PROPOSAL_COMMAND = /^command_([a-f0-9]{32})$/u;
const deniedRowSchema = Schema.Struct({
  decisionCommandId: Schema.String,
  proposedCommandId: Schema.NullOr(Schema.String),
});

/**
 * The person's `inbox.respond` receipt of a denied proposal, found by the
 * command ID the Node gave the proposal's input, which never runs once
 * denied. `receipt.get` answers it for that command ID, so the bot that
 * polls its proposal reads the denial and its reason; a pending or
 * confirmed proposal, and any other command ID, has none.
 */
export const deniedProposalDecision = (
  database: DatabaseSync,
  commandId: string,
):
  | undefined
  | { readonly commandId: string; readonly result: PersistedCommandResult } => {
  const hex = PROPOSAL_COMMAND.exec(commandId)?.[1];
  if (hex === undefined) return undefined;
  const row = database
    .prepare(
      `SELECT decision_command_id AS decisionCommandId,
         json_extract(input_json, '$.commandId') AS proposedCommandId
       FROM inbox_confirmations
       WHERE item_id = ? AND status = 'denied' AND decision_command_id IS NOT NULL`,
    )
    .get(`inbox_${hex}`);
  if (row === undefined) return undefined;
  const { decisionCommandId, proposedCommandId } =
    Schema.decodeUnknownSync(deniedRowSchema)(row);
  if (proposedCommandId !== commandId) return undefined;
  const persisted = getPersistedCommand(database, decisionCommandId);
  return persisted === undefined
    ? undefined
    : {
        commandId: decisionCommandId,
        result: withProposer(database, persisted),
      };
};
