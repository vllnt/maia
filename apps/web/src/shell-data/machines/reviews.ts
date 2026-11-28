import type {
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewResult,
} from "@maiaos/sdk";

import type { Review } from "../../preview-shell/settings/machines";

/** What a person confirms for an update: the Node, and from which release to which. */
export const updateReview = (
  preview: NodeUpdateApplyPreviewResult,
): Review => ({
  confirm: `Update to ${preview.to}`,
  description: `The updater on the home machine installs Maia ${preview.to} on ${preview.node} in place of ${preview.from} at its next run. Nothing changes until you confirm.`,
  title: `Update ${preview.node}?`,
});

export const updateReceipt = (result: NodeUpdateApplyConfirmResult): string =>
  `${result.replayed ? "Already requested" : "Requested"}: ${result.node} from ${result.from} to ${result.to}. Receipt ${result.receiptId}.`;
