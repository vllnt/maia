import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  PAIRING_AGGREGATE_TYPE as AGGREGATE,
  type PairingConfirmParameters,
  type PairingPreviewParameters,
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

// Each pairing has its own journal stream: its revision guards a revoke, and
// every change leaves a receipt and an event that name the pairing and never a
// code or a credential.
const CONFIRM_METHOD = "node.pairing.confirm";
const REDEEM_METHOD = "node.pairing.redeem";
const EVENT_TYPE = "node.pairing.changed";
const PREVIEW_TTL_MS = 30_000;
const CODE_TTL_MS = 10 * 60_000;
const CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60_000;
// A panel session (#389) is a credential split between a cookie and a header,
// valid for 12 hours: neither half resolves alone.
const PANEL_SESSION_TTL_MS = 12 * 60 * 60_000;
const PANEL_SECRET_SEPARATOR = ".";

export type PairingChange = PairingPreviewParameters["change"];
export type PairingRole = Extract<PairingChange, { kind: "create" }>["role"];

/** What a person repeats to confirm a change: the change, the revision it starts from and the proof of the Node's preview. */
export type PairingConfirmation = PairingConfirmParameters;

/** The result of a confirmation; `code` appears once, on the confirmation that created the pairing. */
export type PairingConfirmReceipt = {
  readonly code?: string;
  readonly expiresAt?: string;
  readonly pairingId: string;
  readonly receiptId: string;
  readonly replayed: boolean;
  readonly revision: string;
  readonly role: PairingRole;
  readonly state: "pending" | "revoked";
};

/** The result of a redemption; `credential` appears once, on the redemption that used the code. */
export type PairingRedeemReceipt = {
  readonly clientId: string;
  readonly credential?: string;
  readonly expiresAt: string;
  readonly pairingId: string;
  readonly receiptId: string;
  readonly replayed: boolean;
  readonly role: PairingRole;
};

/** What a secret resolves to: a code that may redeem, or a client's credential and its role. */
export type PairingPrincipal =
  | {
      readonly clientId: string;
      readonly expiresAt: string;
      readonly kind: "credential";
      readonly pairingId: string;
      readonly role: PairingRole;
    }
  | {
      readonly kind: "code";
      readonly pairingId: string;
      readonly role: PairingRole;
    };

/**
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * `mint` makes the ID of a pairing and each secret; tests give it a counter.
 */
export type PairingStoreContext = {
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
  clientId: Schema.NullOr(Schema.String),
  codeExpiresAt: Schema.String,
  createdAt: Schema.String,
  credentialExpiresAt: Schema.NullOr(Schema.String),
  pairingId: Schema.String,
  role,
  state: Schema.Literals(["active", "pending", "revoked"]),
};
const decodeRow = Schema.decodeUnknownSync(Schema.Struct(rowFields));
const decodeMatch = Schema.decodeUnknownSync(
  Schema.Struct({ ...rowFields, byCode: Schema.Number }),
);
const decodeConfirmResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      expiresAt: Schema.optionalKey(Schema.String),
      pairingId: Schema.String,
      role,
      state: Schema.Literals(["pending", "revoked"]),
    }),
  ),
);
const decodeRedeemResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      clientId: Schema.String,
      expiresAt: Schema.String,
      pairingId: Schema.String,
      role,
    }),
  ),
);

const COLUMNS = `pairing_id AS pairingId, role, state, client_id AS clientId,
  created_at AS createdAt, code_expires_at AS codeExpiresAt,
  credential_expires_at AS credentialExpiresAt`;

const isoAfter = (now: string, milliseconds: number): string =>
  new Date(Date.parse(now) + milliseconds).toISOString();

/** The digest a row keeps in place of a secret; a secret of 256 random bits needs no slower hash. */
export const digestPairingSecret = (secret: string): string =>
  `sha256:${createHash("sha256").update(secret).digest("hex")}`;

const refusal = (message: string) =>
  makeNodeRuntimeError("authentication_failed", message);

/** The pairings, newest first; a code or a credential past its expiry shows as `expired`. */
export const showPairings = (database: DatabaseSync, now: string) =>
  database
    .prepare(
      `SELECT ${COLUMNS} FROM node_pairings
       ORDER BY created_at DESC, pairing_id LIMIT 100`,
    )
    .all()
    .map((stored) => {
      const row = decodeRow(stored);
      const expiresAt = row.credentialExpiresAt ?? row.codeExpiresAt;
      return {
        ...(row.clientId === null ? {} : { clientId: row.clientId }),
        createdAt: row.createdAt,
        expiresAt,
        pairingId: row.pairingId,
        role: row.role,
        state:
          row.state === "revoked" || expiresAt > now
            ? row.state
            : ("expired" as const),
      };
    });

const requireLivePairing = (database: DatabaseSync, pairingId: string) => {
  const stored = database
    .prepare(`SELECT ${COLUMNS} FROM node_pairings WHERE pairing_id = ?`)
    .get(pairingId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The pairing was not found.",
    );
  const row = decodeRow(stored);
  if (row.state === "revoked")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The pairing is revoked already.",
    );
  return row;
};

const revisionOf = (database: DatabaseSync, pairingId: string): string =>
  getAggregateRevision(database, {
    aggregateId: pairingId,
    aggregateType: AGGREGATE,
  }) ?? "0";

/** A new pairing starts at revision 0; a revoke starts from the live pairing's revision, which a redemption advances. */
const previewRevision = (database: DatabaseSync, change: PairingChange) => {
  if (change.kind === "create") return "0";
  requireLivePairing(database, change.pairingId);
  return revisionOf(database, change.pairingId);
};

/** The digest and proof a preview mints: the digest binds the operation, actor, command, change and revision; the proof adds the expiry. */
const seal = (
  context: PairingStoreContext,
  input: Omit<PairingConfirmation, "inputDigest" | "proof">,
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
export const previewPairing = (
  context: PairingStoreContext,
  { change, commandId }: PairingPreviewParameters,
): PairingConfirmation => {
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
  context: PairingStoreContext,
  request: PairingConfirmation,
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
      "The pairing confirmation no longer matches its preview or has expired.",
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
  readonly pairingId: string;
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
      aggregateId: change.pairingId,
      aggregateType: AGGREGATE,
      eventPayloadJson: JSON.stringify(change.event),
      eventType: EVENT_TYPE,
      expectedRevision: change.expectedRevision,
      resultJson: JSON.stringify(change.result),
      targetId: change.pairingId,
      targetType: AGGREGATE,
    },
    mutate: change.mutate,
    recordedAt: change.now,
  });

/** What a stored receipt tells again: never a code or a credential, which no receipt keeps. */
const confirmReceipt = (
  stored: PersistedCommandResult,
): PairingConfirmReceipt => ({
  ...decodeConfirmResult(stored.resultJson),
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

const insertPairing = (
  database: DatabaseSync,
  pending: {
    readonly code: string;
    readonly expiresAt: string;
    readonly pairingId: string;
    readonly role: PairingRole;
  },
  recordedAt: string,
) => {
  database
    .prepare(
      `INSERT INTO node_pairings(
         pairing_id, role, state, code_digest, code_expires_at, created_at
       ) VALUES (?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      pending.pairingId,
      pending.role,
      digestPairingSecret(pending.code),
      pending.expiresAt,
      recordedAt,
    );
};

const createPairing = (
  context: PairingStoreContext,
  identity: Identity,
  role: PairingRole,
): PairingConfirmReceipt => {
  const now = context.sampleNow();
  const pending = {
    code: context.mint.secret(),
    expiresAt: isoAfter(now, CODE_TTL_MS),
    pairingId: context.mint.id(),
    role,
  };
  const { code, expiresAt, pairingId } = pending;
  const stored = commitChange(context.database, identity, {
    event: { kind: "created", pairingId, role },
    expectedRevision: 0n,
    mutate: (recordedAt) => {
      insertPairing(context.database, pending, recordedAt);
    },
    now,
    pairingId,
    result: { expiresAt, pairingId, role, state: "pending" },
  });
  return { ...confirmReceipt(stored), ...(stored.duplicate ? {} : { code }) };
};

/** The revoke guard: a pairing that another change revoked first matches no row, so this change commits nothing. */
const markRevoked = (
  database: DatabaseSync,
  pairingId: string,
  recordedAt: string,
) => {
  const { changes } = database
    .prepare(
      `UPDATE node_pairings SET state = 'revoked', revoked_at = ?
       WHERE pairing_id = ? AND state <> 'revoked'`,
    )
    .run(recordedAt, pairingId);
  if (changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The pairing was revoked before this confirmation committed.",
    );
};

const revokePairing = (
  context: PairingStoreContext,
  identity: Identity,
  { pairingId, revision }: { pairingId: string; revision: string },
): PairingConfirmReceipt => {
  const { role } = requireLivePairing(context.database, pairingId);
  return confirmReceipt(
    commitChange(context.database, identity, {
      event: { kind: "revoked", pairingId, role },
      expectedRevision: BigInt(revision),
      mutate: (recordedAt) => {
        markRevoked(context.database, pairingId, recordedAt);
      },
      now: context.sampleNow(),
      pairingId,
      result: { pairingId, role, state: "revoked" },
    }),
  );
};

/**
 * A retry replays its receipt, even after the proof expires, and never carries
 * the code again. A new confirmation commits, and the commit is the
 * compare-and-set on the revision the preview captured.
 */
export const confirmPairing = (
  context: PairingStoreContext,
  request: PairingConfirmation,
): PairingConfirmReceipt => {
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
    ? createPairing(context, identity, change.role)
    : revokePairing(context, identity, {
        pairingId: change.pairingId,
        revision,
      });
};

const redeemReceipt = (
  stored: PersistedCommandResult,
): PairingRedeemReceipt => ({
  ...decodeRedeemResult(stored.resultJson),
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
});

/** The single-use guard: a code that is pending and unexpired matches one row, once. Any other state matches none, so a second redemption commits nothing. */
const markRedeemed = (
  database: DatabaseSync,
  redeemed: {
    readonly clientId: string;
    readonly credential: string;
    readonly expiresAt: string;
    readonly pairingId: string;
  },
  recordedAt: string,
) => {
  const { changes } = database
    .prepare(
      `UPDATE node_pairings SET state = 'active', client_id = ?,
         credential_digest = ?, credential_expires_at = ?, redeemed_at = ?
       WHERE pairing_id = ? AND state = 'pending' AND code_expires_at > ?`,
    )
    .run(
      redeemed.clientId,
      digestPairingSecret(redeemed.credential),
      redeemed.expiresAt,
      recordedAt,
      redeemed.pairingId,
      recordedAt,
    );
  if (changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The pairing code was used, revoked or expired before this redemption committed.",
    );
};

/** What a redemption grants: a client's credential for 90 days, or a panel session's split credential for 12 hours. */
type Grant = { readonly credential: string; readonly lifetimeMs: number };

const clientGrant = (context: PairingRedeemContext): Grant => ({
  credential: context.mint.secret(),
  lifetimeMs: CREDENTIAL_TTL_MS,
});

const commitRedemption = (
  context: PairingRedeemContext,
  identity: Identity,
  { clientId, grant, pairingId }: PairingRedeemInput & { grant: Grant },
): PairingRedeemReceipt => {
  const now = context.sampleNow();
  const { credential, lifetimeMs } = grant;
  const expiresAt = isoAfter(now, lifetimeMs);
  const { role } = requireLivePairing(context.database, pairingId);
  const stored = commitChange(context.database, identity, {
    event: { clientId, kind: "redeemed", pairingId, role },
    expectedRevision: BigInt(revisionOf(context.database, pairingId)),
    mutate: (recordedAt) => {
      markRedeemed(
        context.database,
        { clientId, credential, expiresAt, pairingId },
        recordedAt,
      );
    },
    now,
    pairingId,
    result: { clientId, expiresAt, pairingId, role },
  });
  return {
    ...redeemReceipt(stored),
    ...(stored.duplicate ? {} : { credential }),
  };
};

export type PairingRedeemContext = Omit<PairingStoreContext, "actorId">;
export type PairingRedeemInput = {
  readonly clientId: string;
  readonly commandId: string;
  readonly pairingId: string;
};

/**
 * A client redeems the pairing its resolved code names. The update is the
 * single-use check: it matches a pending, unexpired code once, so a second
 * redemption changes no row and commits nothing. The credential exists in this
 * result alone; the receipt and the event keep none.
 */
export const redeemPairing = (
  context: PairingRedeemContext,
  input: PairingRedeemInput,
  grant: Grant = clientGrant(context),
): PairingRedeemReceipt => {
  const actorId = `pairing:${input.pairingId}`;
  const identity = {
    actorId,
    commandId: input.commandId,
    method: REDEEM_METHOD,
    requestDigest: hash(canonicalJson({ actorId, clientId: input.clientId })),
  };
  const prior = findPersistedCommand(context.database, identity);
  return prior === undefined
    ? commitRedemption(context, identity, { ...input, grant })
    : redeemReceipt(prior);
};

type PairingRow = ReturnType<typeof decodeRow>;

const codePrincipal = (row: PairingRow, now: string): PairingPrincipal => {
  if (row.state === "pending") {
    if (row.codeExpiresAt > now)
      return { kind: "code", pairingId: row.pairingId, role: row.role };
    throw refusal("The pairing code has expired. Ask for a new one.");
  }
  throw refusal(
    row.state === "revoked" && row.clientId === null
      ? "The pairing was revoked before its code was used."
      : "The pairing code was used already.",
  );
};

const credentialPrincipal = (
  row: PairingRow,
  now: string,
): PairingPrincipal => {
  if (row.state === "revoked")
    throw refusal("The pairing credential was revoked.");
  if (
    row.clientId === null ||
    row.credentialExpiresAt === null ||
    row.credentialExpiresAt <= now
  )
    throw refusal(
      "The pairing credential has expired. Pair this client again.",
    );
  return {
    clientId: row.clientId,
    expiresAt: row.credentialExpiresAt,
    kind: "credential",
    pairingId: row.pairingId,
    role: row.role,
  };
};

/**
 * The principal of a pairing secret: a pending, unexpired code or an active,
 * unexpired credential. Every other case is an `authentication_failed` that
 * names why. The check changes nothing, so a refusal leaves the store intact.
 */
export const resolvePairingSecret = (
  database: DatabaseSync,
  secret: string,
  now: string,
): PairingPrincipal =>
  resolvePairingDigest(database, digestPairingSecret(secret), now);

/** `resolvePairingSecret` from the digest alone, for a holder that keeps no secret. */
export const resolvePairingDigest = (
  database: DatabaseSync,
  digest: string,
  now: string,
): PairingPrincipal => {
  const stored = database
    .prepare(
      `SELECT ${COLUMNS}, code_digest = ? AS byCode FROM node_pairings
       WHERE code_digest = ? OR credential_digest = ?`,
    )
    .get(digest, digest, digest);
  if (stored === undefined) throw refusal("The pairing secret is not valid.");
  const { byCode, ...row } = decodeMatch(stored);
  return byCode === 1 ? codePrincipal(row, now) : credentialPrincipal(row, now);
};

/** A signed-in panel: the cookie half and the header half of its credential, which the Node keeps as one digest. */
export type PanelSession = {
  readonly clientId: string;
  readonly cookie: string;
  readonly expiresAt: string;
  readonly pairingId: string;
  readonly role: PairingRole;
  readonly session: string;
};

/** The secret a panel request presents: both halves, in the order the Node minted them. */
export const panelSessionSecret = (cookie: string, session: string): string =>
  `${cookie}${PANEL_SECRET_SEPARATOR}${session}`;

/**
 * Redeems a one-time code for a panel session (#389): one new client ID per
 * sign-in, and a credential of two halves that lasts 12 hours. The redemption
 * is the single-use check, as for any client, and its receipt keeps neither
 * half.
 */
export const startPanelSession = (
  context: PairingRedeemContext,
  code: string,
): PanelSession => {
  const { database, mint, sampleNow } = context;
  const principal = resolvePairingSecret(database, code, sampleNow());
  if (principal.kind !== "code")
    throw refusal("A panel signs in with a one-time pairing code.");
  const id = mint.id();
  const halves = { cookie: mint.secret(), session: mint.secret() };
  const { clientId, expiresAt, pairingId, role } = redeemPairing(
    context,
    {
      clientId: `panel_${id}`,
      commandId: `command_panel_${id}`,
      pairingId: principal.pairingId,
    },
    {
      credential: panelSessionSecret(halves.cookie, halves.session),
      lifetimeMs: PANEL_SESSION_TTL_MS,
    },
  );
  return { ...halves, clientId, expiresAt, pairingId, role };
};

/**
 * Signs a panel out: revokes the pairing its session credential names, with a
 * receipt and an event like a person's revocation. A credential that no longer
 * resolves fails, so a second sign-out changes nothing.
 */
export const endPanelSession = (
  context: PairingRedeemContext,
  digest: string,
): PairingConfirmReceipt => {
  const principal = resolvePairingDigest(
    context.database,
    digest,
    context.sampleNow(),
  );
  if (principal.kind !== "credential")
    throw refusal("The panel session is not valid.");
  const { pairingId } = principal;
  const actorId = `pairing:${pairingId}`;
  const commandId = `command_panel_${context.mint.id()}`;
  return revokePairing(
    { ...context, actorId },
    {
      actorId,
      commandId,
      method: CONFIRM_METHOD,
      requestDigest: hash(canonicalJson({ actorId, commandId, pairingId })),
    },
    { pairingId, revision: revisionOf(context.database, pairingId) },
  );
};
