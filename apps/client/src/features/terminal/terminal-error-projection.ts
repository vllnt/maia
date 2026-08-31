import { terminalErrorReason } from "./terminal-session-command.ts";

export type TerminalErrorContext =
  "binding" | "connection" | "controller" | "mutation";

const unknownMessage: Record<TerminalErrorContext, string> = {
  binding: "The terminal could not be attached to the local Maia node.",
  connection: "The terminal session could not be verified.",
  controller: "Input control could not be verified.",
  mutation: "The terminal operation failed closed.",
};

/**
 * Projects typed transport failures into a small Maia-owned vocabulary.
 * Native, SDK, system, path, and credential messages are never rendered.
 */
export const projectTerminalOperatorError = (
  error: unknown,
  context: TerminalErrorContext,
): string => {
  switch (terminalErrorReason(error)) {
    case "bounds_exceeded":
      return "The request exceeded a Desktop safety limit.";
    case "cancelled":
      return "The request was cancelled before dispatch.";
    case "denied":
      return "The Maia node denied the request.";
    case "offline":
      return "The local Maia node is unavailable.";
    case "outcome_unknown":
      return "The request may have been dispatched; recovery is required before retrying.";
    case "protocol_rejected":
      return "The node response could not be verified.";
    case "stale":
      return "This terminal changed; reconnect before continuing.";
    case "timed_out":
      return "The Maia node did not respond before the bounded deadline.";
    default:
      return unknownMessage[context];
  }
};
