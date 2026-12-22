import { MAX_APPROVAL_REASON_BYTES } from "@maiaos/protocol";

/** What the field invites while the Session waits on an approval the page can decline. */
export const DECLINE_PLACEHOLDER = "Send feedback to decline this request";

/** Why Send waits on feedback that is too long to go with a decline. */
export const FEEDBACK_TOO_LONG = `Your feedback is over the ${String(MAX_APPROVAL_REASON_BYTES)} bytes a decline can carry. Shorten it to send.`;

/**
 * What a send does while the Session may wait on an approval:
 * - `decline`: declines the approval with the text as its reason, and sends no message.
 * - `too-long`: sends nothing; the composer says why (`FEEDBACK_TOO_LONG`).
 * - `send`: no approval to decline, or no text: the send goes as it would.
 */
export type DeclineStep =
  | { readonly kind: "decline"; readonly reason: string }
  | { readonly kind: "send" }
  | { readonly kind: "too-long" };

const utf8 = new TextEncoder();

/** The step a send takes, from the draft and whether an open approval waits (`declining`). */
export const declineStepOf = (
  text: string,
  declining: boolean,
): DeclineStep => {
  const reason = text.trim();
  if (!declining || reason === "") return { kind: "send" };
  return utf8.encode(reason).byteLength > MAX_APPROVAL_REASON_BYTES
    ? { kind: "too-long" }
    : { kind: "decline", reason };
};

/** The hint the composer shows for a draft that cannot go as feedback; none for any other. */
export const declineHintOf = (
  draft: string,
  declining: boolean,
): string | undefined =>
  declineStepOf(draft, declining).kind === "too-long"
    ? FEEDBACK_TOO_LONG
    : undefined;
