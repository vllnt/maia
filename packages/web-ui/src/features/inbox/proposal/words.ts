import type { Approval } from "@maiaos/sdk";

import { busyText, type CommandFailure } from "../../../command/index.js";

/** What the Inbox calls a bot's proposal (B4). */
export const PROPOSAL_LABEL = "Bot proposal";

/** Where a bot's proposal stands, in the words of the screen, and the state its badge takes. */
export const PROPOSAL_STATUS: Readonly<
  Record<
    "confirmed" | "denied" | "expired" | "pending",
    { readonly label: string; readonly state: Approval["status"] }
  >
> = {
  confirmed: { label: "Approved", state: "approved" },
  denied: { label: "Denied", state: "denied" },
  expired: { label: "Expired", state: "expired" },
  pending: { label: "Waiting", state: "pending" },
};

/** The words for each code the Node refuses a decision on a proposal with. */
const PROPOSAL_REFUSED: ReadonlyMap<string, string> = new Map([
  [
    "approval_closed",
    "This proposal was already decided, so your decision was not recorded. It is read again below.",
  ],
  [
    "approval_expired",
    "This proposal expired, so your decision was not recorded. Ask the bot to propose it again.",
  ],
  [
    "approval_request_changed",
    "This proposal is no longer the one you read, so your decision was not recorded. It is read again below.",
  ],
]);

const proposalRefusedText = (code: string | undefined): string =>
  (code === undefined ? undefined : PROPOSAL_REFUSED.get(code)) ??
  `The Node refused this decision${code === undefined ? "" : ` (${code})`}, so nothing ran.`;

/** A failed decision on a proposal in the words a person reads. */
export const proposalFailureText = (failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "This proposal is gone or has changed on the Node, or the bot that made it was revoked, so your decision was not recorded. It is read again below.";
    case "denied":
      return "This session may not decide proposals on this Node.";
    case "offline":
      return "The Node did not answer. Your decision may or may not be recorded: retry sends the same decision again, and the Node records it once.";
    case "unavailable":
      return "This Node does not take decisions on proposals yet.";
    case "invalid":
    case "unknown":
      return proposalRefusedText(failure.code);
  }
};
