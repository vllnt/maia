import type {
  NodeUpdatePauseResult,
  NodeUpdatePolicySetResult,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { writeNode } from "../../connection";
import type { PolicyChange } from "../release";

/** The Node's preview of a rollback: what a confirmation repeats. */
export type RollbackPreview = NodeUpdateRollbackPreviewResult;

/** The Node's receipt for a confirmed rollback. */
export type RollbackReceipt = NodeUpdateRollbackConfirmResult;

/** Pauses the updater on the Node's machine: `node.update.pause`. A reversible hold; the reason shows beside it. */
export const pauseUpdates = (reason: string) => {
  const text = reason.trim();
  return writeNode<NodeUpdatePauseResult>((client, { commandId, options }) =>
    client.pauseNodeUpdate(
      { commandId, ...(text === "" ? {} : { reason: text }) },
      options,
    ),
  );
};

/** Lets the updater run again: `node.update.resume`. */
export const resumeUpdates = () =>
  writeNode<NodeUpdateResumeResult>((client, { commandId, options }) =>
    client.resumeNodeUpdate({ commandId }, options),
  );

/** Asks the Node what a rollback of one Node would do: `node.update.rollback.preview`. Nothing changes yet. */
export const previewRollback = (node: string) =>
  writeNode<RollbackPreview>((client, { commandId, options }) =>
    client.previewNodeUpdateRollback({ commandId, node }, options),
  );

/**
 * Confirms a previewed rollback: `node.update.rollback.confirm` repeats what
 * the preview bound (the Node, the version it leaves, the digest, the proof,
 * the revision and the expiry) under the preview's own command ID.
 */
export const confirmRollback = (preview: RollbackPreview) =>
  writeNode<RollbackReceipt>(
    (client, { commandId, options }) =>
      client.confirmNodeUpdateRollback(
        {
          commandId,
          from: preview.from,
          inputDigest: preview.inputDigest,
          node: preview.node,
          proof: preview.proof,
          revision: preview.revision,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

/**
 * Sets the update policy: `node.update.policy.set` with the revision the page
 * read, so the Node refuses it when the policy changed since. Whatever the
 * Node answers, `reread` runs after it, so the page shows the policy the Node
 * now holds and never the one it asked for; a refusal keeps the Node's words.
 */
export const changePolicy = (change: PolicyChange, reread: () => void) =>
  writeNode<NodeUpdatePolicySetResult>((client, { commandId, options }) =>
    client.setNodeUpdatePolicy({ commandId, ...change }, options),
  ).pipe(Effect.ensuring(Effect.sync(reread)));
