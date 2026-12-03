import type { Session, SessionListResult } from "@maiaos/sdk";

import {
  SESSION_STATE_TONE,
  SESSION_STATUS_TONE,
  type StatusTone,
} from "./tone.js";

/** Why `session.list` flags a Session. */
export type SessionAttention = NonNullable<
  SessionListResult["attention"]
>[number]["attention"];

/**
 * Each attention flag as a tone and a short reason. A Session that waits
 * on a person is yellow whatever went wrong before, failures included, and
 * the reason says what the person does next. A settled Session that
 * awaits a look holds work that ended well, so it stays green.
 */
export const SESSION_ATTENTION = {
  ["approval_pending"]: {
    label: "Waiting for your approval",
    tone: "needs-you",
  },
  failed: { label: "Needs help after a failure", tone: "needs-you" },
  question: { label: "Has a question for you", tone: "needs-you" },
  ["settled_unreviewed"]: { label: "Done, not reviewed yet", tone: "ok" },
  stalled: { label: "Stalled, needs a look", tone: "needs-you" },
  ["turn_failed"]: {
    label: "Needs help after a failed turn",
    tone: "needs-you",
  },
} as const satisfies Readonly<
  Record<
    SessionAttention,
    { readonly label: string; readonly tone: StatusTone }
  >
>;

/**
 * The tone of one Session in a list, and the reason when a person is
 * needed: the attention flag first, then the Session's status, then its
 * lifecycle state.
 */
export const sessionToneOf = ({
  attention,
  session,
}: {
  readonly attention?: SessionAttention;
  readonly session: Pick<Session, "state" | "status">;
}): { readonly reason?: string; readonly tone: StatusTone } => {
  if (attention !== undefined) {
    const { label, tone } = SESSION_ATTENTION[attention];
    return { reason: label, tone };
  }
  return {
    tone:
      session.status === undefined
        ? SESSION_STATE_TONE[session.state]
        : SESSION_STATUS_TONE[session.status],
  };
};
