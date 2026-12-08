import type {
  ProjectLinksChangeConfirmResult,
  ProjectLinkTarget,
} from "@maiaos/sdk";

import type { Review } from "../../preview-shell/skills";

import type { LinkPreview } from "./commands";

const CONFIRM_LAST = "Nothing changes until you confirm.";

/** A link target in a person's words: `owner/name on host`, or the folder and its label. */
export const targetWords = (target: ProjectLinkTarget): string => {
  if (target.kind === "repo") return `${target.repository} on ${target.host}`;
  return target.label === undefined
    ? target.path
    : `${target.path} (${target.label})`;
};

/** What a person confirms for a link change, in the words of the preview the machine's Node issued. */
export const linkChangeReview = ({ machine, preview }: LinkPreview): Review => {
  const { change, current } = preview;
  if (change.kind === "link")
    return {
      confirm: "Link",
      description: `The Node on ${machine.label} keeps this link for the Project${change.target.kind === "folder" ? ", having found the folder on its own machine" : ""}. The link grants no access by itself. ${CONFIRM_LAST}`,
      title: `Link ${targetWords(change.target)}?`,
    };
  const words =
    current === undefined ? change.linkId : targetWords(current.target);
  return {
    confirm: "Unlink",
    description: `The Node on ${machine.label} ends this link at revision ${change.expectedRevision}; the repository or folder itself stays as it is. ${CONFIRM_LAST}`,
    title: `Unlink ${words}?`,
  };
};

/** The Node's receipt for a confirmed link change, in words. */
export const linkChangeReceipt = (
  result: Pick<ProjectLinksChangeConfirmResult, "delivery" | "kind"> & {
    readonly link: Pick<ProjectLinksChangeConfirmResult["link"], "revision">;
    readonly receipt: Pick<
      ProjectLinksChangeConfirmResult["receipt"],
      "receiptId"
    >;
  },
): string => {
  const done = result.kind === "link" ? "Linked" : "Unlinked";
  return `${result.delivery === "duplicate" ? "Already done" : done} at revision ${result.link.revision}. Receipt ${result.receipt.receiptId}.`;
};
