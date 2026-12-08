import { createHash } from "node:crypto";

import {
  PULL_REQUEST_TARGET_TYPE,
  pullRequestTargetId,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import { mergePull, readPull, readRepository } from "./code-host.js";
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

const mergeDigest = (
  actorId: string,
  input: Omit<Confirm, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      headRevision: input.headRevision,
      mergeMethod: input.mergeMethod,
      method: CONFIRM_METHOD,
      number: input.number,
      repository: input.repository,
    }),
  );

/** The open pull request at the head a Session's proposal pinned, when it pinned one, and the methods its repository allows. */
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
      mergeDigest(actorId, sealed),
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

const identityOf = (actorId: string, input: Confirm): ShipIdentity => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.pr-merge/command/v1",
        actorId,
        input.commandId,
        input.inputDigest,
      ]),
    )
    .digest("hex"),
});

const storedSchema = Schema.fromJsonString(
  Schema.Struct({ mergeRevision: Schema.String, url: Schema.String }),
);
type Stored = typeof storedSchema.Type;

const resultOf = (
  input: Confirm,
  stored: Stored,
  persisted: PersistedCommandResult,
): Merged => ({
  commandId: input.commandId,
  delivery: persisted.duplicate ? "duplicate" : "new",
  headRevision: input.headRevision,
  mergeMethod: input.mergeMethod,
  mergeRevision: stored.mergeRevision,
  method: CONFIRM_METHOD,
  number: input.number,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
  repository: input.repository,
  url: stored.url,
});

/**
 * The merge commit: the one the code host already made at the confirmed
 * head, which a retry after a lost answer records instead of merging again,
 * or a new merge at that head and no other.
 */
const mergeAtHead = Effect.fn("Merge.atHead")(function* (
  services: ShipServices,
  input: Confirm,
) {
  const pull = yield* readPull(
    services.host.rest,
    input.repository,
    input.number,
  );
  if (pull.headRevision !== input.headRevision)
    return yield* Effect.fail(headMoved());
  if (pull.mergeRevision !== undefined)
    return { mergeRevision: pull.mergeRevision, url: pull.url };
  if (pull.state !== "open") return yield* Effect.fail(notOpen());
  const mergeRevision = yield* mergePull(services.host.rest, input.repository, {
    headRevision: input.headRevision,
    mergeMethod: input.mergeMethod,
    number: input.number,
  });
  return { mergeRevision, url: pull.url };
});

/** The receipt and a `pr.merged` event, once the code host merged it. */
const recordMerge = (
  services: ShipServices,
  identity: ShipIdentity,
  merged: { readonly input: Confirm; readonly stored: Stored },
) => {
  const { input, stored } = merged;
  return services.store.record({
    ...identity,
    aggregateType: PR_MERGE_AGGREGATE,
    eventPayloadJson: JSON.stringify({
      headRevision: input.headRevision,
      mergeMethod: input.mergeMethod,
      mergeRevision: stored.mergeRevision,
      number: input.number,
      repository: input.repository,
    }),
    eventType: "pr.merged",
    resultJson: JSON.stringify(stored),
    targetId: pullRequestTargetId(input.repository, input.number),
    targetType: PULL_REQUEST_TARGET_TYPE,
  });
};

/**
 * Merges once a person confirmed the preview this Node minted, within its
 * expiry, at the head it showed, which the code host holds the merge to. A
 * command ID already used answers its first receipt.
 */
export const confirmMerge = Effect.fn("Merge.confirm")(function* (
  services: ShipServices,
  actorId: string,
  input: Confirm,
) {
  const identity = identityOf(actorId, input);
  const existing = yield* services.store.findReceipt(identity);
  if (existing !== undefined)
    return resultOf(
      input,
      Schema.decodeUnknownSync(storedSchema)(existing.resultJson),
      existing,
    );
  yield* requireSealed(services.store.previewProofs, input, noMatch);
  if (input.inputDigest !== mergeDigest(actorId, input))
    return yield* Effect.fail(noMatch());
  const stored = yield* mergeAtHead(services, input);
  const persisted = yield* recordMerge(services, identity, { input, stored });
  return resultOf(input, stored, persisted);
});
