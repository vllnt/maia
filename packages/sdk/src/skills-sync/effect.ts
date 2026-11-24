import {
  type SkillsSyncConfirmParameters,
  type SkillsSyncConfirmResult,
  skillsSyncConfirmResultSchema,
  type SkillsSyncPreviewParameters,
  type SkillsSyncPreviewResult,
  skillsSyncPreviewResultSchema,
  type SkillsSyncShowParameters,
  type SkillsSyncShowResult,
  skillsSyncShowResultSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import {
  MAX_SKILLS_SYNC_NODES,
  type SkillsSyncFanOutConfirm,
  type SkillsSyncFanOutPreview,
  type SkillsSyncNodeConfirm,
  type SkillsSyncNodeFailure,
  type SkillsSyncNodePreview,
  type SkillsSyncNodeShown,
} from "./fan-out.js";
import type { SkillsSyncClient } from "./skills-sync.js";

type Change = SkillsSyncPreviewParameters["change"];

/** A response must answer the change the client sent: the same kind and, for a set, the same digest. */
const answers = (
  input: { readonly change: Change; readonly workspace: string },
  result: {
    readonly digest: string;
    readonly kind: string;
    readonly workspace: string;
  },
): boolean =>
  result.workspace === input.workspace &&
  result.kind === input.change.kind &&
  (input.change.kind === "rollback" ||
    result.digest === input.change.set.digest);

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The skills sync response did not match the request.",
    );
};

const parseConfirm = (value: unknown, input: SkillsSyncConfirmParameters) => {
  const result = skillsSyncConfirmResultSchema.parse(value);
  requireMatch(
    answers(input, result) &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

const parsePreview = (value: unknown, input: SkillsSyncPreviewParameters) => {
  const result = skillsSyncPreviewResultSchema.parse(value);
  requireMatch(
    answers(input, result) &&
      result.commandId === input.commandId &&
      result.workspace === input.workspace,
  );
  return result;
};

/** The digest-pinned skills set of one Node; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeSkillsSyncOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SkillsSyncClient, MaiaClientError | TError> => ({
  confirmSkillsSync: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "skills.sync.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewSkillsSync: (parameters, options) =>
    request(
      { method: "skills.sync.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showSkillsSync: (parameters, options) =>
    request(
      { method: "skills.sync.show", parameters },
      skillsSyncShowResultSchema,
      options,
    ),
});

/**
 * One named Node as the fan-out calls it. Each operation has its request
 * options bound, so a caller reaches the Node over any connection.
 */
export type SkillsSyncNode<TError = MaiaClientError, TContext = never> = {
  readonly confirm: (
    parameters: SkillsSyncConfirmParameters,
  ) => Effect.Effect<SkillsSyncConfirmResult, TError, TContext>;
  /** The caller's exact name for this Node, unique in one fan-out. */
  readonly node: string;
  readonly preview: (
    parameters: SkillsSyncPreviewParameters,
  ) => Effect.Effect<SkillsSyncPreviewResult, TError, TContext>;
  readonly show: (
    parameters: SkillsSyncShowParameters,
  ) => Effect.Effect<SkillsSyncShowResult, TError, TContext>;
};

/** A Node's skills sync client as a fan-out Node, with a fresh message ID for each request. */
export const skillsSyncNodeOf = <TError>(
  node: string,
  client: EffectClient<SkillsSyncClient, TError>,
  newId: () => string,
): SkillsSyncNode<TError> => ({
  confirm: (parameters) =>
    client.confirmSkillsSync(parameters, { messageId: newId() }),
  node,
  preview: (parameters) =>
    client.previewSkillsSync(parameters, { messageId: newId() }),
  show: (parameters) =>
    client.showSkillsSync(parameters, { messageId: newId() }),
});

/** D-141's bound on a fan-out: four Nodes at a time. */
const FAN_OUT_CONCURRENCY = 4;

const invalidNodes = (message: string) =>
  new MaiaClientError("invalid_request", message);

/** Every target is an exact Node name: at least one, a bounded number, none twice. Never `all`. */
const exactNodes = <TNode extends { readonly node: string }>(
  nodes: readonly TNode[],
): Effect.Effect<readonly TNode[], MaiaClientError> => {
  if (nodes.length === 0)
    return Effect.fail(invalidNodes("Name at least one Node."));
  if (nodes.length > MAX_SKILLS_SYNC_NODES)
    return Effect.fail(
      invalidNodes(`Name at most ${String(MAX_SKILLS_SYNC_NODES)} Nodes.`),
    );
  return new Set(nodes.map(({ node }) => node)).size === nodes.length
    ? Effect.succeed(nodes)
    : Effect.fail(invalidNodes("A Node is named twice."));
};

/** Asks each item's Node; one Node's failure is its own outcome and never hides another's. */
const askEach = <
  TItem extends { readonly node: string },
  TError,
  TContext,
  TOutcome,
>(
  items: readonly TItem[],
  ask: (item: TItem) => Effect.Effect<TOutcome, TError, TContext>,
): Effect.Effect<
  readonly (SkillsSyncNodeFailure<TError> | TOutcome)[],
  never,
  TContext
> =>
  Effect.forEach(
    items,
    (item) =>
      Effect.match(ask(item), {
        onFailure: (error): SkillsSyncNodeFailure<TError> => ({
          error,
          node: item.node,
          outcome: "failed",
        }),
        onSuccess: (outcome) => outcome,
      }),
    { concurrency: FAN_OUT_CONCURRENCY },
  );

/** Reads each named Node's pin and how its skills stand against it. */
export const showSkillsSyncFanOut = <TError, TContext>(
  nodes: readonly SkillsSyncNode<TError, TContext>[],
  parameters: SkillsSyncShowParameters,
): Effect.Effect<
  readonly SkillsSyncNodeShown<TError>[],
  MaiaClientError,
  TContext
> =>
  Effect.flatMap(exactNodes(nodes), (named) =>
    askEach(named, (node) =>
      Effect.map(
        node.show(parameters),
        (shown): SkillsSyncNodeShown<TError> => ({
          node: node.node,
          outcome: "shown",
          shown,
        }),
      ),
    ),
  );

/** One Node's standing, then its preview: the Node previews on its own state and writes nothing. */
const previewOn = <TError, TContext>(
  node: SkillsSyncNode<TError, TContext>,
  parameters: SkillsSyncPreviewParameters,
): Effect.Effect<SkillsSyncNodePreview<TError>, TError, TContext> =>
  Effect.gen(function* () {
    const shown = yield* node.show({ workspace: parameters.workspace });
    const preview = yield* node.preview(parameters);
    return {
      node: node.node,
      outcome: preview.plan.conflicts.length === 0 ? "ready" : "conflict",
      preview,
      standing: shown.state,
      tampered: shown.tampered,
    };
  });

/**
 * One preview per named Node, each Node on its own state and its own proof.
 * Every Node gets the same command ID, so a retry reuses each Node's key.
 * No Node writes anything. `ready` says every Node can take the change.
 */
export const previewSkillsSyncFanOut = <TError, TContext>(
  nodes: readonly SkillsSyncNode<TError, TContext>[],
  parameters: SkillsSyncPreviewParameters,
): Effect.Effect<SkillsSyncFanOutPreview<TError>, MaiaClientError, TContext> =>
  Effect.flatMap(exactNodes(nodes), (named) =>
    Effect.map(
      askEach(named, (node) => previewOn(node, parameters)),
      (previews) => ({
        nodes: previews,
        ready: previews.every(({ outcome }) => outcome === "ready"),
      }),
    ),
  );

/** Why a Node got nothing: its own conflict, no proof, or another Node's. */
const heldOf = <TError>(
  preview: SkillsSyncNodePreview<TError>,
): SkillsSyncNodeConfirm<TError> => {
  if (preview.outcome === "failed")
    return {
      error: preview.error,
      node: preview.node,
      outcome: "held",
      reason: "preview_failed",
    };
  return {
    node: preview.node,
    outcome: "held",
    reason: preview.outcome === "conflict" ? "conflict" : "fleet_held",
  };
};

/** The previews name the Nodes to confirm: one preview for each, and no other Node. */
const requireSameNodes = (
  nodes: readonly { readonly node: string }[],
  previews: readonly { readonly node: string }[],
): Effect.Effect<void, MaiaClientError> => {
  const named = new Set(previews.map(({ node }) => node));
  return named.size === previews.length &&
    named.size === nodes.length &&
    nodes.every(({ node }) => named.has(node))
    ? Effect.void
    : Effect.fail(
        invalidNodes("The previews do not name exactly the Nodes to confirm."),
      );
};

/** Confirms on one Node with the proof that Node gave at preview. */
const confirmOn = <TError, TContext>(
  sync: SkillsSyncNode<TError, TContext>,
  change: Change,
  preview: SkillsSyncPreviewResult,
): Effect.Effect<SkillsSyncNodeConfirm<TError>, TError, TContext> =>
  Effect.map(
    sync.confirm({
      change,
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      revision: preview.revision,
      validUntil: preview.validUntil,
      workspace: preview.workspace,
    }),
    (receipt) => ({ node: sync.node, outcome: "applied", receipt }),
  );

/** Each named Node paired with its proof; a Node that is not `ready` has none. */
const proofsOf = <TError, TContext>(
  nodes: readonly SkillsSyncNode<TError, TContext>[],
  previews: readonly SkillsSyncNodePreview<TError>[],
) =>
  nodes.flatMap((sync) => {
    const entry = previews.find(({ node }) => node === sync.node);
    return entry?.outcome === "ready"
      ? [{ node: sync.node, preview: entry.preview, sync }]
      : [];
  });

/**
 * Confirms a fan-out preview, each Node with the proof it gave. The fleet
 * moves together or not at all: when any Node is not `ready`, no Node gets
 * a confirmation and each reports why it stood down. Otherwise each Node
 * applies on its own and writes its own receipt. A Node that fails shows its
 * error, and a retry with the same command IDs reconciles it.
 */
export const confirmSkillsSyncFanOut = <TError, TContext>(
  nodes: readonly SkillsSyncNode<TError, TContext>[],
  input: {
    readonly change: Change;
    readonly preview: SkillsSyncFanOutPreview<TError>;
  },
): Effect.Effect<SkillsSyncFanOutConfirm<TError>, MaiaClientError, TContext> =>
  Effect.gen(function* () {
    const named = yield* exactNodes(nodes);
    yield* requireSameNodes(named, input.preview.nodes);
    const sends = proofsOf(named, input.preview.nodes);
    const results =
      sends.length === named.length
        ? yield* askEach(sends, ({ preview, sync }) =>
            confirmOn(sync, input.change, preview),
          )
        : input.preview.nodes.map((entry) => heldOf(entry));
    return {
      applied: results.every(({ outcome }) => outcome === "applied"),
      nodes: results,
    };
  });
