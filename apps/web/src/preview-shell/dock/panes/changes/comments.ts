import type { NumberedLine } from "./diff";

/** One inline comment a person left on a range of diff lines, before the pane sends it. */
export type DiffComment = {
  readonly body: string;
  readonly id: string;
  /** The commented lines, first to last, as the diff numbers them. */
  readonly lines: readonly NumberedLine[];
  readonly path: string;
};

/** The Node takes a turn's text up to 16 KiB (`MAX_TURN_INPUT_BYTES`). */
export const MAX_MESSAGE_BYTES = 16 * 1024;

/** The lines of code a comment quotes; a longer range quotes its first lines and counts the rest. */
const QUOTED_LINES = 8;

/** A quoted line keeps this length, so one minified line cannot fill the message. */
const QUOTED_CHARS = 200;

const MARK = { added: "+", context: " ", removed: "-" } as const;

/** The number a line goes by: the new file's, or the old file's for a removed line. */
const numberOf = (line: NumberedLine) => ({
  number: line.new ?? line.old ?? 0,
  old: line.new === undefined,
});

const sideOf = (old: boolean) => (old ? "old " : "");

/** `line 12`, `lines 12–14`, `old line 4`, `old lines 4–6`, or `old line 4 to line 7` across both sides. */
export const lineLabelOf = (lines: readonly NumberedLine[]): string => {
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined || last === undefined) return "";
  const from = numberOf(first);
  const to = numberOf(last);
  if (lines.length === 1)
    return `${sideOf(from.old)}line ${String(from.number)}`;
  if (from.old === to.old)
    return `${sideOf(from.old)}lines ${String(from.number)}–${String(to.number)}`;
  return `${sideOf(from.old)}line ${String(from.number)} to ${sideOf(to.old)}line ${String(to.number)}`;
};

const quotedLineOf = ({ kind, text }: NumberedLine) =>
  `${MARK[kind]}${text.length > QUOTED_CHARS ? `${text.slice(0, QUOTED_CHARS)}…` : text}`;

const quoteOf = (lines: readonly NumberedLine[]): string => {
  const shown = lines.slice(0, QUOTED_LINES).map(quotedLineOf);
  const more = lines.length - shown.length;
  return [
    "```diff",
    ...shown,
    ...(more > 0
      ? [`… ${String(more)} more line${more === 1 ? "" : "s"}`]
      : []),
    "```",
  ].join("\n");
};

/** One comment as a numbered item: where, the quoted code, then the person's words. */
const itemOf = (comment: DiffComment, index: number) =>
  [
    `${String(index + 1)}. \`${comment.path}\` ${lineLabelOf(comment.lines)}`,
    quoteOf(comment.lines),
    comment.body.trim(),
  ].join("\n");

/** What sending the comments would send: the message, or why it cannot go as one. */
export type CommentsMessage =
  | { readonly bytes: number; readonly status: "too-long" }
  | { readonly status: "empty" }
  | { readonly status: "ready"; readonly text: string };

/**
 * Every comment as one message to the Session, in the order the files and
 * lines appear: a short request, then one numbered item per comment with
 * the file, the lines and the quoted code. A comment with no words drops
 * out. A message over the Node's 16 KiB turn limit fails here, before any
 * request.
 */
export const commentsMessageOf = (
  comments: readonly DiffComment[],
): CommentsMessage => {
  const kept = comments.filter(({ body }) => body.trim() !== "");
  if (kept.length === 0) return { status: "empty" };
  const text = [
    `Review comments on your changes (${String(kept.length)}). Address each one, then reply with what you changed.`,
    ...kept.map(itemOf),
  ].join("\n\n");
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > MAX_MESSAGE_BYTES
    ? { bytes, status: "too-long" }
    : { status: "ready", text };
};

/** Where a comment sorts: its file's place in the list, then its first line. */
const rankOf = (comment: DiffComment, fileOrder: readonly string[]) => {
  const file = fileOrder.indexOf(comment.path);
  const first = comment.lines[0];
  return {
    file: file === -1 ? fileOrder.length : file,
    line: first === undefined ? 0 : numberOf(first).number,
  };
};

/** The comments with `comment` added, in file order then line order, so the message reads top to bottom. */
export const withComment = <TComment extends DiffComment>(
  comments: readonly TComment[],
  comment: TComment,
  fileOrder: readonly string[],
): readonly TComment[] =>
  [...comments, comment].toSorted((left, right) => {
    const a = rankOf(left, fileOrder);
    const b = rankOf(right, fileOrder);
    return a.file - b.file || a.line - b.line;
  });
