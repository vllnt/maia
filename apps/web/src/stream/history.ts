import type { SessionHistoryMessage } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { attemptNode, type Connection } from "../connection";

/** The most messages one `session.history.read` returns (`MAX_HISTORY_PAGE_SIZE`). */
export const PAGE_SIZE = 50;

/** The count of newest messages a first read loads; older ones load on request (`readEarlier`). */
export const TAIL = 200;

/** The most messages the page holds for one Session; the oldest leave first. */
export const HELD_MOST = 2000;

/** The count of Sessions whose transcripts the page holds; the one read longest ago leaves first. */
const SESSIONS_HELD = 32;

/** Pages one poll follows forward at most: a Session that wrote more since the last poll loads the rest at the next. */
const PAGES_PER_POLL = 4;

/** The furthest offset the Node takes. */
const MAX_OFFSET = 1_000_000;

type Messages = readonly SessionHistoryMessage[];

/** One page as the Node answers it: its messages, and where the next one starts when there is one. */
type Page = { readonly messages: Messages; readonly next?: number };

/**
 * The transcripts the page read, by Session id: the newest messages of each,
 * oldest first, so the next poll reads what came after them and nothing more.
 */
export type HeldHistories = Ref.Ref<ReadonlyMap<string, Messages>>;

/** A fresh holder for one page. */
export const makeHeldHistories = (): HeldHistories =>
  Ref.makeUnsafe<ReadonlyMap<string, Messages>>(new Map());

export const readPage = (
  sessionId: string,
  offset: number,
): Effect.Effect<Page, unknown, Connection> =>
  attemptNode((client, options) =>
    client.readSessionHistory(
      { limit: PAGE_SIZE, offset, target: { kind: "session", sessionId } },
      options,
    ),
  ).pipe(
    Effect.map(({ messages, nextOffset }) =>
      nextOffset === undefined ? { messages } : { messages, next: nextOffset },
    ),
  );

/** Reads forward from `offset`, at most `pages` pages; `next` says where the history goes on. */
const readForward = (
  sessionId: string,
  offset: number,
  pages: number,
): Effect.Effect<Page, unknown, Connection> =>
  readPage(sessionId, offset).pipe(
    Effect.flatMap((page) =>
      page.next === undefined || pages <= 1
        ? Effect.succeed(page)
        : readForward(sessionId, page.next, pages - 1).pipe(
            Effect.map((rest) => ({
              ...rest,
              messages: [...page.messages, ...rest.messages],
            })),
          ),
    ),
  );

/** A page start with the history going on past it (`below`), and one past its end (`above`). */
type Bounds = { readonly above: number; readonly below: number };

type LastPage = Effect.Effect<
  { readonly offset: number; readonly page: Page },
  unknown,
  Connection
>;

/** Halves the gap between `below` and `above` until it finds the last page. */
const settle = (sessionId: string, bounds: Bounds): LastPage => {
  const middle = Math.floor((bounds.below + bounds.above) / 2);
  if (middle <= bounds.below)
    return readPage(sessionId, bounds.below).pipe(
      Effect.map((page) => ({ offset: bounds.below, page })),
    );
  return readPage(sessionId, middle).pipe(
    Effect.flatMap((page) => {
      if (page.next !== undefined)
        return settle(sessionId, { ...bounds, below: middle });
      return page.messages.length > 0
        ? Effect.succeed({ offset: middle, page })
        : settle(sessionId, { ...bounds, above: middle });
    }),
  );
};

/** Reads ahead from `below`, the step doubling, until a page has no next; a page past the end settles the gap. */
const gallop = (sessionId: string, below: number, step: number): LastPage => {
  const offset = Math.min(below + step, MAX_OFFSET);
  return readPage(sessionId, offset).pipe(
    Effect.flatMap((page) => {
      if (page.next !== undefined && offset < MAX_OFFSET)
        return gallop(sessionId, offset, step * 2);
      return page.next === undefined && page.messages.length === 0
        ? settle(sessionId, { above: offset, below })
        : Effect.succeed({ offset, page });
    }),
  );
};

/**
 * The offset of the history's last page. The Node pages oldest first and
 * gives no length, so the read gallops (offsets doubling) until a page has
 * no next, then halves the gap: about two reads per doubling of the length.
 * A page past the end has no messages and no next.
 */
const lastPageOf = (sessionId: string): LastPage =>
  readPage(sessionId, 0).pipe(
    Effect.flatMap((first) =>
      first.next === undefined
        ? Effect.succeed({ offset: 0, page: first })
        : gallop(sessionId, 0, TAIL),
    ),
  );

/** The newest `TAIL` messages: the last page, and the pages right before it. */
const readTail = (sessionId: string) =>
  lastPageOf(sessionId).pipe(
    Effect.flatMap(({ offset, page }) => {
      const end = (page.messages.at(-1)?.index ?? offset) + 1;
      const start = Math.max(0, end - TAIL);
      return start >= offset
        ? Effect.succeed(page.messages)
        : readForward(
            sessionId,
            start,
            Math.ceil((offset - start) / PAGE_SIZE),
          ).pipe(
            Effect.map((before) => [
              ...before.messages.filter(({ index }) => index < offset),
              ...page.messages,
            ]),
          );
    }),
  );

/** The held messages with the newer ones over them: a message read again replaces the held one. */
const merged = (held: Messages, newer: Messages): Messages => {
  const from = newer[0]?.index;
  const kept =
    from === undefined ? held : held.filter(({ index }) => index < from);
  return [...kept, ...newer].slice(-HELD_MOST);
};

/**
 * What came after the held messages: the last held message again (its text
 * may have grown) and everything after it. An empty answer means the history
 * changed under the page (shorter now), so the tail reads again.
 */
const readAfter = (sessionId: string, held: Messages) => {
  const last = held.at(-1);
  if (last === undefined) return readTail(sessionId);
  return readForward(sessionId, last.index, PAGES_PER_POLL).pipe(
    Effect.flatMap(({ messages }) =>
      messages.length === 0
        ? readTail(sessionId)
        : Effect.succeed(merged(held, messages)),
    ),
  );
};

const keep = (held: HeldHistories, sessionId: string, messages: Messages) =>
  Ref.update(held, (before) => {
    const next = new Map(before);
    next.delete(sessionId);
    next.set(sessionId, messages);
    return new Map([...next].slice(-SESSIONS_HELD));
  });

/**
 * A Session's newest messages, oldest first. Without a holder, each read
 * finds the newest end again; with one, a read after the first asks for what
 * came after the held messages and nothing more: one request when little changed.
 */
export const readNewest = (
  sessionId: string,
  held?: HeldHistories,
): Effect.Effect<Messages, unknown, Connection> =>
  held === undefined
    ? readTail(sessionId)
    : Ref.get(held).pipe(
        Effect.flatMap((all) => {
          const before = all.get(sessionId);
          return before === undefined
            ? readTail(sessionId)
            : readAfter(sessionId, before);
        }),
        Effect.tap((messages) => keep(held, sessionId, messages)),
      );

/**
 * Loads up to `TAIL` messages older than the held ones into the holder, for
 * a "Load earlier" control, and gives the messages the holder then has.
 */
export const readEarlier = (
  sessionId: string,
  held: HeldHistories,
): Effect.Effect<Messages, unknown, Connection> =>
  Ref.get(held).pipe(
    Effect.flatMap((all) => {
      const before = all.get(sessionId) ?? [];
      const first = before[0]?.index ?? 0;
      if (first === 0) return Effect.succeed(before);
      const start = Math.max(0, first - TAIL);
      return readForward(
        sessionId,
        start,
        Math.ceil((first - start) / PAGE_SIZE),
      ).pipe(
        Effect.map(({ messages }) => [
          ...messages.filter(({ index }) => index < first),
          ...before,
        ]),
        Effect.tap((messages) => keep(held, sessionId, messages)),
      );
    }),
  );

/** The count of messages before the first one held: the count a "Load earlier" control offers. */
export const earlierOf = (messages: Messages): number =>
  messages[0]?.index ?? 0;
