import { askEveryNode, isControlCharacter } from "@maiaos/sdk";
import { Effect, Result } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  LOCAL_SHELL_NODE,
  type NodeEntry,
  readNode,
} from "../../connection";
import type { NodeChoice } from "../../host";
import type {
  MessageHit,
  OtherNode,
  SilentNode,
} from "../../preview-shell/launcher";

/** How long the typed words rest before the page asks the Node, so each letter sends no request. */
export const SEARCH_PAUSE = "200 millis";
/** The hits one search asks for: a page the launcher lists a group of, with room for the Sessions it already shows. */
export const SEARCH_ROWS = 20;

/**
 * The words as the Node takes them: a character the protocol keeps out of
 * one line of text, such as a pasted zero-width space or a soft hyphen,
 * splits words like a space. An empty string means no word remains.
 */
const wordsOf = (query: string): string =>
  Array.from(query, (character) =>
    isControlCharacter(character) ? " " : character,
  )
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trim();

/** What one search found: the hits, and the host's other Nodes it could not read. */
export type SearchFound = {
  readonly hits: readonly MessageHit[];
  readonly silent: readonly SilentNode[];
};

const NOTHING: SearchFound = { hits: [], silent: [] };

/** Why a Node the host's registry calls not ready was not asked. */
export const NOT_READY = "Its registry says it cannot serve now.";

/** One `session.search` page, of one Project or, without one, of every Session the caller reads. */
const searchOf = (query: string, projectId?: string) =>
  readNode((client, options) =>
    client.call(
      "session.search",
      {
        limit: SEARCH_ROWS,
        ...(projectId === undefined ? {} : { projectId }),
        query,
      },
      options,
    ),
  ).pipe(Effect.map(({ items }) => items));

/** One hit as the Node answers it. */
type SessionSearchHit = Effect.Success<ReturnType<typeof searchOf>>[number];

/** A Node's hits as the launcher takes them: title hits first, then message hits, each in the Node's order. */
const hitsOf = (
  items: readonly SessionSearchHit[],
  node?: OtherNode,
): readonly MessageHit[] =>
  [
    ...items.filter(({ field }) => field === "title"),
    ...items.filter(({ field }) => field === "message"),
  ].map(({ sessionId, snippet, title }): MessageHit => ({
    ...(node === undefined ? {} : { node }),
    sessionId,
    snippet,
    ...(node === undefined || title === undefined ? {} : { title }),
  }));

type Outcome = Result.Result<readonly SessionSearchHit[], Fault>;

/** Another Node to ask, and its read over that Node's own connection. */
type OtherRead = {
  readonly node: OtherNode;
  readonly read: Effect.Effect<readonly SessionSearchHit[], Fault>;
};

/** The row that stands for the host's other Nodes when their list does not load: the search cannot say which they are. */
export const OTHER_NODES = { key: "nodes", label: "Other Nodes" };

/** Why another Node gave no hits, in words a row can carry. */
const reasonOf = (fault: Fault) =>
  fault === "busy"
    ? "It is busy. Search again in a moment."
    : FAULT_MESSAGES[fault];

/** The listed Nodes besides the page's: the ones to ask, and a row for each its registry calls not ready. */
const othersIn = (
  choice: NodeChoice,
  listed: readonly NodeEntry[],
  query: string,
) => {
  const others = listed.filter(({ key }) => key !== choice.current.key);
  return {
    asked: others
      .filter(({ reachable }) => reachable)
      .map((entry): OtherRead => ({
        node: { key: entry.key, label: entry.label },
        read: choice.readOn(entry, searchOf(query)),
      })),
    unasked: others
      .filter(({ reachable }) => !reachable)
      .map(({ key, label }): SilentNode => ({ key, label, reason: NOT_READY })),
  };
};

/** The host's Nodes besides the page's: the ones to ask, and a row for each its registry calls not ready, or one row when the list does not load. */
const otherNodesOf = (
  choice: NodeChoice | undefined,
  query: string,
): Effect.Effect<{
  readonly asked: readonly OtherRead[];
  readonly unasked: readonly SilentNode[];
}> =>
  choice === undefined
    ? Effect.succeed({ asked: [], unasked: [] })
    : choice.list.pipe(
        Effect.map((listed) => othersIn(choice, listed, query)),
        Effect.catch((error) =>
          Effect.succeed({
            asked: [],
            unasked: [{ ...OTHER_NODES, reason: reasonOf(error) }],
          }),
        ),
      );

/** One asked Node's outcome: `own` for the page's Node, whose hits the sidebar already places, so they name no Node. */
type Answered = {
  readonly node: OtherNode;
  readonly outcome: Outcome;
  readonly own: boolean;
};

/** Every hit, the page's Node's first, and a row for each Node that failed or was not asked. */
const foundOf = (
  answered: readonly Answered[],
  unasked: readonly SilentNode[],
): SearchFound => ({
  hits: answered.flatMap(({ node, outcome, own }) =>
    Result.isSuccess(outcome)
      ? hitsOf(outcome.success, own ? undefined : node)
      : [],
  ),
  silent: [
    ...answered.flatMap(({ node, outcome }) =>
      Result.isFailure(outcome)
        ? [{ ...node, reason: reasonOf(outcome.failure) }]
        : [],
    ),
    ...unasked,
  ],
});

/** Each read's outcome, Node by Node in order; one past the fleet deadline is `offline`. */
const askEvery = <TRequirements>(
  reads: readonly Effect.Effect<
    readonly SessionSearchHit[],
    Fault,
    TRequirements
  >[],
) =>
  askEveryNode(
    reads.map((reach, index) => ({ node: String(index), reach })),
    (read) =>
      Effect.result(read).pipe(
        Effect.map((value) => ({ ok: true as const, value })),
      ),
  ).pipe(
    Effect.map((answers) =>
      answers.map(({ result }): Outcome =>
        result.ok ? result.value : Result.fail("offline"),
      ),
    ),
  );

/**
 * The page's Node's `mine`, then every other Node the host reaches, as one
 * find. Each Node stands alone: one that fails or misses the deadline, the
 * page's own included, gets its row and the rest still show. The page's
 * Node asked alone fails the search with its fault, as a read of it.
 */
const searchEvery = <TRequirements>(
  words: string,
  mine: Effect.Effect<readonly SessionSearchHit[], Fault, TRequirements>,
  choice?: NodeChoice,
) =>
  Effect.gen(function* () {
    const { asked, unasked } = yield* otherNodesOf(choice, words);
    const outcomes = yield* askEvery([mine, ...asked.map(({ read }) => read)]);
    const [own = Result.succeed([])] = outcomes;
    if (asked.length === 0 && Result.isFailure(own))
      return yield* Effect.fail(own.failure);
    const page = choice?.current ?? LOCAL_SHELL_NODE;
    const nodes = [
      { node: { key: page.key, label: page.label }, own: true },
      ...asked.map(({ node }) => ({ node, own: false })),
    ];
    return foundOf(
      nodes.flatMap((asking, index) => {
        const outcome = outcomes[index];
        return outcome === undefined ? [] : [{ ...asking, outcome }];
      }),
      unasked,
    );
  });

/**
 * The search over what Sessions say (`session.search`) for the words the
 * person typed, after the pause. On the page's Node: one read for each
 * Project the sidebar lists, four at a time, so hits in other Workspaces
 * never fill the page. On each other Node the host reaches: one read of
 * every Session it lets the page read, each hit naming its Node. With
 * other Nodes, each Node, the page's own too, answers within the fleet's
 * 12 s (the SDK's `askEveryNode`); one that does not, refuses, or that the
 * registry calls not ready gets a row, never a silent drop, and one slow
 * Node never fails the rest. The page's Node alone has no deadline and its
 * failure fails the search. Interrupting it, as a new letter does, ends
 * the wait or aborts the reads.
 */
export const readSessionSearch = (
  query: string,
  projectIds: readonly string[],
  choice?: NodeChoice,
): Effect.Effect<SearchFound, Fault, Connection> => {
  const words = wordsOf(query);
  const mine = Effect.forEach(projectIds, (id) => searchOf(words, id), {
    concurrency: 4,
  }).pipe(Effect.map((pages) => pages.flat()));
  return Effect.sleep(SEARCH_PAUSE).pipe(
    Effect.andThen(
      words === "" || projectIds.length === 0
        ? Effect.succeed(NOTHING)
        : searchEvery(words, mine, choice),
    ),
  );
};
