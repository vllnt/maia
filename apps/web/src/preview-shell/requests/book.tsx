"use client";

import { createContext, type ReactNode, use, useEffect } from "react";

import type { PendingRequest, RequestReply } from "../conversation/answer";

import type { SessionWait } from "..";

/**
 * Where one request a Session waits on stands, as every surface that
 * answers it shows it: loading, open (with the Node's words for a refused
 * answer), sent (hidden at once; the Node's receipt once it answered),
 * settled, or unreadable (the Node's words).
 */
export type RequestPeek =
  | {
      readonly failure?: string;
      readonly request: PendingRequest;
      readonly status: "open";
    }
  | { readonly receipt?: string; readonly status: "sent" }
  | { readonly receipt?: string; readonly status: "settled" }
  | { readonly status: "loading" }
  | { readonly status: "unreadable"; readonly text: string };

/**
 * The requests Sessions wait on, read and answered through one book: the
 * chat, the Sessions panel and the Inbox watch the ones they show and send
 * the person's reply. The Node's approval id names each request.
 */
export type RequestBook = {
  readonly peeks: ReadonlyMap<string, RequestPeek>;
  /** Sends the person's reply; the request reads as sent at once and opens again with the Node's words if refused. */
  readonly respond: (id: string, reply: RequestReply) => void;
  /** Reads these requests and keeps them fresh until the returned function runs. */
  readonly watch: (ids: readonly string[]) => () => void;
};

const BookContext = createContext<RequestBook | undefined>(undefined);

/** Hands the shell its request book; absent, the surfaces answer nothing in place. */
export const RequestBookProvider = ({
  book,
  children,
}: {
  readonly book?: RequestBook;
  readonly children: ReactNode;
}) => <BookContext value={book}>{children}</BookContext>;

/** The shell's request book; absent outside a Node's page. */
export const useRequestBook = (): RequestBook | undefined => use(BookContext);

const LOADING: RequestPeek = { status: "loading" };

/** Where a request stands in the book; one never read yet is loading. */
export const peekOf = (book: RequestBook, id: string): RequestPeek =>
  book.peeks.get(id) ?? LOADING;

/**
 * Watches the requests a surface shows while it shows them, and returns the
 * book. It compares the ids by value, so a new array of the same ids
 * reads nothing again.
 */
export const useWatchedRequests = (
  ids: readonly string[],
): RequestBook | undefined => {
  const book = useRequestBook();
  const watch = book?.watch;
  const key = ids.join("\n");
  useEffect(() => {
    if (watch === undefined || key === "") return;
    return watch(key.split("\n"));
  }, [key, watch]);
  return book;
};

/** The open request a Session waits on, read through the book; none while it reads, after a reply, or with no book. */
export const useOpenRequest = (
  wait: SessionWait | undefined,
): PendingRequest | undefined => {
  const id = wait?.requestId;
  const book = useWatchedRequests(id === undefined ? [] : [id]);
  if (book === undefined || id === undefined) return undefined;
  const peek = peekOf(book, id);
  return peek.status === "open" ? peek.request : undefined;
};

/**
 * What a row and a status line say of an open request, in place of "Asked
 * you a question": the question and its numbered choices, or the first line
 * of what the worker asks to do.
 */
export const requestLineOf = (request: PendingRequest): string => {
  const summary = request.summary.trim();
  if (request.kind === "approval")
    return `Approve: ${summary.split("\n")[0] ?? summary}`;
  const choices = request.options
    .map(({ label }, index) => `${String(index + 1)} ${label}`)
    .join(" · ");
  return choices === "" ? summary : `${summary}\n${choices}`;
};
