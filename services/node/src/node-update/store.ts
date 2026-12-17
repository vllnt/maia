import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { DateTime } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

// Pause and resume share one stream, whose revision `show` reports. Each
// Node's rollback and each Node's update request have a stream of their own,
// so a pause never stales a preview and a confirmed request stales the
// previews of its kind that came before it. The update policy has its own
// stream too, so a policy change and a pause or request never stale each
// other.
const UPDATE_STREAM = { aggregateId: "update", aggregateType: "node" } as const;
const POLICY_STREAM = {
  aggregateId: "update-policy",
  aggregateType: "node",
} as const;
const PREVIEW_TTL_MS = 30_000;

export type PauseMethod = "node.update.pause" | "node.update.resume";
const POLICY_METHOD = "node.update.policy.set";

/** What a person repeats to confirm a rollback: the Node, the version it leaves, the revision the preview saw and the proof of the Node's preview. */
export type RollbackConfirmation = {
  readonly commandId: string;
  readonly from: string;
  readonly inputDigest: string;
  readonly node: string;
  readonly proof: string;
  readonly revision: string;
  readonly validUntil: string;
};

/** What a person repeats to confirm an update: a rollback's, plus the version to install. */
export type ApplyConfirmation = RollbackConfirmation & {
  readonly to: string;
};

/** Either confirmation: a rollback has no version to install. */
type Confirmation = RollbackConfirmation & { readonly to?: string };

/** `proofKey` keys the proofs; the Node makes it once and never stores it. */
export type NodeUpdateStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

/** The two halves of recording a command: the receipt a retry replays, found before the caller applies anything, and the commit after the caller has applied it. */
export type Receipt = {
  readonly commit: (context: NodeUpdateStoreContext) => PersistedCommandResult;
  readonly find: (
    context: NodeUpdateStoreContext,
  ) => ReturnType<typeof findPersistedCommand>;
};

/** What sets the two requests a person confirms for a Node apart: the stream, the receipt's method, the event and the noun a refusal uses. */
type Kind = {
  readonly eventType: string;
  readonly method: string;
  readonly noun: string;
  readonly stream: string;
};

const ROLLBACK: Kind = {
  eventType: "node.update.rollback-requested",
  method: "node.update.rollback.confirm",
  noun: "rollback",
  stream: "update-rollback",
};

const APPLY: Kind = {
  eventType: "node.update.apply-requested",
  method: "node.update.apply.confirm",
  noun: "update",
  stream: "update-apply",
};

const streamOf = (kind: Kind, node: string) =>
  ({ aggregateId: `${kind.stream}-${node}`, aggregateType: "node" }) as const;

/** The revision of the pause stream, 0 before the first pause or resume. */
export const readUpdateRevision = (database: DatabaseSync): string =>
  getAggregateRevision(database, UPDATE_STREAM) ?? "0";

const readRevision = (
  database: DatabaseSync,
  kind: Kind,
  node: string,
): string => getAggregateRevision(database, streamOf(kind, node)) ?? "0";

/** The version to install, which an update carries and a rollback does not. */
const versionOf = ({ to }: { readonly to?: string }) =>
  to === undefined ? {} : { to };

const identityOf = (
  context: NodeUpdateStoreContext,
  {
    commandId,
    input,
    method,
  }: Record<"commandId" | "method", string> & { readonly input: unknown },
) => ({
  actorId: context.actorId,
  commandId,
  method,
  requestDigest: hash(
    canonicalJson({ actorId: context.actorId, commandId, input, method }),
  ),
});

export type PauseCommand = {
  readonly commandId: string;
  readonly method: PauseMethod;
  readonly reason?: string;
};

const pauseIdentity = (
  context: NodeUpdateStoreContext,
  { commandId, method, reason }: PauseCommand,
) => identityOf(context, { commandId, input: { reason }, method });

/** A pause or resume receipt a retry replays; undefined when the command is new. */
export const findPauseReceipt = (
  context: NodeUpdateStoreContext,
  command: PauseCommand,
): PersistedCommandResult | undefined =>
  findPersistedCommand(context.database, pauseIdentity(context, command));

/** Commits the receipt of a pause or resume the caller has applied. */
export const commitPause = (
  context: NodeUpdateStoreContext,
  command: PauseCommand,
): PersistedCommandResult => {
  const { method, reason } = command;
  const paused = method === "node.update.pause";
  return commitCommand(
    context.database,
    {
      ...pauseIdentity(context, command),
      ...UPDATE_STREAM,
      eventPayloadJson: JSON.stringify(reason === undefined ? {} : { reason }),
      eventType: paused ? "node.update.paused" : "node.update.resumed",
      expectedRevision: BigInt(readUpdateRevision(context.database)),
      resultJson: JSON.stringify(
        reason === undefined ? { paused } : { paused, reason },
      ),
      targetId: UPDATE_STREAM.aggregateId,
      targetType: UPDATE_STREAM.aggregateType,
    },
    context.sampleNow(),
  );
};

/** The revision of the policy stream, 0 before the first change. */
export const readPolicyRevision = (database: DatabaseSync): string =>
  getAggregateRevision(database, POLICY_STREAM) ?? "0";

/** A policy change: the word, and the revision of the policy stream the caller read. */
export type PolicyCommand = {
  readonly commandId: string;
  readonly revision: string;
  readonly value: string;
};

const policyIdentity = (
  context: NodeUpdateStoreContext,
  { commandId, revision, value }: PolicyCommand,
) =>
  identityOf(context, {
    commandId,
    input: { revision, value },
    method: POLICY_METHOD,
  });

/** The receipt a retry replays. A new change must start from the stream's current revision, so a stale one fails before the file changes. */
export const findPolicyReceipt = (
  context: NodeUpdateStoreContext,
  command: PolicyCommand,
): PersistedCommandResult | undefined => {
  const prior = findPersistedCommand(
    context.database,
    policyIdentity(context, command),
  );
  if (
    prior === undefined &&
    command.revision !== readPolicyRevision(context.database)
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The update policy changed after this revision was read; read it again.",
      true,
    );
  return prior;
};

/** Commits the receipt of a policy change the caller has applied; the commit is the compare-and-set on the revision the caller read. */
export const commitPolicy = (
  context: NodeUpdateStoreContext,
  command: PolicyCommand,
): PersistedCommandResult => {
  const result = JSON.stringify({ value: command.value });
  return commitCommand(
    context.database,
    {
      ...policyIdentity(context, command),
      ...POLICY_STREAM,
      eventPayloadJson: result,
      eventType: "node.update.policy-set",
      expectedRevision: BigInt(command.revision),
      resultJson: result,
      targetId: POLICY_STREAM.aggregateId,
      targetType: POLICY_STREAM.aggregateType,
    },
    context.sampleNow(),
  );
};

/** The digest and proof a preview mints: the digest binds the operation, actor, command, Node, versions and revision; the proof adds the expiry. */
const seal = (
  context: NodeUpdateStoreContext,
  kind: Kind,
  input: Omit<Confirmation, "inputDigest" | "proof">,
) => {
  const inputDigest = hash(
    canonicalJson({
      actorId: context.actorId,
      commandId: input.commandId,
      from: input.from,
      method: kind.method,
      node: input.node,
      revision: input.revision,
      ...versionOf(input),
    }),
  );
  const proof = createHmac("sha256", context.proofKey)
    .update(`${inputDigest}\n${input.validUntil}`)
    .digest("base64url");
  return { inputDigest, proof };
};

/** Nothing persists: the Node verifies the proof again when the confirmation arrives. */
const preview = <
  TInput extends Pick<Confirmation, "commandId" | "from" | "node" | "to">,
>(
  context: NodeUpdateStoreContext,
  kind: Kind,
  input: TInput,
) => {
  const bound = {
    ...input,
    revision: readRevision(context.database, kind, input.node),
    validUntil: DateTime.formatIso(
      DateTime.add(DateTime.makeUnsafe(context.sampleNow()), {
        milliseconds: PREVIEW_TTL_MS,
      }),
    ),
  };
  return { ...bound, ...seal(context, kind, bound) };
};

const staleConfirmation = ({ noun }: Kind) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The ${noun} confirmation no longer matches its preview, has expired or follows a newer ${noun}; preview it again.`,
  );

/** A new confirmation must carry what a preview mints for this actor, must not have expired and must start from the Node's current revision. */
const requireMatch = (
  context: NodeUpdateStoreContext,
  kind: Kind,
  request: Confirmation,
): void => {
  const sealed = seal(context, kind, request);
  if (
    request.inputDigest !== sealed.inputDigest ||
    request.proof.length !== sealed.proof.length ||
    !timingSafeEqual(Buffer.from(request.proof), Buffer.from(sealed.proof)) ||
    context.sampleNow() >= request.validUntil ||
    request.revision !== readRevision(context.database, kind, request.node)
  )
    throw staleConfirmation(kind);
};

const requestIdentity = (
  context: NodeUpdateStoreContext,
  kind: Kind,
  request: Confirmation,
) =>
  identityOf(context, {
    commandId: request.commandId,
    input: {
      from: request.from,
      inputDigest: request.inputDigest,
      node: request.node,
      proof: request.proof,
      revision: request.revision,
      validUntil: request.validUntil,
      ...versionOf(request),
    },
    method: kind.method,
  });

/** The receipt a retry replays, even after the proof expires. A new confirmation must match its preview. */
const findRequestReceipt = (
  context: NodeUpdateStoreContext,
  kind: Kind,
  request: Confirmation,
): PersistedCommandResult | undefined => {
  const prior = findPersistedCommand(
    context.database,
    requestIdentity(context, kind, request),
  );
  if (prior === undefined) requireMatch(context, kind, request);
  return prior;
};

/** Commits the receipt of a request the caller has applied; the commit is the compare-and-set on the preview's revision. */
const commitRequest = (
  context: NodeUpdateStoreContext,
  kind: Kind,
  request: Confirmation,
): PersistedCommandResult => {
  const stream = streamOf(kind, request.node);
  const result = JSON.stringify({
    from: request.from,
    node: request.node,
    ...versionOf(request),
  });
  return commitCommand(
    context.database,
    {
      ...requestIdentity(context, kind, request),
      ...stream,
      eventPayloadJson: result,
      eventType: kind.eventType,
      expectedRevision: BigInt(request.revision),
      resultJson: result,
      targetId: stream.aggregateId,
      targetType: stream.aggregateType,
    },
    context.sampleNow(),
  );
};

const receiptOf = (kind: Kind, request: Confirmation): Receipt => ({
  commit: (context) => commitRequest(context, kind, request),
  find: (context) => findRequestReceipt(context, kind, request),
});

/** A rollback preview: the Node, the version it leaves, the revision of its rollback stream and the proof. */
export const previewRollback = (
  context: NodeUpdateStoreContext,
  input: {
    readonly commandId: string;
    readonly from: string;
    readonly node: string;
  },
): RollbackConfirmation => preview(context, ROLLBACK, input);

/** An update preview: a rollback preview's fields and the version to install, on the update stream of the Node. */
export const previewApply = (
  context: NodeUpdateStoreContext,
  input: {
    readonly commandId: string;
    readonly from: string;
    readonly node: string;
    readonly to: string;
  },
): ApplyConfirmation => preview(context, APPLY, input);

export const pauseReceipt = (command: PauseCommand): Receipt => ({
  commit: (context) => commitPause(context, command),
  find: (context) => findPauseReceipt(context, command),
});

export const policyReceipt = (command: PolicyCommand): Receipt => ({
  commit: (context) => commitPolicy(context, command),
  find: (context) => findPolicyReceipt(context, command),
});

export const rollbackReceipt = (request: RollbackConfirmation): Receipt =>
  receiptOf(ROLLBACK, request);

export const applyReceipt = (request: ApplyConfirmation): Receipt =>
  receiptOf(APPLY, request);
