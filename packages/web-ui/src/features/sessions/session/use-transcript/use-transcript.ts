import { useCallback, useEffect, useMemo, useState } from "react";

import type { LocalNodeClient, Session, SessionEvent, Turn } from "@maiaos/sdk";
import { Duration, Effect, Queue, Ref } from "effect";

import {
  type Fault,
  launchEffect,
  readOnce,
  useHost,
} from "../../../../host/index.js";
import type { Loaded } from "../../../../records/index.js";

/**
 * How often the transcript reads the Node again, in seconds.
 * PENDING(#389): the Node serves the panel no observation stream yet, so no
 * event tells the screen a turn changed, and it reads on this timer. Switch to
 * the panel event stream when it exists.
 */
export const TRANSCRIPT_POLL_SECONDS = 2;

/** How often a screen reads again after a Node that lacks or refuses the read, in seconds: asking sooner changes nothing. */
export const REFUSED_POLL_SECONDS = 30;

/**
 * The wait before the next read: `normal` seconds, except after a Node that
 * lacks the read (`unavailable`) or refuses it (`denied`). A Node that did not
 * answer (`offline`) may answer next time, so it keeps the normal period.
 */
export const pollSeconds = (
  fault: Fault | undefined,
  normal: number,
): number =>
  fault === "denied" || fault === "unavailable" ? REFUSED_POLL_SECONDS : normal;

/** The events a read asks for: the page size the Node serves. */
const EVENTS_PER_READ = 32;

/** The newest turns the transcript fetches text for and shows. */
export const TRANSCRIPT_TURNS = 50;

const TURN_READS_AT_ONCE = 4;

/** A turn whose text the Node did not give: the transcript keeps its place. */
export type UnreadTurn = {
  readonly id: string;
  readonly state: "unavailable";
};

/** One row of the transcript: a turn with its text, or the place of a turn without. */
export type TranscriptTurn = Turn | UnreadTurn;

/** What the transcript shows of a Session, as of the last answer of the Node. */
export type TranscriptSnapshot = {
  /** Set while more events follow the ones read so far: these are the oldest turns, and none counts as running. */
  readonly partial?: true;
  /** Whether the Node pruned events the transcript never read, so earlier turns are missing. */
  readonly pruned: boolean;
  /** The turn that runs now: the one a steer targets. Absent when none runs. */
  readonly runningTurnId?: string;
  /** The Session as the last read left it; `session.revision` is what a send or a steer binds to. */
  readonly session: Session;
  /** Why the latest read failed, while the rest comes from an earlier read. */
  readonly stale?: Fault;
  /** The count of turns the Session's events name; `turns` holds the newest of them. */
  readonly total: number;
  /** The newest turns with their text, oldest first. */
  readonly turns: readonly TranscriptTurn[];
};

/** The transcript as a screen shows it: loading, the latest read, or why there is none. */
export type TranscriptState = Loaded<TranscriptSnapshot>;

const LOADING: TranscriptState = { status: "loading" };

/** What the program keeps between two requests, and commits after each events page. */
type Known = {
  /** The cursor of the last event read; "0" before the first. */
  readonly cursor: string;
  /** The turns whose text the next report fetches: named by an event since their last fetch, or not fetched yet. */
  readonly due: ReadonlySet<string>;
  /** Every turn the events named, in the order they first appeared. */
  readonly ids: readonly string[];
  readonly pruned: boolean;
  /** The transcript the last successful report produced. */
  readonly shown?: TranscriptSnapshot;
  /** The text of the newest turns as the Node last returned it. */
  readonly turns: ReadonlyMap<string, Turn>;
};

const START: Known = {
  cursor: "0",
  due: new Set(),
  ids: [],
  pruned: false,
  turns: new Map(),
};

/** The signal that makes the next read start now. */
export type Wake = "wake";

/** Where a transcript reports to, and what wakes it before its wait ends. */
export type TranscriptSink = {
  readonly emit: (state: TranscriptState) => void;
  /** An offer makes the next read start now instead of at the end of the wait. */
  readonly wakeups: Queue.Dequeue<Wake>;
};

/** Where a transcript reads from and reports to, and what it keeps. */
type Feed = TranscriptSink & {
  readonly client: LocalNodeClient;
  readonly known: Ref.Ref<Known>;
  readonly sessionId: string;
};

type EventsPage = Awaited<ReturnType<LocalNodeClient["listSessionEvents"]>>;

const turnOf = (event: SessionEvent): readonly string[] =>
  "turnId" in event.payload ? [event.payload.turnId] : [];

/**
 * The state after one events page. The next cursor is `nextSessionCursor`,
 * else the last event's cursor, else the one sent. `oldestRetainedCursor`
 * marks a prune and never goes back.
 */
const absorb = (known: Known, page: EventsPage): Known => {
  const named = page.items.flatMap(turnOf);
  return {
    ...known,
    cursor:
      page.nextSessionCursor ??
      page.items.at(-1)?.sessionCursor ??
      known.cursor,
    due: new Set([...known.due, ...named]),
    ids: [...new Set([...known.ids, ...named])],
    pruned: known.pruned || page.oldestRetainedCursor !== undefined,
  };
};

const keyed = (turns: readonly Turn[]): ReadonlyMap<string, Turn> =>
  new Map(turns.map((turn): [string, Turn] => [turn.id, turn]));

/** The text of each of these turns, read from the Node four at a time; a turn the Node does not give drops out. */
const readTurns = (
  client: LocalNodeClient,
  ids: readonly string[],
): Effect.Effect<ReadonlyMap<string, Turn>> =>
  Effect.forEach(
    ids,
    (turnId) =>
      readOnce((options) => client.showTurn({ turnId }, options)).pipe(
        Effect.match({
          onFailure: (): readonly Turn[] => [],
          onSuccess: ({ turn }): readonly Turn[] => [turn],
        }),
      ),
    { concurrency: TURN_READS_AT_ONCE },
  ).pipe(Effect.map((found) => keyed(found.flat())));

const PARTIAL = { partial: true } as const;

const newestOf = ({ ids }: Known): readonly string[] =>
  ids.slice(-TRANSCRIPT_TURNS);

/** The state after the fetch of the newest due turns: their text, and the turns still due. */
const withText = (known: Known, fetched: ReadonlyMap<string, Turn>): Known => {
  const newest = newestOf(known);
  return {
    ...known,
    due: new Set(newest.filter((id) => known.due.has(id) && !fetched.has(id))),
    turns: keyed(
      newest.flatMap((id) => {
        const turn = fetched.get(id) ?? known.turns.get(id);
        return turn === undefined ? [] : [turn];
      }),
    ),
  };
};

/** The newest turns in order: each with its text, or as an unread row when the Node gave none. */
const rowsOf = (known: Known): readonly TranscriptTurn[] =>
  newestOf(known).map(
    (id): TranscriptTurn => known.turns.get(id) ?? { id, state: "unavailable" },
  );

const snapshotOf = (
  session: Session,
  known: Known,
  partial: boolean,
): TranscriptSnapshot => {
  const turns = rowsOf(known);
  const runningTurnId = partial
    ? undefined
    : turns.findLast(({ state }) => state === "running")?.id;
  return {
    ...(partial ? PARTIAL : {}),
    pruned: known.pruned,
    ...(runningTurnId === undefined ? {} : { runningTurnId }),
    session,
    total: known.ids.length,
    turns,
  };
};

/**
 * Reports the transcript of what the events named so far: fetches the text of
 * the newest due turns, then reads the Session. A turn the Node does not give
 * keeps its place as an unread row, or its earlier text, and stays due for the
 * next report. The turn text commits before the Session read, so a failed
 * Session read loses none of it.
 */
const report = (feed: Feed, partial: boolean): Effect.Effect<void, Fault> =>
  Effect.gen(function* () {
    const known = yield* Ref.get(feed.known);
    const fetched = yield* readTurns(
      feed.client,
      newestOf(known).filter((id) => known.due.has(id)),
    );
    const next = withText(known, fetched);
    yield* Ref.set(feed.known, next);
    const { session } = yield* readOnce((options) =>
      feed.client.showSession({ sessionId: feed.sessionId }, options),
    );
    const snapshot = snapshotOf(session, next, partial);
    yield* Ref.set(feed.known, { ...next, shown: snapshot });
    yield* Effect.sync(() => {
      feed.emit({ status: "ready", value: snapshot });
    });
  });

/**
 * One read: event pages after the cursor until the Node names no next page,
 * then the report. The cursor and the turns it named commit after each page,
 * so a failed later page repeats that page and no earlier one. A read that
 * has shown nothing yet reports after its first page, so the first paint does
 * not wait for a long history.
 */
const pages = (feed: Feed): Effect.Effect<void, Fault> =>
  Effect.gen(function* () {
    const before = yield* Ref.get(feed.known);
    const page = yield* readOnce((options) =>
      feed.client.listSessionEvents(
        {
          afterSessionCursor: before.cursor,
          limit: EVENTS_PER_READ,
          sessionId: feed.sessionId,
        },
        options,
      ),
    );
    yield* Ref.set(feed.known, absorb(before, page));
    const more = page.nextSessionCursor !== undefined;
    if (!more || before.shown === undefined) yield* report(feed, more);
    if (more) yield* pages(feed);
  });

/** One read that reports its own failure: it marks the last transcript stale, or reports the fault when nothing shows yet. Returns the seconds to wait before the next read. */
const cycle = (feed: Feed): Effect.Effect<number> =>
  pages(feed).pipe(
    Effect.matchEffect({
      onFailure: (fault) =>
        Ref.get(feed.known).pipe(
          Effect.flatMap(({ shown }) =>
            Effect.sync(() => {
              feed.emit(
                shown === undefined
                  ? { status: fault }
                  : { status: "ready", value: { ...shown, stale: fault } },
              );
            }),
          ),
          Effect.as(pollSeconds(fault, TRANSCRIPT_POLL_SECONDS)),
        ),
      onSuccess: () => Effect.succeed(TRANSCRIPT_POLL_SECONDS),
    }),
  );

const follow = (feed: Feed): Effect.Effect<never> =>
  cycle(feed).pipe(
    Effect.flatMap((seconds) =>
      Effect.race(
        Effect.sleep(Duration.seconds(seconds)),
        Queue.take(feed.wakeups),
      ),
    ),
    Effect.forever,
  );

/**
 * The program behind `useTranscript`: it reports `loading`, pages the Session's
 * events from cursor "0", fetches the text of the newest turns they name,
 * reports the transcript, then reads the new events every
 * `TRANSCRIPT_POLL_SECONDS` (`REFUSED_POLL_SECONDS` after a Node that lacks or
 * refuses the read), or at once when `sink.wakeups` receives an offer, until
 * interruption ends it. An event that names a turn makes the next report fetch
 * that turn again. A failed read before any report reports its fault; after
 * one, it keeps the last transcript and marks it `stale`.
 */
export const followTranscript = (
  client: LocalNodeClient,
  sessionId: string,
  sink: TranscriptSink,
): Effect.Effect<never> =>
  Effect.sync(() => {
    sink.emit(LOADING);
  }).pipe(
    Effect.andThen(Ref.make(START)),
    Effect.flatMap((known) => follow({ ...sink, client, known, sessionId })),
  );

/** The live transcript of a Session, and the way to read it again at once. */
export type Transcript = {
  /** Reads the Node now instead of at the end of the wait, such as after a send, so the Session's revision is current. */
  readonly refresh: () => void;
  readonly state: TranscriptState;
};

/**
 * The live transcript of one Session while the component stays mounted. A
 * change of Session shows `loading` again, and unmounting interrupts the
 * program and the read in flight.
 */
export const useTranscript = (sessionId: string): Transcript => {
  const { client } = useHost();
  const [state, setState] = useState<TranscriptState>(LOADING);
  const wakeups = useMemo(() => Effect.runSync(Queue.sliding<Wake>(1)), []);
  useEffect(
    () =>
      launchEffect(
        followTranscript(client, sessionId, { emit: setState, wakeups }),
      ),
    [client, sessionId, wakeups],
  );
  const refresh = useCallback(() => {
    Queue.offerUnsafe(wakeups, "wake");
  }, [wakeups]);
  return { refresh, state };
};
