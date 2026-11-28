import { attemptRead, type ReadOptions } from "@maiaos/client-core/records";
import { classifyClientError, type LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import { Connection } from "./connection";
import { noRoomOf } from "./room";

/**
 * Why a read of the Node gave no answer a page can show: the Node refuses it
 * (`denied`), lacks it (`unavailable`), is busy with other requests and
 * turned it away (`busy`, HTTP 429), has no room an account or the machine
 * frees soon (`full`, see `room.ts`), or did not answer (`offline`).
 */
export type Fault = "busy" | "denied" | "full" | "offline" | "unavailable";

/** What a page tells a person about each fault, and what to do. */
export const FAULT_MESSAGES: Readonly<Record<Fault, string>> = {
  busy: "Refreshing…",
  denied: "The Node does not let this session read this.",
  full: "An account or this machine has no room for this now. Try again later.",
  offline: "The Node did not answer. Check that it is running.",
  unavailable: "This Node does not offer this read yet.",
};

/**
 * The page's word for the failure of a read, from the SDK's classified
 * error. A machine or an account with no room is `full`. Any other
 * `saturated` refusal is `busy`: the Node's request slots, a refusal of no
 * kind, or a request the SDK or the shell held back at its limit (D-398).
 * A native confirmation already open is not one: the SDK names it
 * `confirmation_unavailable`.
 */
export const faultOf = (error: unknown): Fault => {
  const classified = classifyClientError(error, { mutation: false });
  if (noRoomOf(classified) !== undefined) return "full";
  if (classified.code === "saturated") return "busy";
  const { kind } = classified;
  return kind === "denied" || kind === "unavailable" ? kind : "offline";
};

/**
 * One bounded read of the Node that fails with the raw error, so a page can
 * tell a Node that did not answer from a Node that refused. Other pages use
 * `readNode`.
 */
export const attemptNode = <TResult>(
  request: (client: LocalNodeClient, options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, unknown, Connection> =>
  Effect.flatMap(Effect.service(Connection), ({ reads }) =>
    attemptRead((options) => request(reads, options)),
  );

/**
 * One bounded read of the Node through the page's connection: a request
 * identifier and a deadline per read, and an abort when the program is
 * interrupted. Pass an SDK read and hand its options on:
 * `readNode((client, options) => client.listProjects({ limit: 20 }, options))`.
 */
export const readNode = <TResult>(
  request: (client: LocalNodeClient, options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, Fault, Connection> =>
  attemptNode(request).pipe(Effect.mapError(faultOf));

/** The most pages a list read follows: 1,000 rows of a 100-row list. Past it, the list says it holds more. */
export const MAX_LIST_PAGES = 10;

/** A list read page by page: every row it read, and whether the Node holds more past the last page. */
export type EveryPage<TItem> = {
  readonly items: readonly TItem[];
  readonly more: boolean;
};

/** One page of a list: its rows, and the cursor of the next page when the Node names one. */
type ListPage<TItem> = {
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
};

/** The pages after `cursor`, joined to the rows `held`, up to `left` more pages. */
const pagesFrom = <TItem, TFault, TContext>(
  page: (
    afterCursor?: string,
  ) => Effect.Effect<ListPage<TItem>, TFault, TContext>,
  {
    cursor,
    held,
    left,
  }: {
    readonly cursor?: string;
    readonly held: readonly TItem[];
    readonly left: number;
  },
): Effect.Effect<EveryPage<TItem>, TFault, TContext> =>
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
 * one named (`nextCursor`), up to `maxPages` pages. A page that fails the
 * read fails the whole, so a view never shows part of a list as the whole.
 */
export const readEveryPage = <TItem, TFault, TContext>(
  page: (
    afterCursor?: string,
  ) => Effect.Effect<ListPage<TItem>, TFault, TContext>,
  maxPages = MAX_LIST_PAGES,
): Effect.Effect<EveryPage<TItem>, TFault, TContext> =>
  pagesFrom(page, { held: [], left: maxPages });
