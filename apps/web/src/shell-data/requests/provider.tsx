"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  APPROVAL_AGGREGATE_TYPE,
  INBOX_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { type Fault, followChanges } from "../../connection";
import {
  HostProvider,
  type LiveSource,
  useHost,
  useLiveSource,
} from "../../host";
import type { RequestReply } from "../../preview-shell/conversation/answer";
import {
  type RequestBook,
  RequestBookProvider,
} from "../../preview-shell/requests";

import {
  type BookEntry,
  countedOf,
  peekOfEntry,
  type ReadRequest,
} from "./map";
import { readRequests, respondTo } from "./programs";

type Reads = ReadonlyMap<string, ReadRequest>;

/**
 * The watched requests read again at each change of an approval, an Inbox
 * item or a Session, so a reply from elsewhere settles a card at once; every
 * 5 seconds while the change stream is down.
 */
const PACE = followChanges(
  { types: [APPROVAL_AGGREGATE_TYPE, INBOX_AGGREGATE_TYPE, "session"] },
  "5 seconds",
);
const NO_READS: Effect.Effect<Reads> = Effect.succeed(new Map());

/** The ids some surface shows, in a stable order, so the same set reads nothing again. */
export const useWatched = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watch = useCallback((ids: readonly string[]) => {
    setCounts((current) => countedOf(current, ids, 1));
    return () => {
      setCounts((current) => countedOf(current, ids, -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const ids = useMemo(() => (key === "" ? [] : key.split("\n")), [key]);
  return { ids, watch };
};

/** Follows the watched requests side by side (`approval.show`) while any shows (`PACE`). */
const useReads = (ids: readonly string[]) => {
  const source = useMemo(
    (): LiveSource<Reads, Fault> =>
      ids.length === 0
        ? { onDefect: "offline", read: NO_READS }
        : { ...PACE, onDefect: "offline", read: readRequests(ids) },
    [ids],
  );
  const followed = useLiveSource(source);
  return {
    reads: followed.state.status === "ready" ? followed.state.value : undefined,
    refresh: followed.refresh,
  };
};

type Replies = ReadonlyMap<string, Omit<BookEntry, "read">>;

/**
 * The book's state and its one write: a reply hides its request at once
 * (optimistic), and a refusal opens it again with the Node's words.
 */
const useBook = (): RequestBook => {
  const { runtime } = useHost();
  const { ids, watch } = useWatched();
  const { reads, refresh } = useReads(ids);
  const [replies, setReplies] = useState<Replies>(() => new Map());
  const respond = useCallback(
    (id: string, reply: RequestReply) => {
      const read = reads?.get(id);
      if (read?.status !== "open") return;
      setReplies((current) => new Map(current).set(id, { sent: true }));
      runtime.runFork(
        Effect.matchEffect(respondTo(id, read, reply), {
          onFailure: ({ text }) =>
            Effect.sync(() => {
              setReplies((current) =>
                new Map(current).set(id, { failure: text, sent: false }),
              );
            }),
          onSuccess: ({ receipt }) =>
            Effect.sync(() => {
              setReplies((current) =>
                new Map(current).set(id, {
                  receipt: receipt.receiptId,
                  sent: true,
                }),
              );
              refresh();
            }),
        }),
      );
    },
    [reads, refresh, runtime],
  );
  const peeks = useMemo(
    () =>
      new Map(
        ids.map((id) => [
          id,
          peekOfEntry({
            ...(replies.get(id) ?? { sent: false }),
            ...(reads?.get(id) === undefined ? {} : { read: reads.get(id) }),
          }),
        ]),
      ),
    [ids, reads, replies],
  );
  return useMemo(() => ({ peeks, respond, watch }), [peeks, respond, watch]);
};

/** Builds the book in the page's runtime and hands it up; it renders nothing. */
const BookSource = memo(function BookSource({
  onBook,
}: {
  readonly onBook: (book: RequestBook) => void;
}) {
  const book = useBook();
  useEffect(() => {
    onBook(book);
  }, [book, onBook]);
  return null;
});

/**
 * The shell's request book on the signed-in Node: the requests Sessions wait
 * on, read with `approval.show` and answered with `approval.respond`. The
 * shell's tree sits beside the page's connection, as with the live shell, so
 * the page connecting after hydration never mounts the shell again.
 */
export const LiveRequestBook = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [book, setBook] = useState<RequestBook>();
  return (
    <>
      <HostProvider fallback={null}>
        <BookSource onBook={setBook} />
      </HostProvider>
      <RequestBookProvider {...(book === undefined ? {} : { book })}>
        {children}
      </RequestBookProvider>
    </>
  );
};
