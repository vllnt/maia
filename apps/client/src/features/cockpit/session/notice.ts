import { PLATFORM_DENIED } from "@maiaos/client-core/cockpit";
import type { SessionViewNotice } from "@maiaos/client-core/session-view";

const failureText = (
  notice: Extract<SessionViewNotice, { kind: "failed" }>,
): string => {
  if (notice.reason === "declined") return "Not sent.";
  // The Desktop bridge stopped it before the Node; a retry reads it again.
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

/** An approval the Node settled already, or settled other than asked. */
const SETTLED = {
  answered: "Already answered.",
  approved: "Already approved.",
  cancelled: "Already cancelled.",
  denied: "Already denied.",
  expired: "This request expired.",
  pending: "Still waiting for an answer.",
} as const satisfies Record<
  Extract<SessionViewNotice, { kind: "approval-settled" }>["status"],
  string
>;

export const noticeText = (notice?: SessionViewNotice): string | undefined => {
  if (notice === undefined) return undefined;
  if (notice.kind === "settled") return "Reply received.";
  if (notice.kind === "still-running") return "Still working.";
  if (notice.kind === "accepted") return ACCEPTED[notice.action];
  if (notice.kind === "approval-settled") return SETTLED[notice.status];
  return failureText(notice);
};
