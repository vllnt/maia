import type { Approval } from "@maiaos/sdk";

import { busyText, type CommandFailure } from "../../../command/index.js";

/** What a request asks a person for, in the words of the screen. */
export const kindLabel = (kind: Approval["kind"]): string => {
  switch (kind) {
    case "command":
      return "Command";
    case "file_change":
      return "File change";
    case "question":
      return "Question";
    case "tool":
      return "Tool call";
  }
};

/** Where a request stands, in the words of the screen. */
export const STATUS_LABEL: Readonly<Record<Approval["status"], string>> = {
  answered: "Answered",
  approved: "Approved",
  cancelled: "Cancelled",
  denied: "Denied",
  expired: "Expired",
  pending: "Waiting",
};

/**
 * The words for each code the Node gives an answer to a request that is no
 * longer open as the person read it. After one of them the screen reads the
 * request again, so it shows how the request stands.
 */
const SETTLED_TEXT: ReadonlyMap<string, string> = new Map([
  [
    "approval_closed",
    "This request was already answered or closed, so your answer was not recorded. It is read again below.",
  ],
  [
    "approval_expired",
    "This request expired and the Node denied it for the worker, so your answer was not recorded. It is read again below.",
  ],
  [
    "approval_request_changed",
    "This request is no longer the one you read, so your answer was not recorded. It is read again below.",
  ],
]);

const settledText = (code: string | undefined): string | undefined =>
  code === undefined ? undefined : SETTLED_TEXT.get(code);

/** Whether a failed answer means the request changed under the person: read it again. */
export const changedUnderThem = (failure: CommandFailure): boolean =>
  failure.reason === "conflict" ||
  (failure.reason === "unknown" && settledText(failure.code) !== undefined);

/** A failed answer in the words a person reads. */
export const failureText = (failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "This request is gone or has changed on the Node, so your answer was not recorded. It is read again below.";
    case "denied":
      return "This session may not answer requests on this Node.";
    case "invalid":
      return "The Node did not accept the text. It may be too long, or hold characters the Node does not allow.";
    case "offline":
      return "The Node did not answer. Your answer may or may not be recorded: retry sends the same answer again, and the Node records it once.";
    case "unavailable":
      return "This Node does not take answers to requests yet.";
    case "unknown":
      return (
        settledText(failure.code) ?? "The Node could not record your answer."
      );
  }
};

/** What a request asks for, after its asker's name: "claude-code asks to run a command." */
const asksFor = (kind: Approval["kind"]): string => {
  switch (kind) {
    case "command":
      return "to run a command";
    case "file_change":
      return "to change files";
    case "question":
      return "you a question";
    case "tool":
      return "to call a tool";
  }
};

/** Who asks for what, in the words of the disclosure that says why the person decides. */
export const askedLine = ({
  executor,
  kind,
}: Pick<Approval, "executor" | "kind">): string =>
  `${executor} asks ${asksFor(kind)}.`;

/** The rule that asked, in full, or that the Node named none. */
export const ruleLine = (reason: string | undefined): string => {
  const written = reason?.trim() ?? "";
  return written === ""
    ? "The Node named no rule for this request."
    : `The rule that asked: ${written}`;
};
