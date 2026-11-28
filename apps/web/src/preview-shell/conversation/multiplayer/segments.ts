import { type MentionTarget, triggerOf } from "../../mentions";

/** A run of plain text, or a mention the text names; `at` is where it starts, so it keys a list. */
export type Segment =
  | {
      readonly at: number;
      readonly kind: "mention";
      readonly target: MentionTarget;
    }
  | { readonly at: number; readonly kind: "text"; readonly text: string };

/** A trigger at the start of the text or after a space or an opening bracket. */
const TRIGGER_AT = /(?:^|[\s([])([#@~])/gu;

/** A letter, digit, underscore or hyphen: a label that ends inside a longer word is not a match. */
const WORD = /[\p{L}\p{N}_-]/u;

type Span = {
  readonly end: number;
  readonly start: number;
  readonly target: MentionTarget;
};

const endsAt = (text: string, end: number) =>
  end >= text.length || !WORD.test(text.charAt(end));

/** The longest target whose label follows the trigger at `start`. */
const spanAt = (
  text: string,
  start: number,
  longestFirst: readonly MentionTarget[],
): Span | undefined => {
  const trigger = text.charAt(start);
  const target = longestFirst.find(
    ({ kind, label }) =>
      triggerOf(kind) === trigger &&
      text.startsWith(label, start + 1) &&
      endsAt(text, start + 1 + label.length),
  );
  return target === undefined
    ? undefined
    : { end: start + 1 + target.label.length, start, target };
};

type Cursor = { readonly at: number; readonly segments: readonly Segment[] };

const withSpan = (
  text: string,
  { at, segments }: Cursor,
  span: Span,
): Cursor =>
  span.start < at
    ? { at, segments }
    : {
        at: span.end,
        segments: [
          ...segments,
          ...(span.start > at
            ? [{ at, kind: "text" as const, text: text.slice(at, span.start) }]
            : []),
          { at: span.start, kind: "mention" as const, target: span.target },
        ],
      };

/**
 * Splits `text` into plain runs and the mentions it names. A mention is a
 * trigger (`@`, `#` or `~`) and the exact label of a candidate, which may hold
 * spaces; the longest label wins and a label that stops inside a word does not
 * match. A message keeps its text; a chip changes how the text reads.
 */
export const segmentsOf = (
  text: string,
  candidates: readonly MentionTarget[],
): readonly Segment[] => {
  const longestFirst = candidates.toSorted(
    (left, right) => right.label.length - left.label.length,
  );
  const spans = [...text.matchAll(TRIGGER_AT)].flatMap((match) => {
    const span = spanAt(text, match.index + match[0].length - 1, longestFirst);
    return span === undefined ? [] : [span];
  });
  const { at, segments } = spans.reduce<Cursor>(
    (cursor, span) => withSpan(text, cursor, span),
    { at: 0, segments: [] },
  );
  return at < text.length
    ? [...segments, { at, kind: "text", text: text.slice(at) }]
    : segments;
};
