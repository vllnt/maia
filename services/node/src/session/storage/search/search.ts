import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  DEFAULT_SESSION_SEARCH_PAGE_SIZE,
  type SessionSearchHit,
  type SessionSearchParameters,
  sessionSearchParametersSchema,
  type SessionSearchResult,
  sessionSearchResultSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { decodeCursor, encodeCursor, type SearchPosition } from "./cursor.js";
import { matchExpressionOf } from "./query.js";
import {
  MATCH_END,
  MATCH_START,
  type SearchSnippet,
  snippetOf,
} from "./snippet.js";

/** Words a message snippet reads around a match, before the bound cuts it. */
const SNIPPET_WORDS = 20;

/** SQL NULL, for a bound parameter that has no value. */
const sqlNull = Option.getOrNull(Option.none());

const hitRowSchema = Schema.Struct({
  at: Schema.String,
  key: Schema.String,
  projectId: Schema.String,
  score: Schema.Number,
  seq: Schema.Number,
  sessionId: Schema.String,
  tier: Schema.Literals([0, 1]),
  title: Schema.NullOr(Schema.String),
});
type HitRow = typeof hitRowSchema.Type;
const decodeHitRow = Schema.decodeUnknownSync(hitRowSchema, {
  onExcessProperty: "error",
});

const titleMarkedSchema = Schema.Struct({
  marked: Schema.NullOr(Schema.String),
});
const decodeTitleMarked = Schema.decodeUnknownSync(titleMarkedSchema);
const turnMarkedSchema = Schema.Struct({
  input: Schema.NullOr(Schema.String),
  response: Schema.NullOr(Schema.String),
});
const decodeTurnMarked = Schema.decodeUnknownSync(turnMarkedSchema);

/**
 * Every title hit (tier 0) and message hit (tier 1) of the words, narrowed to
 * the Project a query names, with the score each index gives it (the lower,
 * the closer), then the hits after the cursor's position in the order of
 * `ORDER BY`: title hits first, then the closer match, then the newer, then
 * the key. The page and the cursor use the same four values.
 */
const PAGE_SQL = `
WITH hits AS MATERIALIZED (
  SELECT 0 AS tier, bm25(session_title_index) AS score, s.updated_at AS at,
         s.session_id AS key, s.sequence AS seq, s.session_id AS sessionId,
         w.project_id AS projectId, s.title AS title
    FROM session_title_index
    JOIN sessions AS s ON s.sequence = session_title_index.rowid
    JOIN workspaces AS w ON w.workspace_id = s.workspace_id
   WHERE session_title_index MATCH :match
     AND (:project IS NULL OR w.project_id = :project)
  UNION ALL
  SELECT 1, bm25(session_turn_index), t.updated_at, t.turn_id, t.sequence,
         s.session_id, w.project_id, s.title
    FROM session_turn_index
    JOIN session_turns AS t ON t.sequence = session_turn_index.rowid
    JOIN sessions AS s ON s.session_id = t.session_id
    JOIN workspaces AS w ON w.workspace_id = s.workspace_id
   WHERE session_turn_index MATCH :match
     AND (:project IS NULL OR w.project_id = :project)
)
SELECT tier, score, at, key, seq, sessionId, projectId, title FROM hits
 WHERE :tier IS NULL
    OR tier > :tier
    OR (tier = :tier AND (score > :score
        OR (score = :score AND (at < :at OR (at = :at AND key > :key)))))
 ORDER BY tier, score, at DESC, key
 LIMIT :limit`;

const hitRows = (
  database: DatabaseSync,
  input: {
    readonly after?: SearchPosition;
    readonly limit: number;
    readonly match: string;
    readonly projectId?: string;
  },
): readonly HitRow[] =>
  database
    .prepare(PAGE_SQL)
    .all({
      at: input.after?.at ?? sqlNull,
      key: input.after?.key ?? sqlNull,
      limit: input.limit,
      match: input.match,
      project: input.projectId ?? sqlNull,
      score: input.after?.score ?? sqlNull,
      tier: input.after?.tier ?? sqlNull,
    } satisfies Record<string, SQLInputValue>)
    .map((row) => decodeHitRow(row));

/**
 * A hit's rowid as an SQL integer. `node:sqlite` binds a JS number as `real`,
 * and FTS5 drops a `rowid = <real>` filter beside `MATCH`, so the snippet
 * query would read the first matching row instead of this one.
 */
const rowidOf = (row: HitRow): bigint => BigInt(row.seq);

const countOf = (marked: null | string): number =>
  marked === null ? 0 : marked.split(MATCH_START).length - 1;

/** The Session's title, marked where the words match. */
const titleSnippet = (database: DatabaseSync, row: HitRow, match: string) => {
  const found = database
    .prepare(
      `SELECT highlight(session_title_index, 0, ?, ?) AS marked
         FROM session_title_index
        WHERE session_title_index MATCH ? AND rowid = ?`,
    )
    .get(MATCH_START, MATCH_END, match, rowidOf(row));
  return snippetOf(
    found === undefined
      ? (row.title ?? "")
      : (decodeTitleMarked(found).marked ?? ""),
  );
};

/** The turn's text the words match best, and who wrote it: the input unless the response holds more of them. */
const turnSnippet = (
  database: DatabaseSync,
  row: HitRow,
  match: string,
): { readonly role: "assistant" | "user"; readonly snippet: SearchSnippet } => {
  const found = database
    .prepare(
      `SELECT snippet(session_turn_index, 0, ?1, ?2, '…', ?5) AS input,
              snippet(session_turn_index, 1, ?1, ?2, '…', ?5) AS response
         FROM session_turn_index
        WHERE session_turn_index MATCH ?3 AND rowid = ?4`,
    )
    .get(MATCH_START, MATCH_END, match, rowidOf(row), SNIPPET_WORDS);
  const { input, response } =
    found === undefined
      ? { input: sqlNull, response: sqlNull }
      : decodeTurnMarked(found);
  return countOf(response) > countOf(input)
    ? { role: "assistant", snippet: snippetOf(response ?? "") }
    : { role: "user", snippet: snippetOf(input ?? "") };
};

const hitOf = (
  database: DatabaseSync,
  row: HitRow,
  match: string,
): SessionSearchHit => {
  const common = {
    at: row.at,
    projectId: row.projectId,
    sessionId: row.sessionId,
  };
  if (row.tier === 0) {
    const snippet = titleSnippet(database, row, match);
    return {
      ...common,
      field: "title",
      snippet,
      title: row.title ?? snippet.text,
    };
  }
  const { role, snippet } = turnSnippet(database, row, match);
  return {
    ...common,
    field: "message",
    role,
    snippet,
    ...(row.title === null ? {} : { title: row.title }),
    turnId: row.key,
  };
};

/** The page of hits one query's rows make, with the cursor of the next when the rows hold more than the limit. */
const resultOf = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly match: string;
    readonly rows: readonly HitRow[];
  },
): SessionSearchResult => {
  const page = input.rows.slice(0, input.limit);
  const last = page.at(-1);
  return sessionSearchResultSchema.parse({
    items: page.map((row) => hitOf(database, row, input.match)),
    method: "session.search",
    ...(input.rows.length > input.limit && last !== undefined
      ? { nextCursor: encodeCursor(last) }
      : {}),
  });
};

/**
 * One page of hits for the words of a query, over every Session title and
 * turn the Node holds or those of one Project: a hit for each title and for
 * each turn whose text holds every word. Title hits come first, then the
 * closer match, then the newer. The page ends at the position of its last
 * hit, so the next page starts there.
 */
export const searchSessions = (
  database: DatabaseSync,
  rawParameters: SessionSearchParameters,
): SessionSearchResult => {
  const parameters = sessionSearchParametersSchema.parse(rawParameters);
  const limit = parameters.limit ?? DEFAULT_SESSION_SEARCH_PAGE_SIZE;
  const after =
    parameters.afterCursor === undefined
      ? undefined
      : decodeCursor(parameters.afterCursor);
  const match = matchExpressionOf(parameters.query);
  const rows =
    match === undefined
      ? []
      : hitRows(database, {
          after,
          limit: limit + 1,
          match,
          projectId: parameters.projectId,
        });
  return resultOf(database, { limit, match: match ?? "", rows });
};
