import {
  classifyClientError,
  type Session,
  type SessionEvent,
  type SessionHistoryMessage,
} from "@maiaos/sdk";
import { Effect, Option, Ref } from "effect";

import {
  attemptNode,
  Connection,
  type Fault,
  readNode,
} from "../../../connection";

import { sessionUsageOf, turnsOf } from "./aggregate";
import type { SessionUsage, TurnUsage } from "./totals";

/** The most events one `session.events.list` page returns. */
const EVENT_PAGE_SIZE = 32;

/** Events a Session's figures hold at most: 16 pages, about a hundred turns. */
export const MAX_EVENTS = 16 * EVENT_PAGE_SIZE;

/** The most messages one `session.history.read` page returns. */
const HISTORY_PAGE_SIZE = 50;

/** History pages one read follows, as the transcript does: 500 messages. */
const MAX_HISTORY_PAGES = 10;

/**
 * The fields of a Session its usage read needs: ones that never change, so
 * a view's read stays the same across the Session's turns.
 */
export type UsageSession = Pick<Session, "executor" | "id" | "projectId">;

/**
 * What the page holds of one Session's events: the events so far, the cursor
 * to read after, and whether a prune or the bound cut them. The Node
 * appends events and never rewrites them, so a later read asks for what came after.
 */
type EventLog = {
  readonly after: string;
  readonly events: readonly SessionEvent[];
  readonly floor: boolean;
};

/** What the page holds of one Session's history, and the turn it held at the read. */
type HistoryRead = {
  readonly complete: boolean;
  /** The Session's latest turn and its state at the read: the history changes when they do. */
  readonly mark: string;
  readonly messages: readonly SessionHistoryMessage[];
};

/** The page's usage reads so far, by Session id: a refresh reads what is new. */
export type UsageCache = {
  readonly events: Ref.Ref<ReadonlyMap<string, EventLog>>;
  readonly history: Ref.Ref<ReadonlyMap<string, HistoryRead>>;
};

/** A fresh cache for one page's usage reads. */
export const makeUsageCache = (): UsageCache => ({
  events: Ref.makeUnsafe<ReadonlyMap<string, EventLog>>(new Map()),
  history: Ref.makeUnsafe<ReadonlyMap<string, HistoryRead>>(new Map()),
});

const START: EventLog = { after: "0", events: [], floor: false };

/**
 * The events after a log, page by page, until the Node has no more or the log
 * holds `MAX_EVENTS`. Per the Node's paging: send `nextSessionCursor`, or
 * with none the last item's cursor; keep the cursor sent on an empty page.
 */
const readEventsAfter = (
  sessionId: string,
  log: EventLog,
): Effect.Effect<EventLog, Fault, Connection> =>
  log.events.length >= MAX_EVENTS
    ? Effect.succeed({ ...log, floor: true })
    : readNode((client, options) =>
        client.listSessionEvents(
          { afterSessionCursor: log.after, limit: EVENT_PAGE_SIZE, sessionId },
          options,
        ),
      ).pipe(
        Effect.flatMap(({ items, nextSessionCursor, oldestRetainedCursor }) => {
          const next: EventLog = {
            after:
              nextSessionCursor ?? items.at(-1)?.sessionCursor ?? log.after,
            events: [...log.events, ...items],
            // A prune removed events the page never sees: the figures are a floor.
            floor: log.floor || oldestRetainedCursor !== undefined,
          };
          return nextSessionCursor === undefined || items.length === 0
            ? Effect.succeed(next)
            : readEventsAfter(sessionId, next);
        }),
      );

/** A Session's events: the cached log and what came after it, stored back. */
const readEvents = (cache: UsageCache, sessionId: string) =>
  Effect.gen(function* () {
    const held = (yield* Ref.get(cache.events)).get(sessionId) ?? START;
    const log = yield* readEventsAfter(sessionId, held);
    yield* Ref.update(
      cache.events,
      (logs) => new Map([...logs, [sessionId, log]]),
    );
    return log;
  });

type HistoryPosition = {
  readonly kept: readonly SessionHistoryMessage[];
  readonly offset: number;
  readonly page: number;
};

type History = Omit<HistoryRead, "mark">;

const readHistoryPages = (
  sessionId: string,
  { kept, offset, page }: HistoryPosition,
): Effect.Effect<History, unknown, Connection> =>
  attemptNode((client, options) =>
    client.readSessionHistory(
      {
        limit: HISTORY_PAGE_SIZE,
        offset,
        target: { kind: "session", sessionId },
      },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ messages, nextOffset }) => {
      const all = [...kept, ...messages];
      if (nextOffset === undefined)
        return Effect.succeed({ complete: true, messages: all });
      if (page + 1 >= MAX_HISTORY_PAGES)
        return Effect.succeed({ complete: false, messages: all });
      return readHistoryPages(sessionId, {
        kept: all,
        offset: nextOffset,
        page: page + 1,
      });
    }),
  );

/** The mark of a history read: the Session's latest turn and how it stood, from its events. */
const markOf = (turns: readonly TurnUsage[]): string => {
  const latest = turns.at(-1);
  return latest === undefined ? "" : `${latest.turnId}:${latest.outcome}`;
};

const EMPTY: History = { complete: true, messages: [] };

/**
 * A Session's history, all pages. A history the Node lacks (not found) is
 * empty; a refused read is empty and incomplete.
 */
const fetchHistory = (
  sessionId: string,
): Effect.Effect<History, never, Connection> =>
  readHistoryPages(sessionId, { kept: [], offset: 0, page: 0 }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        classifyClientError(error, { mutation: false }).kind === "not_found"
          ? EMPTY
          : { complete: false, messages: [] },
      ),
    ),
  );

/** Keeps a history read under its Session; a refused read stays out, so the next read tries again. */
const keepHistory = (
  cache: UsageCache,
  sessionId: string,
  read: HistoryRead,
) =>
  read.complete || read.messages.length > 0
    ? Ref.update(
        cache.history,
        (reads) => new Map([...reads, [sessionId, read]]),
      )
    : Effect.void;

/**
 * The history read again. Once the latest turn moved on, a history another
 * view read a moment before is older than the new mark, so the page's held
 * answers of `session.history.read` go first and the Node answers anew.
 */
const historyAgain = (sessionId: string, moved: boolean) =>
  (moved
    ? Effect.flatMap(Effect.service(Connection), ({ forgetReadsOf }) =>
        forgetReadsOf("session.history.read"),
      )
    : Effect.void
  ).pipe(Effect.andThen(fetchHistory(sessionId)));

/**
 * Events and history of a Session. The first read asks for both at once. A
 * refresh asks for the new events, and reads the history again when
 * they show the latest turn moved on (a new turn, or one that settled):
 * one request per Session while nothing happens.
 */
const readBoth = (cache: UsageCache, session: UsageSession) =>
  Effect.gen(function* () {
    const held = (yield* Ref.get(cache.history)).get(session.id);
    if (session.executor === undefined) {
      return { events: yield* readEvents(cache, session.id), history: EMPTY };
    }
    if (held === undefined) {
      const both = yield* Effect.all(
        {
          events: readEvents(cache, session.id),
          history: fetchHistory(session.id),
        },
        { concurrency: 2 },
      );
      yield* keepHistory(cache, session.id, {
        ...both.history,
        mark: markOf(turnsOf(both.events.events)),
      });
      return both;
    }
    const events = yield* readEvents(cache, session.id);
    const mark = markOf(turnsOf(events.events));
    if (held.mark === mark && !mark.endsWith(":open"))
      return { events, history: held };
    const history = yield* historyAgain(session.id, held.mark !== mark);
    yield* keepHistory(cache, session.id, { ...history, mark });
    return { events, history };
  });

/**
 * One Session's use: its turns and token reports from `session.events.list`
 * and its tool steps from `session.history.read`. The cache keeps what
 * earlier reads gave, so a refresh asks for new events alone. A refused
 * events read fails the whole, since tokens and turns come from it.
 */
export const readSessionUsage = (
  cache: UsageCache,
  session: UsageSession,
): Effect.Effect<SessionUsage, Fault, Connection> =>
  readBoth(cache, session).pipe(
    Effect.map(({ events, history }) =>
      sessionUsageOf({
        complete: !events.floor && history.complete,
        events: events.events,
        messages: history.messages,
        session,
      }),
    ),
  );

/**
 * The most Sessions a level reads one by one. Past it the level shows the
 * gap, since the Node has no usage total (G02).
 */
export const SESSION_SET_BOUND = 25;

/**
 * The use of each Session of a level, all at once (eight in flight), or
 * none when there are more than `SESSION_SET_BOUND` or the caller's
 * list is not the whole set (`listed: false`): a partial sum would pass for
 * a total.
 */
export const readSessionsUsage = (
  cache: UsageCache,
  sessions: readonly UsageSession[],
  listed: boolean,
): Effect.Effect<Option.Option<readonly SessionUsage[]>, Fault, Connection> =>
  !listed || sessions.length > SESSION_SET_BOUND
    ? Effect.succeedNone
    : Effect.forEach(sessions, (session) => readSessionUsage(cache, session), {
        concurrency: 8,
      }).pipe(Effect.map(Option.some));
