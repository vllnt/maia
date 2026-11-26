import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  PrincipalConfirmParameters,
  PrincipalPreviewParameters,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

// Each bot has its own journal stream: its revision guards a revoke, and every
// change leaves a receipt and an event that name the bot and never its token.
const AGGREGATE = "principal";
const CONFIRM_METHOD = "node.principal.confirm";
const EVENT_TYPE = "node.principal.changed";
const PREVIEW_TTL_MS = 30_000;

export type PrincipalChange = PrincipalPreviewParameters["change"];
export type BotRole = Extract<PrincipalChange, { kind: "create" }>["role"];

/** What a person repeats to confirm a change: the change, the revision it starts from and the proof of the Node's preview. */
export type PrincipalConfirmation = PrincipalConfirmParameters;

/** The result of a confirmation; `token` appears once, on the confirmation that created the bot. */
export type PrincipalConfirmReceipt = {
  readonly name: string;
  readonly principalId: string;
  readonly receiptId: string;
  readonly replayed: boolean;
  readonly revision: string;
  readonly role: BotRole;
  readonly state: "active" | "revoked";
  readonly token?: string;
};

/** What an active bot's token resolves to. */
export type BotPrincipal = {
  readonly name: string;
  readonly principalId: string;
  readonly role: BotRole;
};

/**
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * `mint` makes the ID of a bot and its token; tests give it a counter.
 */
export type PrincipalStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly mint: {
    readonly id: () => string;
    readonly secret: () => string;
  };
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

const role = Schema.Literals(["operator", "reader"]);
const rowFields = {
  createdAt: Schema.String,
  name: Schema.String,
  principalId: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  role,
  state: Schema.Literals(["active", "revoked"]),
};
const decodeRow = Schema.decodeUnknownSync(Schema.Struct(rowFields));
const decodeActive = Schema.decodeUnknownSync(
  Schema.Struct({
    name: Schema.String,
    principalId: Schema.String,
    role,
    tokenDigest: Schema.String,
  }),
);
const decodeConfirmResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      principalId: Schema.String,
      role,
      state: Schema.Literals(["active", "revoked"]),
    }),
  ),
);

const COLUMNS = `principal_id AS principalId, name, role, state,
  created_at AS createdAt, revoked_at AS revokedAt`;

const isoAfter = (now: string, milliseconds: number): string =>
  new Date(Date.parse(now) + milliseconds).toISOString();

/** The digest a row keeps in place of a token; a token of 256 random bits needs no slower hash. */
export const digestBotToken = (token: string): string =>
  `sha256:${createHash("sha256").update(token).digest("hex")}`;

const refusal = (message: string) =>
  makeNodeRuntimeError("authentication_failed", message);

/** The bots, newest first. A revoked bot stays listed with the time it ended. */
export const showPrincipals = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT ${COLUMNS} FROM node_principals
       ORDER BY created_at DESC, principal_id LIMIT 100`,
    )
    .all()
    .map((stored) => {
      const row = decodeRow(stored);
      return {
        createdAt: row.createdAt,
        kind: "bot" as const,
        name: row.name,
        principalId: row.principalId,
        ...(row.revokedAt === null ? {} : { revokedAt: row.revokedAt }),
        role: row.role,
        state: row.state,
      };
    });

const requireLiveBot = (database: DatabaseSync, principalId: string) => {
  const stored = database
    .prepare(`SELECT ${COLUMNS} FROM node_principals WHERE principal_id = ?`)
    .get(principalId);
  if (stored === undefined)
    throw makeNodeRuntimeError("resource_not_found", "The bot was not found.");
  const row = decodeRow(stored);
  if (row.state === "revoked")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The bot is revoked already.",
    );
  return row;
};

const requireNameFree = (database: DatabaseSync, name: string): void => {
  const taken = database
    .prepare(
      "SELECT 1 AS taken FROM node_principals WHERE name = ? AND state = 'active'",
    )
    .get(name);
  if (taken !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "An active bot has this name already. Revoke it first or choose another name.",
    );
};

const revisionOf = (database: DatabaseSync, principalId: string): string =>
  getAggregateRevision(database, {
    aggregateId: principalId,
    aggregateType: AGGREGATE,
  }) ?? "0";

/** A new bot starts at revision 0; a revoke starts from the live bot's revision. */
const previewRevision = (database: DatabaseSync, change: PrincipalChange) => {
  if (change.kind === "create") {
    requireNameFree(database, change.name);
    return "0";
  }
  requireLiveBot(database, change.principalId);
  return revisionOf(database, change.principalId);
};

/** The digest and proof a preview mints: the digest binds the operation, actor, command, change and revision; the proof adds the expiry. */
const seal = (
  context: PrincipalStoreContext,
  input: Omit<PrincipalConfirmation, "inputDigest" | "proof">,
) => {
  const inputDigest = hash(
    canonicalJson({
      actorId: context.actorId,
      change: input.change,
      commandId: input.commandId,
      method: CONFIRM_METHOD,
      revision: input.revision,
    }),
  );
  const proof = createHmac("sha256", context.proofKey)
    .update(`${inputDigest}\n${input.validUntil}`)
    .digest("base64url");
  return { inputDigest, proof };
};

/** Nothing persists: the Node verifies the proof again when the confirmation arrives. */
export const previewPrincipal = (
  context: PrincipalStoreContext,
  { change, commandId }: PrincipalPreviewParameters,
): PrincipalConfirmation => {
  const bound = {
    change,
    commandId,
    revision: previewRevision(context.database, change),
    validUntil: isoAfter(context.sampleNow(), PREVIEW_TTL_MS),
  };
  return { ...bound, ...seal(context, bound) };
};

/** A new confirmation must carry what a preview mints for this actor and must not have expired. */
const requireMatch = (
  context: PrincipalStoreContext,
  request: PrincipalConfirmation,
): void => {
  const sealed = seal(context, request);
  if (
    request.inputDigest !== sealed.inputDigest ||
    request.proof.length !== sealed.proof.length ||
    !timingSafeEqual(Buffer.from(request.proof), Buffer.from(sealed.proof)) ||
    context.sampleNow() >= request.validUntil
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The bot confirmation no longer matches its preview or has expired.",
    );
};

type Identity = Pick<
  PersistedCommand,
  "actorId" | "commandId" | "method" | "requestDigest"
>;

type Change = {
  readonly event: Readonly<Record<string, string>>;
  readonly expectedRevision: bigint;
  readonly mutate: (recordedAt: string) => void;
  readonly now: string;
  readonly principalId: string;
  readonly result: Readonly<Record<string, string>>;
};

const commitChange = (
  database: DatabaseSync,
  identity: Identity,
  change: Change,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: {
      ...identity,
      aggregateId: change.principalId,
      aggregateType: AGGREGATE,
      eventPayloadJson: JSON.stringify(change.event),
      eventType: EVENT_TYPE,
      expectedRevision: change.expectedRevision,
      resultJson: JSON.stringify(change.result),
      targetId: change.principalId,
      targetType: AGGREGATE,
    },
    mutate: change.mutate,
    recordedAt: change.now,
  });

/** What a stored receipt tells again: never a token, which no receipt keeps. */
const confirmReceipt = (
  stored: PersistedCommandResult,
): PrincipalConfirmReceipt => ({
  ...decodeConfirmResult(stored.resultJson),
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

/** The name guard runs inside the commit, so a name taken since the preview commits nothing. */
const insertBot = (
  database: DatabaseSync,
  bot: {
    readonly name: string;
    readonly principalId: string;
    readonly role: BotRole;
    readonly token: string;
  },
  recordedAt: string,
) => {
  requireNameFree(database, bot.name);
  database
    .prepare(
      `INSERT INTO node_principals(
         principal_id, kind, name, role, state, token_digest, created_at
       ) VALUES (?, 'bot', ?, ?, 'active', ?, ?)`,
    )
    .run(
      bot.principalId,
      bot.name,
      bot.role,
      digestBotToken(bot.token),
      recordedAt,
    );
};

const createBot = (
  context: PrincipalStoreContext,
  identity: Identity,
  change: Extract<PrincipalChange, { kind: "create" }>,
): PrincipalConfirmReceipt => {
  const bot = {
    name: change.name,
    principalId: context.mint.id(),
    role: change.role,
    token: context.mint.secret(),
  };
  const { name, principalId, role, token } = bot;
  const stored = commitChange(context.database, identity, {
    event: { kind: "created", name, principalId, role },
    expectedRevision: 0n,
    mutate: (recordedAt) => {
      insertBot(context.database, bot, recordedAt);
    },
    now: context.sampleNow(),
    principalId,
    result: { name, principalId, role, state: "active" },
  });
  return {
    ...confirmReceipt(stored),
    ...(stored.duplicate ? {} : { token }),
  };
};

/** The revoke guard: a bot that another change revoked first matches no row, so this change commits nothing. */
const markRevoked = (
  database: DatabaseSync,
  principalId: string,
  recordedAt: string,
) => {
  const { changes } = database
    .prepare(
      `UPDATE node_principals SET state = 'revoked', revoked_at = ?
       WHERE principal_id = ? AND state = 'active'`,
    )
    .run(recordedAt, principalId);
  if (changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The bot was revoked before this confirmation committed.",
    );
};

const revokeBot = (
  context: PrincipalStoreContext,
  identity: Identity,
  { principalId, revision }: { principalId: string; revision: string },
): PrincipalConfirmReceipt => {
  const bot = requireLiveBot(context.database, principalId);
  return confirmReceipt(
    commitChange(context.database, identity, {
      event: {
        kind: "revoked",
        name: bot.name,
        principalId,
        role: bot.role,
      },
      expectedRevision: BigInt(revision),
      mutate: (recordedAt) => {
        markRevoked(context.database, principalId, recordedAt);
      },
      now: context.sampleNow(),
      principalId,
      result: {
        name: bot.name,
        principalId,
        role: bot.role,
        state: "revoked",
      },
    }),
  );
};

/**
 * A retry replays its receipt, even after the proof expires, and never carries
 * the token again. A new confirmation commits, and the commit is the
 * compare-and-set on the revision the preview captured.
 */
export const confirmPrincipal = (
  context: PrincipalStoreContext,
  request: PrincipalConfirmation,
): PrincipalConfirmReceipt => {
  const { actorId, database } = context;
  const { change, commandId, revision } = request;
  const identity = {
    actorId,
    commandId,
    method: CONFIRM_METHOD,
    requestDigest: hash(canonicalJson({ actorId, ...request })),
  };
  const prior = findPersistedCommand(database, identity);
  if (prior !== undefined) return confirmReceipt(prior);
  requireMatch(context, request);
  return change.kind === "create"
    ? createBot(context, identity, change)
    : revokeBot(context, identity, {
        principalId: change.principalId,
        revision,
      });
};

/**
 * The bot a token names. The scan checks every active bot's digest against the
 * presented digest in constant time and never stops at a match, so the time of
 * a refusal never tells which byte of a digest differed. A revoked bot, an
 * unknown token and a malformed one fail alike. The check changes nothing.
 */
export const resolveBotToken = (
  database: DatabaseSync,
  token: string,
): BotPrincipal => {
  const presented = Buffer.from(digestBotToken(token));
  const compared = database
    .prepare(
      `SELECT principal_id AS principalId, name, role, token_digest AS tokenDigest
       FROM node_principals WHERE state = 'active'`,
    )
    .all()
    .map((row) => {
      const bot = decodeActive(row);
      return {
        bot,
        same: timingSafeEqual(Buffer.from(bot.tokenDigest), presented),
      };
    });
  const match = compared.find(({ same }) => same);
  if (match === undefined) throw refusal("The bot token is not valid.");
  const { name, principalId, role } = match.bot;
  return { name, principalId, role };
};

/** Who answers for a bot and whether it still acts (B4). */
export type BotStanding = {
  /** The person whose confirmation added the bot: its proposals wait in that person's inbox. */
  readonly ownerId: string;
  readonly state: "active" | "revoked";
};

const decodeStanding = Schema.decodeUnknownSync(
  Schema.Struct({
    ownerId: Schema.String,
    state: Schema.Literals(["active", "revoked"]),
  }),
);

/**
 * A bot's owner and state, or nothing for a principal that is not a bot. The
 * owner is the actor of the receipt that created the bot: a bot is never
 * created twice and a revoke never changes who added it.
 */
export const botStanding = (
  database: DatabaseSync,
  principalId: string,
): BotStanding | undefined => {
  const row = database
    .prepare(
      `SELECT p.state AS state, r.actor_id AS ownerId
       FROM node_principals p
       JOIN command_receipts r
         ON r.method = '${CONFIRM_METHOD}' AND r.target_type = '${AGGREGATE}'
        AND r.target_id = p.principal_id AND r.aggregate_revision = 1
       WHERE p.principal_id = ?`,
    )
    .get(principalId);
  return row === undefined ? undefined : decodeStanding(row);
};
