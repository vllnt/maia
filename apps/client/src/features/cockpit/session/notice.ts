import { PLATFORM_DENIED } from "@maiaos/client-core/cockpit";
import type { SessionViewNotice } from "@maiaos/client-core/session-view";

const failureText = (
  notice: Extract<SessionViewNotice, { kind: "failed" }>,
): string => {
  if (notice.reason === "declined") return "Not sent.";
  // The Desktop gate stopped it before the Node; a retry reads it again.
  if (notice.code === PLATFORM_DENIED) return "Not sent. Try again.";
  if (notice.reason === "outcome_unknown")
    return "Not sure it went through. Send again to retry safely.";
  return `Couldn’t ${notice.action}${notice.code === undefined ? "" : ` (${notice.code})`}.`;
};

const ACCEPTED = {
  approve: "Approved.",
  deny: "Denied.",
  interrupt: "Interrupted.",
  send: "Sent.",
} as const;

export const noticeText = (notice?: SessionViewNotice): string | undefined => {
  if (notice === undefined) return undefined;
  if (notice.kind === "settled") return "Reply received.";
  if (notice.kind === "still-running") return "Still working.";
  if (notice.kind === "accepted") return ACCEPTED[notice.action];
  return failureText(notice);
};
