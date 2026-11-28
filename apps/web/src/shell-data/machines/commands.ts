import type {
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewResult,
} from "@maiaos/sdk";

import { writeNode } from "../../connection";

/** Asks the Node what updating one Node would do: `node.update.apply.preview`. Nothing changes yet. */
export const previewUpdate = (node: string) =>
  writeNode<NodeUpdateApplyPreviewResult>((client, { commandId, options }) =>
    client.previewNodeUpdateApply({ commandId, node }, options),
  );

/**
 * Confirms a previewed update: `node.update.apply.confirm` repeats what the
 * preview bound (the Node, from and to, digest, proof, revision, expiry)
 * under the preview's own command ID, so a retry gets the same receipt.
 */
export const confirmUpdate = (preview: NodeUpdateApplyPreviewResult) =>
  writeNode<NodeUpdateApplyConfirmResult>(
    (client, { commandId, options }) =>
      client.confirmNodeUpdateApply(
        {
          commandId,
          from: preview.from,
          inputDigest: preview.inputDigest,
          node: preview.node,
          proof: preview.proof,
          revision: preview.revision,
          to: preview.to,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );
