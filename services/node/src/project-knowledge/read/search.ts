import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
  MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  knowledgeRevision,
  MAX_PROJECT_KNOWLEDGE_SEARCH_TERMS,
  type ProjectKnowledgeSearchResult,
} from "../stored/index.js";

const hitRowSchema = Schema.Struct({
  excerpt: Schema.String,
  path: Schema.String,
});
const decodeHit = Schema.decodeUnknownSync(hitRowSchema, {
  onExcessProperty: "error",
});

/** Characters before the first match that a hit's excerpt keeps, and the excerpt's length in characters. */
const EXCERPT_LEAD = 64;
const EXCERPT_LENGTH = 384;

const atLeastMinimumCharacters = new RegExp(
  `^[\\s\\S]{${String(MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS)}}`,
  "u",
);

/**
 * The words a search matches: the query's whitespace-separated terms of at
 * least the trigram length, without repeats, up to the term cap. A trigram
 * index matches nothing shorter, so shorter terms drop out.
 */
export const searchTerms = (query: string): readonly string[] =>
  [
    ...new Set(
      query.split(/\s+/u).filter((term) => atLeastMinimumCharacters.test(term)),
    ),
  ].slice(0, MAX_PROJECT_KNOWLEDGE_SEARCH_TERMS);

/** SQLite's `lower` folds ASCII letters alone, so the scan folds the same way. */
const asciiLower = (term: string): string =>
  term.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase());

/** An excerpt as one line cut to the snippet cap at a character boundary. */
export const boundedSnippet = (excerpt: string): string => {
  const line = excerpt.replaceAll(/\s+/gu, " ").trim();
  const bytes = Buffer.from(line, "utf8");
  return bytes.byteLength <= MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES
    ? line
    : bytes
        .subarray(0, MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES)
        .toString("utf8")
        .replace(/�+$/u, "");
};

const EXCERPT = `substr(f.content, MAX(1, instr(lower(f.content), ?) - ${String(EXCERPT_LEAD)}), ${String(EXCERPT_LENGTH)})`;

type Hit = { readonly path: string; readonly snippet: string };

const hitsOf = (rows: readonly unknown[]): readonly Hit[] =>
  rows.map((row) => {
    const { excerpt, path } = decodeHit(row);
    return { path, snippet: boundedSnippet(excerpt) };
  });

type SearchRun = {
  readonly limit: number;
  readonly projectId: string;
  readonly terms: readonly string[];
};

/** The index path: every term must match, best matches first, the Project's files alone. */
const indexHits = (database: DatabaseSync, search: SearchRun): readonly Hit[] =>
  hitsOf(
    database
      .prepare(
        `SELECT f.path AS path, ${EXCERPT} AS excerpt
           FROM project_knowledge_index
           JOIN project_knowledge_files AS f ON f.file_id = project_knowledge_index.rowid
          WHERE project_knowledge_index MATCH ? AND f.project_id = ?
          ORDER BY bm25(project_knowledge_index), f.path
          LIMIT ?`,
      )
      .all(
        asciiLower(search.terms[0] ?? ""),
        search.terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" "),
        search.projectId,
        search.limit,
      ),
  );

/** The scan path, for an index that cannot answer: the same terms over the Project's files, bounded by the same limit. */
const scanHits = (database: DatabaseSync, search: SearchRun): readonly Hit[] =>
  hitsOf(
    database
      .prepare(
        `SELECT f.path AS path, ${EXCERPT} AS excerpt
           FROM project_knowledge_files AS f
          WHERE f.project_id = ?${search.terms
            .map(() => " AND instr(lower(f.content), ?) > 0")
            .join("")}
          ORDER BY f.path
          LIMIT ?`,
      )
      .all(
        asciiLower(search.terms[0] ?? ""),
        search.projectId,
        ...search.terms.map(asciiLower),
        search.limit,
      ),
  );

const searchRunOf = (
  projectId: string,
  parameters: { readonly limit?: number; readonly query: string },
): SearchRun => {
  const terms = searchTerms(parameters.query);
  if (terms.length === 0)
    throw makeNodeRuntimeError(
      "frame_invalid",
      `A knowledge search needs a term of at least ${String(MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS)} characters.`,
    );
  return {
    limit: Math.min(
      parameters.limit ?? DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS,
      MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
    ),
    projectId,
    terms,
  };
};

const answeredSearch = (database: DatabaseSync, run: SearchRun) => {
  try {
    return { hits: indexHits(database, run), via: "index" as const };
  } catch {
    return { hits: scanHits(database, run), via: "scan" as const };
  }
};

/**
 * A bounded keyword search over one Project's files. A query with no term of
 * the trigram length refuses, naming that length. The trigram index answers;
 * if it fails, a bounded scan answers instead and `via` says so.
 */
export const searchKnowledge = (
  database: DatabaseSync,
  projectId: string,
  parameters: { readonly limit?: number; readonly query: string },
): {
  readonly result: ProjectKnowledgeSearchResult;
  readonly via: "index" | "scan";
} => {
  const { hits, via } = answeredSearch(
    database,
    searchRunOf(projectId, parameters),
  );
  return {
    result: {
      hits: [...hits],
      method: "project.knowledge.search",
      projectId,
      revision: knowledgeRevision(database, projectId),
    },
    via,
  };
};
