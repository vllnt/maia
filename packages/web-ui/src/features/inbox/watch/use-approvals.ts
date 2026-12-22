import { useCallback, useEffect, useMemo, useState } from "react";

import {
  type Approval,
  type InboxItem,
  type LocalNodeClient,
  MAX_APPROVAL_PAGE_SIZE,
  MAX_INBOX_PAGE_SIZE,
} from "@maiaos/sdk";
import { Duration, Effect, Queue } from "effect";

import {
  type Fault,
  launchEffect,
  readOnce,
  useHost,
} from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";

/**
 * How often the Inbox reads the Node again, in seconds: the cadence of the
 * Sessions and Runs lists.
 * PENDING(#389): the Node serves the panel no observation stream yet, so no
 * event tells the screen a request arrived, and it reads on this timer.
 */
export const INBOX_POLL_SECONDS = 10;

/** The most requests one read asks for: the page size the Node serves. */
export const INBOX_LIMIT = MAX_APPROVAL_PAGE_SIZE;

/** The requests one read returned. */
export type ApprovalsSnapshot = {
  /** The waiting requests, newest first: the Node's order. */
  readonly items: readonly Approval[];
  /** The texts a Session posted for its person that are not read yet (MUSTREAD-1), newest first. */
  readonly mustRead: readonly InboxItem[];
  /** The open proposals of bots outside the Node (`confirmation` items, B4), newest first. */
  readonly proposals: readonly InboxItem[];
  /** Why the latest read failed, while the list comes from an earlier read. */
  readonly stale?: Fault;
  /** Why the latest `inbox.list` failed: the requests are current, the texts and proposals may be missing or old. */
  readonly textsFault?: Fault;
  /** Whether the Node may hold more waiting requests or texts: it serves one page of each and no cursor. */
  readonly truncated: boolean;
};

/** The Inbox as a screen shows it: loading, the latest read, or why there is none. */
export type ApprovalsState = Loaded<ApprovalsSnapshot>;

const LOADING: ApprovalsState = { status: "loading" };

/** The signal that makes the next read start now. */
export type Wake = "wake";

/** Where the Inbox reports to, and what wakes it before its wait ends. */
export type ApprovalsSink = {
  readonly emit: (state: ApprovalsState) => void;
  /** An offer makes the next read start now instead of at the end of the wait. */
  readonly wakeups: Queue.Dequeue<Wake>;
};

/**
 * The open must-read texts and bots' proposals (`inbox.list`). A failed read
 * never hides the requests: it keeps the texts and proposals of the last read
 * and says why.
 */
const readTexts = (client: LocalNodeClient, kept?: ApprovalsSnapshot) =>
  readOnce((options) =>
    client.listInbox({ limit: MAX_INBOX_PAGE_SIZE, state: "open" }, options),
  ).pipe(
    Effect.match({
      onFailure: (textsFault) => ({
        full: false,
        mustRead: kept?.mustRead ?? [],
        proposals: kept?.proposals ?? [],
        textsFault,
      }),
      onSuccess: ({ items }) => ({
        full: items.length >= MAX_INBOX_PAGE_SIZE,
        mustRead: items.filter(({ kind }) => kind === "must_read"),
        proposals: items.filter(({ kind }) => kind === "confirmation"),
      }),
    }),
  );

/** The waiting requests (`approval.list`), and the open must-read texts and proposals, read together. */
const readBoth = (client: LocalNodeClient, kept?: ApprovalsSnapshot) =>
  Effect.all(
    [
      readOnce((options) =>
        client.listApprovals(
          { limit: INBOX_LIMIT, pendingOnly: true },
          options,
        ),
      ),
      readTexts(client, kept),
    ],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([{ items }, { full, ...texts }]): ApprovalsSnapshot => ({
      items,
      ...texts,
      truncated: items.length >= INBOX_LIMIT || full,
    })),
  );

/** One read as the screen shows it; a failed read after a list keeps that list, marked stale. */
const read = (
  client: LocalNodeClient,
  kept?: ApprovalsSnapshot,
): Effect.Effect<ApprovalsState> =>
  readBoth(client, kept).pipe(
    Effect.match({
      onFailure: (fault): ApprovalsState =>
        kept === undefined
          ? { status: fault }
          : { status: "ready", value: { ...kept, stale: fault } },
      onSuccess: (value): ApprovalsState => ({ status: "ready", value }),
    }),
  );

const follow = (
  client: LocalNodeClient,
  sink: ApprovalsSink,
  kept?: ApprovalsSnapshot,
): Effect.Effect<never> =>
  read(client, kept).pipe(
    Effect.flatMap((state) =>
      Effect.sync(() => {
        sink.emit(state);
      }).pipe(
        Effect.andThen(
          Effect.race(
            Effect.sleep(Duration.seconds(INBOX_POLL_SECONDS)),
            Queue.take(sink.wakeups),
          ),
        ),
        Effect.andThen(() =>
          follow(
            client,
            sink,
            state.status === "ready" ? state.value : undefined,
          ),
        ),
      ),
    ),
  );

/**
 * The program behind `useApprovals`: it reports `loading`, reads the waiting
 * requests and must-read texts, reports what the Node answered, and reads again every
 * `INBOX_POLL_SECONDS`, or at once when `sink.wakeups` receives an offer,
 * until interruption ends it. A failed read before any list reports its
 * fault; after one, it keeps the last list and marks it `stale`.
 */
export const followApprovals = (
  client: LocalNodeClient,
  sink: ApprovalsSink,
): Effect.Effect<never> =>
  Effect.sync(() => {
    sink.emit(LOADING);
  }).pipe(Effect.andThen(follow(client, sink)));

/** The Inbox, and the way to read it again at once. */
export type Approvals = {
  /** Reads the Node now instead of at the end of the wait, such as after an answer. */
  readonly refresh: () => void;
  readonly state: ApprovalsState;
};

/** The requests that wait on a person while the component stays mounted; unmounting interrupts the program and the read in flight. */
export const useApprovals = (): Approvals => {
  const { client } = useHost();
  const [state, setState] = useState<ApprovalsState>(LOADING);
  const wakeups = useMemo(() => Effect.runSync(Queue.sliding<Wake>(1)), []);
  useEffect(
    () => launchEffect(followApprovals(client, { emit: setState, wakeups })),
    [client, wakeups],
  );
  const refresh = useCallback(() => {
    Queue.offerUnsafe(wakeups, "wake");
  }, [wakeups]);
  return { refresh, state };
};
