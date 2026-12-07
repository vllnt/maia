import type { ChangedFile } from "../..";

export type DiffLineKind = "added" | "context" | "removed";

/** A unified-diff line by its first character. */
export const diffLineKindOf = (line: string): DiffLineKind => {
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return "context";
};

/** The line text without its diff mark. */
export const diffTextOf = (line: string) => line.slice(1);

/** One line of a hunk with its numbers: the old file's for a removed line, the new file's for an added one, both for context. */
export type NumberedLine = {
  readonly kind: DiffLineKind;
  readonly new?: number;
  readonly old?: number;
  readonly text: string;
};

/** The first line numbers of `@@ -12,3 +14,5 @@`; 1 and 1 when the header does not parse. */
const startsOf = (header: string) => {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(header);
  return { new: Number(match?.[2] ?? 1), old: Number(match?.[1] ?? 1) };
};

/** A hunk's lines numbered from its header, as a reviewer cites them. */
export const numberedLinesOf = (hunk: {
  readonly header: string;
  readonly lines: readonly string[];
}): readonly NumberedLine[] => {
  const at = startsOf(hunk.header);
  return hunk.lines.map((line) => {
    const kind = diffLineKindOf(line);
    const text = diffTextOf(line);
    if (kind === "added") return { kind, new: at.new++, text };
    if (kind === "removed") return { kind, old: at.old++, text };
    return { kind, new: at.new++, old: at.old++, text };
  });
};

/** A file whose hunks hold more lines than this opens folded: a person unfolds it, and the pane stays fast. */
export const FOLD_LINES = 400;

/** The count of lines in a file's hunks. */
export const lineCountOf = (file: ChangedFile) =>
  file.hunks.reduce((sum, { lines }) => sum + lines.length, 0);

/** A piece of a code line for monochrome colouring: weight and shade, never hue. */
export type CodeToken = {
  readonly kind: "comment" | "keyword" | "number" | "plain" | "string";
  readonly text: string;
};

const KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "let",
  "match",
  "mut",
  "new",
  "null",
  "package",
  "pub",
  "return",
  "self",
  "static",
  "struct",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "undefined",
  "use",
  "var",
  "while",
  "yield",
]);

/** Line comments, strings, numbers and words, in that order of precedence. */
const TOKEN =
  /(?<comment>\/\/.*$|#(?![\w[!]).*$|--\s.*$)|(?<string>"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(?<number>\b\d[\d_.xXa-fA-F]*\b)|(?<word>[A-Za-z_$][\w$]*)/gu;

/** The kind of one match; a word that is no keyword stays plain. */
const tokenKindOf = (match: RegExpExecArray): CodeToken["kind"] | undefined => {
  const groups = match.groups ?? {};
  if (groups.comment !== undefined) return "comment";
  if (groups.string !== undefined) return "string";
  if (groups.number !== undefined) return "number";
  return KEYWORDS.has(match[0]) ? "keyword" : undefined;
};

/**
 * A code line split for quiet syntax colouring that knows no language: line
 * comments, strings, numbers and common keywords. A line over 2,000
 * characters stays plain, so a minified file costs nothing.
 */
export const tokensOf = (text: string): readonly CodeToken[] => {
  if (text.length > 2000) return [{ kind: "plain", text }];
  const { last, tokens } = [...text.matchAll(TOKEN)].reduce<{
    readonly last: number;
    readonly tokens: readonly CodeToken[];
  }>(
    (done, match) => {
      const kind = tokenKindOf(match);
      if (kind === undefined) return done;
      const gap = text.slice(done.last, match.index);
      return {
        last: match.index + match[0].length,
        tokens: [
          ...done.tokens,
          ...(gap === "" ? [] : [{ kind: "plain" as const, text: gap }]),
          { kind, text: match[0] },
        ],
      };
    },
    { last: 0, tokens: [] },
  );
  const rest = text.slice(last);
  return rest === "" ? tokens : [...tokens, { kind: "plain", text: rest }];
};

/** The insertions and deletions of every file with counts; a binary file adds none. */
export const diffTotalsOf = (files: readonly ChangedFile[]) => ({
  deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
  insertions: files.reduce((sum, file) => sum + (file.insertions ?? 0), 0),
});

/** The file name after the last slash, and the folder before it. */
export const splitPath = (path: string) => {
  const slash = path.lastIndexOf("/");
  return slash === -1
    ? { folder: "", name: path }
    : { folder: path.slice(0, slash), name: path.slice(slash + 1) };
};

/** The first line of the file's first hunk, where the change starts; none for a file with no hunk. */
export const firstLineOf = (file: ChangedFile): number | undefined => {
  const start = /^@@ -\d+(?:,\d+)? \+(\d+)/u.exec(file.hunks[0]?.header ?? "");
  const line = Number(start?.[1] ?? "0");
  return line > 0 ? line : undefined;
};
