"use client";

import type { TurnState } from "../../..";
import { useOpenRequest, useRequestBook } from "../../../requests";
import { declineHintOf, declineStepOf } from "../send-intent";

/** What the composer does with feedback while the Session waits on an approval it can decline. */
export type FeedbackDecline = {
  /** Declines the approval with the text as its reason (`approval.respond`, deny); nothing when it cannot go. */
  readonly decline: (text: string) => void;
  /** Why Send waits on this draft: too long to go as feedback. */
  readonly hint?: string;
};

/**
 * While the Session waits on an open approval the request book can answer,
 * the composer's text declines it with that text as feedback, and clears
 * the draft once sent; none otherwise, so a send goes as a message.
 */
export const useFeedbackDecline = (
  turn: TurnState,
  draft: string,
  onDraftChange: (value: string) => void,
): FeedbackDecline | undefined => {
  const wait = turn.kind === "question" ? turn.wait : undefined;
  const request = useOpenRequest(wait);
  const book = useRequestBook();
  if (book === undefined || request?.kind !== "approval") return undefined;
  const hint = declineHintOf(draft, true);
  return {
    decline: (text) => {
      const step = declineStepOf(text, true);
      if (step.kind !== "decline") return;
      book.respond(request.id, { kind: "deny", reason: step.reason });
      onDraftChange("");
    },
    ...(hint === undefined ? {} : { hint }),
  };
};
