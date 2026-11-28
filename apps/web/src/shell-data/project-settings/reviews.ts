import type { Review } from "../../preview-shell/skills";

import type { ProjectPreview, ProjectReceipt } from "./commands";

const CONFIRM_LAST = "Nothing changes until you confirm.";

/** What a person confirms for a Project change, in the Node's preview's words. */
export const projectChangeReview = (preview: ProjectPreview): Review =>
  preview.method === "project.instructions.change.preview"
    ? {
        confirm: "Save instructions",
        description: `Every new Session in this Project reads the new text first. The Node writes it at revision ${String(BigInt(preview.expectedRevision) + 1n)}. ${CONFIRM_LAST}`,
        title: "Save the Project instructions?",
      }
    : {
        confirm: "Remove file",
        description: `${preview.paths.join(", ")} leaves the Project's knowledge: ${String(preview.fileCount)} files stay. ${CONFIRM_LAST}`,
        title: `Remove ${preview.paths.join(", ")}?`,
      };

/** The Node's receipt for a confirmed change, in words. */
export const projectChangeReceipt = (
  result: Pick<ProjectReceipt, "delivery" | "method" | "revision"> & {
    readonly receipt: Pick<ProjectReceipt["receipt"], "receiptId">;
  },
): string => {
  const done =
    result.method === "project.instructions.change.confirm"
      ? "Instructions saved"
      : "File removed";
  return `${result.delivery === "duplicate" ? "Already done" : done} at revision ${result.revision}. Receipt ${result.receipt.receiptId}.`;
};
