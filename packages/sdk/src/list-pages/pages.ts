import { Effect } from "effect";

/** The most pages a list read follows: 1,000 rows of a 100-row list. Past it, the list says it holds more. */
export const MAX_LIST_PAGES = 10;

/** A list read page by page: every row it read, and whether the Node holds more past the last page. */
export type EveryPage<TItem> = {
  readonly items: readonly TItem[];
  readonly more: boolean;
};

/** One page of a list: its rows, and the cursor of the next page when the Node names one. */
export type ListPage<TItem> = {
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
};

/** The pages after `cursor`, joined to the rows `held`, up to `left` more pages. */
const pagesFrom = <TItem, TError, TContext>(
  page: (
    afterCursor?: string,
  ) => Effect.Effect<ListPage<TItem>, TError, TContext>,
  {
    cursor,
    held,
    left,
  }: {
    readonly cursor?: string;
    readonly held: readonly TItem[];
    readonly left: number;
  },
): Effect.Effect<EveryPage<TItem>, TError, TContext> =>
  page(cursor).pipe(
    Effect.flatMap(({ items, nextCursor }) => {
      const read = [...held, ...items];
      if (nextCursor === undefined)
        return Effect.succeed({ items: read, more: false });
      return left <= 1
        ? Effect.succeed({ items: read, more: true })
        : pagesFrom(page, { cursor: nextCursor, held: read, left: left - 1 });
    }),
  );

/**
 * Every page of a list, one after the other, each after the cursor the last
 * one named (`nextCursor`), up to `maxPages` pages; `more` says the Node
 * holds rows past them. A page that fails the read fails the whole, so a
 * caller never shows part of a list as the whole.
 * @param page Reads the page after a cursor, the first page without one.
 * @param maxPages The most pages to read.
 * @returns Every row read, and whether the Node holds more.
 * @example
 * readEveryPage((afterCursor) =>
 *   client.listProjects({ ...(afterCursor === undefined ? {} : { afterCursor }), limit: 100 }),
 * );
 */
export const readEveryPage = <TItem, TError, TContext>(
  page: (
    afterCursor?: string,
  ) => Effect.Effect<ListPage<TItem>, TError, TContext>,
  maxPages = MAX_LIST_PAGES,
): Effect.Effect<EveryPage<TItem>, TError, TContext> =>
  pagesFrom(page, { held: [], left: maxPages });
