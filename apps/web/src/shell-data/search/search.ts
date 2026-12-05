import { isControlCharacter } from "@maiaos/sdk";
import { Effect } from "effect";

import { readNode } from "../../connection";
import type { MessageHit } from "../../preview-shell/launcher";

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

/**
 * The Node's search over what Sessions say (`session.search`) for the words
 * the person typed, after the pause: one read for each Project the sidebar
 * lists, four at a time, so hits in other Workspaces never fill the page.
 * Title hits come first, then message hits, each Project's in the Node's
 * order. Interrupting it, as a new letter does, ends the wait or aborts the
 * reads.
 */
export const readSessionSearch = (
  query: string,
  projectIds: readonly string[],
) => {
  const words = wordsOf(query);
  return Effect.sleep(SEARCH_PAUSE).pipe(
    Effect.andThen(
      Effect.forEach(
        words === "" ? [] : projectIds,
        (projectId) =>
          readNode((client, options) =>
            client.call(
              "session.search",
              { limit: SEARCH_ROWS, projectId, query: words },
              options,
            ),
          ).pipe(Effect.map(({ items }) => items)),
        { concurrency: 4 },
      ),
    ),
    Effect.map((pages) => {
      const hits = pages.flat();
      return [
        ...hits.filter(({ field }) => field === "title"),
        ...hits.filter(({ field }) => field === "message"),
      ].map(({ sessionId, snippet }): MessageHit => ({ sessionId, snippet }));
    }),
  );
};
