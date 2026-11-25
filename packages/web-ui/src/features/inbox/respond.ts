import type { ApprovalRespondResult, LocalNodeClient } from "@maiaos/sdk";

import type { CommandCall } from "../../command/index.js";

/**
 * What a person decides about a request. `answer` is for a question alone and
 * `reason` for a denial alone: the Node refuses any other pairing.
 */
export type Decision =
  | { readonly answer: string; readonly decision: "answer" }
  | { readonly decision: "approve" | "approve_for_session" }
  | { readonly decision: "deny"; readonly reason?: string };

/** One answer: the request as the person read it (its identifier and digest), and the decision. */
export type Answer = Decision & {
  readonly approvalId: string;
  readonly requestDigest: string;
};

/** A denial, with the reason when the person wrote one: a blank reason is none. */
export const denial = (reason: string): Decision => {
  const written = reason.trim();
  return written === ""
    ? { decision: "deny" }
    : { decision: "deny", reason: written };
};

/** The answer to a question, or nothing while the text is blank. */
export const answering = (text: string): Decision | undefined => {
  const written = text.trim();
  return written === "" ? undefined : { answer: written, decision: "answer" };
};

/**
 * The SDK call of an answer, under the command's ID. The request digest binds
 * the answer to the text the person read: the Node refuses it if the request
 * differs. A retry sends the same command ID, so the Node records one answer.
 */
export const respondRun =
  (client: LocalNodeClient) =>
  (
    answer: Answer,
    { commandId, options }: CommandCall,
  ): Promise<ApprovalRespondResult> =>
    client.respondToApproval({ ...answer, commandId }, options);
