/**
 * The Agent changes a view may ask the Node for: `agents.change` knows a
 * creation, a revision of the whole spec and a final disable. Enabling a
 * disabled Agent, archiving and copying to another Project have no
 * operation, so no view offers them.
 */

import { changeSlot } from "../../node-flow";

import type { AgentDraft } from "./model";

export type AgentRequest =
  | { readonly agentId: string; readonly kind: "disable" }
  | { readonly agentId: string; readonly kind: "rename"; readonly name: string }
  | {
      readonly draft: AgentDraft;
      readonly kind: "create";
      readonly projectId: string;
    };

export const agentChange = changeSlot<AgentRequest>(
  "This page is not connected to a Node, so it cannot change an Agent.",
);

/** The CLI line for a change the page does not offer, by Agent. */
export const agentCliOf = {
  revise: (agentId: string) =>
    `maia agents revise ${agentId} --expected-revision <revision> …`,
} as const;
