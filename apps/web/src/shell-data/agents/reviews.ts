import type {
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
} from "@maiaos/sdk";

import type { Review } from "../../preview-shell/skills";

const CONFIRM_LAST = "Nothing changes until you confirm.";

/** What a person confirms for an Agent change, in the Node's preview's words. */
export const agentChangeReview = ({
  change,
  current,
}: AgentsChangePreviewResult): Review => {
  const name = current?.spec.name ?? "the Agent";
  switch (change.kind) {
    case "create":
      return {
        confirm: "Create Agent",
        description: `The Node creates the Agent "${change.spec.name}" in this Project, with you accountable for it. ${CONFIRM_LAST}`,
        title: `Create ${change.spec.name}?`,
      };
    case "disable":
      return {
        confirm: "Disable for good",
        description: `${name} stops answering and its Routines stop running. This cannot be undone: the Node keeps a disabled Agent disabled. To bring it back, create a new Agent. ${CONFIRM_LAST}`,
        title: `Disable ${name}?`,
      };
    case "revise":
      return {
        confirm: "Rename",
        description: `${name} becomes "${change.spec.name}" at a new revision, in place of revision ${current?.revision ?? "?"}. ${CONFIRM_LAST}`,
        title: `Rename ${name}?`,
      };
  }
};

const DONE = {
  create: "Created",
  disable: "Disabled",
  revise: "Renamed",
} as const;

/** The Node's receipt for a confirmed change, in words. */
export const agentChangeReceipt = ({
  agent,
  delivery,
  kind,
  receipt,
}: Pick<AgentsChangeConfirmResult, "agent" | "delivery" | "kind"> & {
  readonly receipt: Pick<AgentsChangeConfirmResult["receipt"], "receiptId">;
}): string =>
  `${delivery === "duplicate" ? "Already done" : DONE[kind]}: ${agent.spec.name} is at revision ${agent.revision}. Receipt ${receipt.receiptId}.`;
