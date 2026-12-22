import type { MentionTarget } from "../../../mentions";
import { segmentsOf } from "../../multiplayer";

/**
 * What a message's text links to. What the Node returned resolves, nothing
 * else: a mention or a bare Session id names a known candidate, a path names
 * a file the Node listed (a Session's changed files). The rest stays plain.
 */
export type LinkSource = {
  /** The mention candidates: people, Agents, Teams, Sessions, Projects, Workspaces. */
  readonly candidates: readonly MentionTarget[];
  /** The file paths the Node listed for this conversation, relative to the worktree. */
  readonly files: readonly string[];
};

/** A run of the text and what it reads as; `at` is where it starts, so it keys a list. */
export type LinkToken =
  | {
      readonly at: number;
      readonly href: string;
      readonly kind: "url";
      readonly text: string;
    }
  | {
      readonly at: number;
      readonly kind: "file";
      /** The line the text names (`path:12`); absent: the file itself. */
      readonly line?: number;
      readonly path: string;
      readonly text: string;
    }
  | {
      readonly at: number;
      readonly kind: "mention";
      readonly target: MentionTarget;
      /** The text as written: `@Name`, or a bare Session id. */
      readonly text: string;
    }
  | { readonly at: number; readonly kind: "text"; readonly text: string };

/** Punctuation that wraps a word without belonging to it: quotes, brackets, backticks, a full stop. */
const LEADING = /^[`'"([{<]+/u;
const TRAILING = /[`'".,;:!?)\]}>]+$/u;

const URL_SHAPE = /^https?:\/\/[^\s<>"`]+$/u;

/** `dir/file.ext`, `./file.ext` or `file.ext`, with an optional `:line` or `:line:column`. */
const FILE_SHAPE =
  /^(?:\.\/)?(?<path>[\w@.-]+(?:\/[\w@.-]+)*\.[\w-]+)(?::(?<line>\d+)(?::\d+)?)?$/u;

type Core = { readonly end: number; readonly start: number };

/** The word without its wrapping punctuation; nothing when the word is all punctuation. */
const coreOf = (word: string): Core | undefined => {
  const start = LEADING.exec(word)?.[0].length ?? 0;
  const end = word.length - (TRAILING.exec(word.slice(start))?.[0].length ?? 0);
  return end > start ? { end, start } : undefined;
};

type Linked = Exclude<LinkToken, { readonly kind: "text" }>;

const fileOf = (
  core: string,
  at: number,
  files: ReadonlySet<string>,
): Linked | undefined => {
  const match = FILE_SHAPE.exec(core);
  const path = match?.groups?.path;
  if (path === undefined || !files.has(path)) return undefined;
  const line = match?.groups?.line;
  return {
    at,
    kind: "file",
    ...(line === undefined ? {} : { line: Number(line) }),
    path,
    text: core,
  };
};

/** What a bare word can name: the known Sessions by id and the listed files. */
type Known = {
  readonly files: ReadonlySet<string>;
  readonly sessions: ReadonlyMap<string, MentionTarget>;
};

/** A link for one word's core: a URL, a known Session id, then a known file. */
const linkOf = (
  core: string,
  at: number,
  { files, sessions }: Known,
): Linked | undefined => {
  if (URL_SHAPE.test(core)) return { at, href: core, kind: "url", text: core };
  const session = sessions.get(core);
  if (session !== undefined)
    return { at, kind: "mention", target: session, text: core };
  return fileOf(core, at, files);
};

/** The links among a plain run's words, at their place in the run. */
const linksIn = (text: string, known: Known): readonly Linked[] =>
  [...text.matchAll(/\S+/gu)].flatMap((match) => {
    const core = coreOf(match[0]);
    if (core === undefined) return [];
    const link = linkOf(
      match[0].slice(core.start, core.end),
      match.index + core.start,
      known,
    );
    return link === undefined ? [] : [link];
  });

const runOf = (at: number, text: string): readonly LinkToken[] =>
  text === "" ? [] : [{ at, kind: "text", text }];

/** Splits a plain run (no mention inside) into text, URLs, Session ids and files, placed at `offset`. */
const plainTokens = (
  text: string,
  offset: number,
  known: Known,
): readonly LinkToken[] => {
  const { at, tokens } = linksIn(text, known).reduce<{
    readonly at: number;
    readonly tokens: readonly LinkToken[];
  }>(
    (cursor, link) => ({
      at: link.at + link.text.length,
      tokens: [
        ...cursor.tokens,
        ...runOf(cursor.at, text.slice(cursor.at, link.at)),
        link,
      ],
    }),
    { at: 0, tokens: [] },
  );
  return [...tokens, ...runOf(at, text.slice(at))].map((token) => ({
    ...token,
    at: token.at + offset,
  }));
};

/**
 * Splits a message's text into plain runs and links: mentions by label
 * (`@`, `#`, `~`), URLs, bare Session ids and file paths (`path:line`).
 * Joining every token's `text` gives the text back whole.
 */
export const tokensOf = (
  text: string,
  { candidates, files }: LinkSource,
): readonly LinkToken[] => {
  const known: Known = {
    files: new Set(files),
    sessions: new Map(
      candidates
        .filter(({ kind }) => kind === "session")
        .map((target) => [target.id, target] as const),
    ),
  };
  return segmentsOf(text, candidates).flatMap((segment, index, all) => {
    const end = all[index + 1]?.at ?? text.length;
    if (segment.kind === "mention")
      return [
        {
          at: segment.at,
          kind: "mention" as const,
          target: segment.target,
          text: text.slice(segment.at, end),
        },
      ];
    return plainTokens(segment.text, segment.at, known);
  });
};
