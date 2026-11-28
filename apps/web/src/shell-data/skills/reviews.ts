import type {
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
} from "@maiaos/sdk";

import { shortId } from "../../preview-shell/settings";
import type { Review } from "../../preview-shell/skills";

import { bytesOf } from "./view";

const ACTIONS = { add: "adds", remove: "removes", update: "updates" } as const;

/** What a person confirms for a rollback: the pin it restores and each Skill it touches. */
export const rollbackReview = (preview: SkillsSyncPreviewResult): Review => {
  const changes = preview.plan.changes.map(
    ({ action, name }) => `${ACTIONS[action]} ${name}`,
  );
  const conflicts = preview.plan.conflicts.map(({ name }) => name);
  return {
    ...(conflicts.length === 0
      ? {}
      : {
          blocked: `This Node has local edits the rollback would overwrite: ${conflicts.join(", ")}. The Node refuses to confirm while they stand.`,
        }),
    confirm: "Roll back",
    description: [
      `The Workspace set "${preview.workspace}" on this Node goes back to the pin ${shortId(preview.digest)}.`,
      changes.length === 0 ? "No Skill changes." : `It ${changes.join(", ")}.`,
      "Nothing changes until you confirm.",
    ].join(" "),
    title: "Roll back the Workspace set?",
  };
};

export const rollbackReceipt = (result: SkillsSyncConfirmResult): string =>
  `${result.replayed ? "Already rolled back" : "Rolled back"}: "${result.workspace}" pins ${shortId(result.digest)}. Receipt ${result.receiptId}.`;

/** What a person confirms for an instruction: the Agent, the revision it replaces, the new size. */
export const instructionReview = (
  preview: AgentsChangePreviewResult,
): Review => {
  const name = preview.current?.spec.name ?? preview.agentId;
  const text =
    preview.change.kind === "disable" ? "" : preview.change.spec.instruction;
  return {
    confirm: "Save the instruction",
    description: `${name} gets a new instruction of ${String(bytesOf(text))} bytes in place of revision ${preview.current?.revision ?? "?"}. Its next Session starts with it. Nothing changes until you confirm.`,
    title: `Change ${name}'s instruction?`,
  };
};

export const instructionReceipt = (result: AgentsChangeConfirmResult): string =>
  `${result.delivery === "duplicate" ? "Already saved" : "Saved"}: ${result.agent.spec.name} is at revision ${result.agent.revision}. Receipt ${result.receipt.receiptId}.`;
