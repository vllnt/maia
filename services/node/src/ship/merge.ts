import {
  PR_MERGE_METHODS,
  PULL_REQUEST_TARGET_TYPE,
  pullRequestTargetId,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import {
  type CodeHostPull,
  mergePull,
  readPull,
  readRepository,
} from "./code-host.js";
import {
  PR_MERGE_AGGREGATE,
  type ShipInput,
  type ShipResult,
  type ShipServices,
} from "./contract.js";
import { requireSealed, sealPreview } from "./seal.js";
import type { ShipIdentity } from "./storage/index.js";

const CONFIRM_METHOD = "pr.merge.confirm";

type Preview = ShipInput<"pr.merge.preview">;
type Confirm = ShipInput<"pr.merge.confirm">;
type MergeMethod = Confirm["mergeMethod"];
type Merged = Extract<ShipResult, { readonly method: typeof CONFIRM_METHOD }>;

const notOpen = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request is not open; the code host merges an open one.",
  );

const headMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's head moved since it was read; preview the merge again.",
    true,
  );

const methodRefused = (method: string, allowed: readonly string[]) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The repository does not allow a ${method} merge; it allows ${allowed.join(", ")}.`,
  );

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The merge confirmation no longer matches its preview or has expired.",
  );

const retargeted = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's base or head branch changed since it was proposed; propose the merge again.",
  );

/** The branches a merge binds: the base it lands in and the head it takes. */
type Branches = Pick<CodeHostPull, "base" | "head">;

const branchesJson = ({ base, head }: Branches): string =>
  canonicalJson({ base, head });

/** What a preview seals and its confirmation repeats, with the branches the Node read. */
const mergeDigest = (
  actorId: string,
  input: Omit<Confirm, "inputDigest" | "proof" | "validUntil">,
  { base, head }: Branches,
): string =>
  hash(
    canonicalJson({
      actorId,
      base,
      commandId: input.commandId,
      head,
      headRevision: input.headRevision,
      mergeMethod: input.mergeMethod,
      method: CONFIRM_METHOD,
      number: input.number,
      repository: input.repository,
    }),
  );

/** The open pull request at the head and on the branches a Session's proposal pinned, and the methods its repository allows. */
const readOpen = Effect.fn("Merge.readOpen")(function* (
  services: ShipServices,
  input: Preview,
) {
  const pull = yield* readPull(
    services.host.rest,
    input.repository,
    input.number,
  );
  if (pull.state !== "open") return yield* Effect.fail(notOpen());
  if ((input.expectedHeadRevision ?? pull.headRevision) !== pull.headRevision)
    return yield* Effect.fail(headMoved());
  if (
    (input.expectedBase ?? pull.base) !== pull.base ||
    (input.expectedHead ?? pull.head) !== pull.head
  )
    return yield* Effect.fail(retargeted());
  const { allowedMethods } = yield* readRepository(
    services.host.rest,
    input.repository,
  );
  return { allowedMethods, pull };
});

/** The method asked for when the repository allows it, else squash when allowed, else the first allowed. */
const chooseMethod = (
  asked: Preview["mergeMethod"],
  allowed: readonly MergeMethod[],
) => {
  const chosen = asked ?? (allowed.includes("squash") ? "squash" : allowed[0]);
  return chosen !== undefined && allowed.includes(chosen)
    ? Effect.succeed(chosen)
    : Effect.fail(methodRefused(asked ?? "default", allowed));
};

/**
 * The open pull request a confirmation would merge, as the code host reads
 * it now, with the method it would use.
 */
export const previewMerge = Effect.fn("Merge.preview")(function* (
  services: ShipServices,
  actorId: string,
  input: Preview,
) {
  const { allowedMethods, pull } = yield* readOpen(services, input);
  const sealed = {
    commandId: input.commandId,
    headRevision: pull.headRevision,
    mergeMethod: yield* chooseMethod(input.mergeMethod, allowedMethods),
    number: input.number,
    repository: input.repository,
  };
  return {
    ...sealed,
    ...(yield* sealPreview(
      services.store.previewProofs,
      mergeDigest(actorId, sealed, pull),
    )),
    allowedMethods,
    base: pull.base,
    head: pull.head,
    mergeState: pull.mergeState,
    method: "pr.merge.preview",
    title: pull.title.slice(0, 1024) || `#${String(pull.number)}`,
    url: pull.url,
  } satisfies ShipResult;
});

/** The command's identity: the whole confirmation, so a replay with any field edited is other input. */
const identityOf = (actorId: string, input: Confirm): ShipIdentity => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: hash(
    canonicalJson(["maia.pr-merge/command/v2", actorId, input]),
  ),
});

const storedSchema = Schema.fromJsonString(
  Schema.Struct({
    headRevision: Schema.String,
    mergeMethod: Schema.Literals(PR_MERGE_METHODS),
    mergeRevision: Schema.String,
    number: Schema.Int,
    outcome: Schema.Literals(["merged", "observed"]),
    repository: Schema.String,
    url: Schema.String,
  }),
);
type Stored = typeof storedSchema.Type;

/** The answer from the receipt alone, the first or a replay. */
const resultOf = (
  commandId: string,
  persisted: PersistedCommandResult,
): Merged => ({
  ...Schema.decodeUnknownSync(storedSchema)(persisted.resultJson),
  commandId,
  delivery: persisted.duplicate ? "duplicate" : "new",
  method: CONFIRM_METHOD,
  receipt: commandReceiptFromPersisted(commandId, persisted),
});

/**
 * The merge commit: a new merge at the confirmed head and no other, or the
 * one the code host already holds at that head. An earlier attempt of this
 * command may have made that one before a dropped connection hid its
 * answer; on the first
 * attempt someone else made it, and the receipt says observed.
 */
const mergeAtHead = Effect.fn("Merge.atHead")(function* (
  services: ShipServices,
  input: Confirm,
  read: { readonly pull: CodeHostPull; readonly retry: boolean },
) {
  const { pull, retry } = read;
  if (pull.headRevision !== input.headRevision)
    return yield* Effect.fail(headMoved());
  const merged = (mergeRevision: string, outcome: Stored["outcome"]) =>
    ({
      headRevision: input.headRevision,
      mergeMethod: input.mergeMethod,
      mergeRevision,
      number: input.number,
      outcome,
      repository: input.repository,
      url: pull.url,
    }) satisfies Stored;
  if (pull.mergeRevision !== undefined)
    return merged(pull.mergeRevision, retry ? "merged" : "observed");
  if (pull.state !== "open") return yield* Effect.fail(notOpen());
  const mergeRevision = yield* mergePull(services.host.rest, input.repository, {
    headRevision: input.headRevision,
    mergeMethod: input.mergeMethod,
    number: input.number,
  });
  return merged(mergeRevision, "merged");
});

/** The receipt and a `pr.merged` event, once the code host holds the merge. */
const recordMerge = (
  services: ShipServices,
  identity: ShipIdentity,
  stored: Stored,
) =>
  services.store.record({
    ...identity,
    aggregateType: PR_MERGE_AGGREGATE,
    eventPayloadJson: JSON.stringify({
      headRevision: stored.headRevision,
      mergeMethod: stored.mergeMethod,
      mergeRevision: stored.mergeRevision,
      number: stored.number,
      outcome: stored.outcome,
      repository: stored.repository,
    }),
    eventType: "pr.merged",
    resultJson: JSON.stringify(stored),
    targetId: pullRequestTargetId(stored.repository, stored.number),
    targetType: PULL_REQUEST_TARGET_TYPE,
  });

/**
 * Claims the command for this confirmation: the first attempt needs the
 * sealed preview and its digest over the branches read now; a retry needs
 * the branches its claim holds.
 */
const claimMerge = Effect.fn("Merge.claim")(function* (
  services: ShipServices,
  actorId: string,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
) {
  const { identity, input } = command;
  const earlier = yield* services.store.findClaim(identity);
  if (earlier === undefined)
    yield* requireSealed(services.store.previewProofs, input, noMatch);
  const pull = yield* readPull(
    services.host.rest,
    input.repository,
    input.number,
  );
  if (
    earlier === undefined &&
    input.inputDigest !== mergeDigest(actorId, input, pull)
  )
    return yield* Effect.fail(noMatch());
  const claim = yield* services.store.claim({
    identity,
    targetId: pullRequestTargetId(input.repository, input.number),
    targetJson: branchesJson(pull),
    targetType: PULL_REQUEST_TARGET_TYPE,
  });
  if (claim.targetJson !== branchesJson(pull))
    return yield* Effect.fail(retargeted());
  return { pull, retry: claim.retry };
});

/**
 * Merges once a person confirmed the preview this Node minted, within its
 * expiry, at the head and on the branches it showed. The confirmation
 * claims its command before the code host sees a write, so a second one
 * waits its turn and a retry finishes against the claimed branches. A
 * command ID already used answers its first receipt.
 */
export const confirmMerge = Effect.fn("Merge.confirm")(function* (
  services: ShipServices,
  actorId: string,
  input: Confirm,
) {
  const identity = identityOf(actorId, input);
  const existing = yield* services.store.findReceipt(identity);
  if (existing !== undefined) return resultOf(input.commandId, existing);
  const claimed = yield* claimMerge(services, actorId, { identity, input });
  const stored = yield* mergeAtHead(services, input, claimed);
  return resultOf(
    input.commandId,
    yield* recordMerge(services, identity, stored),
  );
}, Effect.scoped);
