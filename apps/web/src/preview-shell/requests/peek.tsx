"use client";

import { RequestCard } from "../conversation/answer";

import { peekOf, type RequestPeek, useWatchedRequests } from "./book";

import type { SessionWait } from "..";

const NOTE =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** What a surface says where it cannot show the request's card, by why. */
export const NO_CARD = {
  plan: "The plan is in the Session's last reply. Approve it, or ask for changes, with your next message.",
  unread:
    "The Node did not hand this page the request's text or choices. Open the Session to answer it.",
} as const;

/** The line a request shows in place of its card until it opens. */
export const lineOfPeek = (peek: RequestPeek): string | undefined => {
  switch (peek.status) {
    case "loading":
      return "Reading the request…";
    case "open":
      return undefined;
    case "sent":
      return peek.receipt === undefined
        ? "Sending your answer to the Node…"
        : `Answered · Receipt ${peek.receipt}. Waiting for the Session to go on…`;
    case "settled":
      return peek.receipt === undefined
        ? "Answered."
        : `Answered · Receipt ${peek.receipt}.`;
    case "unreadable":
      return peek.text;
  }
};

/**
 * The request a Session waits on, read by its approval id and answered in
 * place: the question or approval card, the Node's words when it refused the
 * last reply, or a line while it reads, after a reply, or when the page has
 * no way to read it. The chat, the Sessions panel and the Inbox share it.
 */
export const RequestPeekCard = ({ wait }: { readonly wait: SessionWait }) => {
  const { kind, requestId } = wait;
  const book = useWatchedRequests(requestId === undefined ? [] : [requestId]);
  if (book === undefined || requestId === undefined)
    return (
      <p className={NOTE}>{kind === "plan" ? NO_CARD.plan : NO_CARD.unread}</p>
    );
  const peek = peekOf(book, requestId);
  if (peek.status !== "open")
    return (
      <p aria-live="polite" className={NOTE}>
        {lineOfPeek(peek)}
      </p>
    );
  return (
    <div className="flex flex-col gap-y-1.5">
      <RequestCard
        onReply={(reply) => {
          book.respond(requestId, reply);
        }}
        request={peek.request}
      />
      {peek.failure === undefined ? null : (
        <p
          className="m-0 text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))]"
          role="alert"
        >
          {peek.failure}
        </p>
      )}
    </div>
  );
};
