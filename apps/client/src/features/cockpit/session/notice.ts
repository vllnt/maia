import type { SessionViewNotice } from "@maiaos/client-core/session-view";

const failureText = (
  notice: Extract<SessionViewNotice, { kind: "failed" }>,
): string => {
  if (notice.reason === "declined") return "Not sent.";
  if (notice.reason === "outcome_unknown")
    return "Not sure it went through. Send again to retry safely.";
  return `Couldn’t ${notice.action}${notice.code === undefined ? "" : ` (${notice.code})`}.`;
};

export const noticeText = (notice?: SessionViewNotice): string | undefined => {
  if (notice === undefined) return undefined;
  if (notice.kind === "settled") return "Reply received.";
  if (notice.kind === "still-running") return "Still working.";
  if (notice.kind === "accepted")
    return notice.action === "send" ? "Sent." : "Interrupted.";
  return failureText(notice);
};
