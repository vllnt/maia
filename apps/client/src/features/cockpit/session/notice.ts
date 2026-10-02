import type { SessionViewNotice } from "@maiaos/client-core/session-view";

const failureText = (
  notice: Extract<SessionViewNotice, { kind: "failed" }>,
): string => {
  if (notice.reason === "declined")
    return `The ${notice.action} was declined in the confirmation dialog; nothing was sent.`;
  if (notice.reason === "outcome_unknown")
    return `The ${notice.action} outcome is unknown. Send again to repeat the same command.`;
  return `The Node refused the ${notice.action}${notice.code === undefined ? "" : ` (${notice.code})`}.`;
};

export const noticeText = (notice?: SessionViewNotice): string | undefined => {
  if (notice === undefined) return undefined;
  if (notice.kind === "settled" || notice.kind === "still-running")
    return notice.kind === "settled"
      ? "A turn settled."
      : "Still running; wait again or interrupt.";
  if (notice.kind === "accepted")
    return notice.action === "send"
      ? "Sent. The Node queued the turn."
      : "Interrupt accepted.";
  return failureText(notice);
};
