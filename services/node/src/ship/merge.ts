import {
  PR_MERGE_METHODS,
  PULL_REQUEST_TARGET_TYPE,
  pullRequestTargetId,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import { claimedBy, claimOf, decodeClaimed, underClaim } from "./claim.js";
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
import type { ShipClaim, ShipIdentity } from "./storage/index.js";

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

const otherMerge = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier holds another merge: its pull request or method differ.",
  );

const claimedHeadMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's head moved since this command claimed its merge; merge it under a new command.",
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

/** A merge command as its claim holds it: the confirmation without the preview's seal. */
const claimedSchema = Schema.fromJsonString(
  Schema.Struct({
    headRevision: Schema.String,
    mergeMethod: Schema.Literals(PR_MERGE_METHODS),
    number: Schema.Int,
    repository: Schema.String,
  }),
);

/**
 * The merge a claim holds for this pull request, by the method asked for,
 * at the head and on the branches the code host reads now; none without a
 * claim. Another pull request or method is other input; moved branches
 * fail as retargeted and a moved head as a claim that can no longer merge.
 */
const claimedMerge = Effect.fn("Merge.claimed")(function* (
  services: ShipServices,
  actorId: string,
  read: { readonly input: Preview; readonly pull: CodeHostPull },
) {
  const { input, pull } = read;
  const claim = yield* claimedBy(services, {
    actorId,
    commandId: input.commandId,
    method: CONFIRM_METHOD,
  });
  if (claim === undefined) return;
  const claimed = yield* decodeClaimed(claimedSchema, claim.inputJson);
  if (
    claimed.repository !== input.repository ||
    claimed.number !== input.number ||
    (input.mergeMethod ?? claimed.mergeMethod) !== claimed.mergeMethod
  )
    return yield* Effect.fail(otherMerge());
  if (claim.targetJson !== branchesJson(pull))
    return yield* Effect.fail(retargeted());
  if (claimed.headRevision !== pull.headRevision)
    return yield* Effect.fail(claimedHeadMoved());
  return claimed;
});

/**
 * The open pull request at the head and on the branches a Session's
 * proposal pinned, and the methods its repository allows. A command this
 * person claimed for this pull request may read it merged at the claimed
 * head: the merge an earlier attempt made, which its confirmation records.
 */
const readOpen = Effect.fn("Merge.readOpen")(function* (
  services: ShipServices,
  actorId: string,
  input: Preview,
) {
  const pull = yield* readPull(
    services.host.rest,
    input.repository,
    input.number,
  );
  const claimed = yield* claimedMerge(services, actorId, { input, pull });
  const mergedEarlier =
    claimed !== undefined && pull.mergeRevision !== undefined;
  if (pull.state !== "open" && !mergedEarlier)
    return yield* Effect.fail(notOpen());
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
  return { allowedMethods, claimed, pull };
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
  const opened = yield* readOpen(services, actorId, input);
  const { allowedMethods, claimed, pull } = opened;
  const asked = input.mergeMethod ?? claimed?.mergeMethod;
  const sealed = {
    commandId: input.commandId,
    headRevision: pull.headRevision,
    mergeMethod: yield* chooseMethod(asked, allowedMethods),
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

/** What the person confirmed, without the preview's seal: a new preview of the same command confirms the same command. */
const commandOf = (input: Confirm) => ({
  commandId: input.commandId,
  headRevision: input.headRevision,
  mergeMethod: input.mergeMethod,
  number: input.number,
  repository: input.repository,
});

/** The command's identity, so a replay with any field edited is other input. */
const identityOf = (actorId: string, input: Confirm): ShipIdentity => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: hash(
    canonicalJson(["maia.pr-merge/command/v3", actorId, commandOf(input)]),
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

/** The receipt's record of the merge commit at the confirmed head. */
const storedOf = (
  input: Confirm,
  pull: CodeHostPull,
  merge: Pick<Stored, "mergeRevision" | "outcome">,
): Stored => ({
  headRevision: input.headRevision,
  mergeMethod: input.mergeMethod,
  ...merge,
  number: input.number,
  repository: input.repository,
  url: pull.url,
});

/**
 * A merge an earlier attempt of this command made at the confirmed head
 * before a dropped connection hid its answer. Its claim must still hold the
 * branches the code host reads now.
 */
const landedEarlier = (
  claim: ShipClaim | undefined,
  input: Confirm,
  pull: CodeHostPull,
): Effect.Effect<string | undefined, NodeRuntimeError> => {
  if (claim !== undefined && claim.targetJson !== branchesJson(pull))
    return Effect.fail(retargeted());
  return Effect.succeed(
    claim !== undefined &&
      pull.mergeRevision !== undefined &&
      pull.headRevision === input.headRevision
      ? pull.mergeRevision
      : undefined,
  );
};

/** The sealed preview, unexpired, over the branches and the head the code host reads now. */
const requireConfirmed = (
  services: ShipServices,
  actorId: string,
  read: { readonly input: Confirm; readonly pull: CodeHostPull },
) => {
  const { input, pull } = read;
  return requireSealed(services.store.previewProofs, input, noMatch).pipe(
    Effect.andThen(
      input.inputDigest === mergeDigest(actorId, input, pull)
        ? Effect.void
        : Effect.fail(noMatch()),
    ),
    Effect.andThen(
      pull.headRevision === input.headRevision
        ? Effect.void
        : Effect.fail(headMoved()),
    ),
  );
};

/** The merge at the confirmed head, the one write a merge makes, under the command's claim. */
const writeMerge = (services: ShipServices, input: Confirm) =>
  underClaim(
    services,
    { commandId: input.commandId, landed: false },
    ({ start }) =>
      start.pipe(
        Effect.andThen(
          mergePull(services.host.rest, input.repository, {
            headRevision: input.headRevision,
            mergeMethod: input.mergeMethod,
            number: input.number,
          }),
        ),
      ),
  );

/**
 * Merges at the confirmed head under the command's claim. The receipt
 * names a merge someone else made at that head as observed, and nothing
 * writes.
 */
const mergeClaimed = Effect.fn("Merge.write")(function* (
  services: ShipServices,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
  read: { readonly claim?: ShipClaim; readonly pull: CodeHostPull },
) {
  const { identity, input } = command;
  const { claim, pull } = read;
  if (pull.mergeRevision !== undefined)
    return storedOf(input, pull, {
      mergeRevision: pull.mergeRevision,
      outcome: "observed",
    });
  if (pull.state !== "open") return yield* Effect.fail(notOpen());
  if (claim === undefined)
    yield* services.store.claim({
      identity,
      inputJson: canonicalJson(commandOf(input)),
      targetJson: branchesJson(pull),
    });
  const mergeRevision = yield* writeMerge(services, input);
  return storedOf(input, pull, { mergeRevision, outcome: "merged" });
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
 * The merge this command owes: the one an earlier attempt landed, else a
 * merge that needs the sealed preview of this command.
 */
const mergeOnce = Effect.fn("Merge.once")(function* (
  services: ShipServices,
  actorId: string,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
) {
  const { identity, input } = command;
  const claim = yield* claimOf(services, identity);
  const pull = yield* readPull(
    services.host.rest,
    input.repository,
    input.number,
  );
  const earlier = yield* landedEarlier(claim, input, pull);
  if (earlier !== undefined)
    return storedOf(input, pull, { mergeRevision: earlier, outcome: "merged" });
  yield* requireConfirmed(services, actorId, { input, pull });
  return yield* mergeClaimed(services, command, {
    ...(claim === undefined ? {} : { claim }),
    pull,
  });
});

/**
 * Merges once a person confirmed the preview this Node minted, within its
 * expiry, at the head and on the branches it showed. The confirmation holds
 * its command from the first read to the receipt, so a second one waits its
 * turn, and claims it before the code host sees a write. A retry records a
 * merge an earlier attempt landed against the claimed branches; any other
 * write needs a sealed preview. A command ID already used answers its first
 * receipt.
 */
export const confirmMerge = Effect.fn("Merge.confirm")(function* (
  services: ShipServices,
  actorId: string,
  input: Confirm,
) {
  const identity = identityOf(actorId, input);
  yield* services.store.hold(input.commandId);
  const existing = yield* services.store.findReceipt(identity);
  if (existing !== undefined) return resultOf(input.commandId, existing);
  const stored = yield* mergeOnce(services, actorId, { identity, input });
  return resultOf(
    input.commandId,
    yield* recordMerge(services, identity, stored),
  );
}, Effect.scoped);
