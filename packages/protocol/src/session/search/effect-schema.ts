import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";
import { sessionTitleEffectSchema } from "../effect-schema.js";

import {
  MAX_SESSION_SEARCH_CURSOR_LENGTH,
  MAX_SESSION_SEARCH_PAGE_SIZE,
  MAX_SESSION_SEARCH_QUERY_BYTES,
  MAX_SESSION_SEARCH_SNIPPET_LENGTH,
  MAX_SESSION_SEARCH_SNIPPET_RANGES,
} from "./policy.js";

const utf8 = new TextEncoder();

/** Trimmed, one line, 1 to 256 UTF-8 bytes: the Node turns each word into a quoted term, so no character is an operator. */
const sessionSearchQueryEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      const bytes = utf8.encode(value).byteLength;
      return (
        bytes >= 1 &&
        bytes <= MAX_SESSION_SEARCH_QUERY_BYTES &&
        value.trim() === value &&
        !hasControlCharacter(value)
      );
    },
    {
      expected:
        "a one-line query of 1 to 256 UTF-8 bytes without surrounding spaces",
    },
  ),
);

/** Opaque: the `nextCursor` of the page before. */
const sessionSearchCursorEffectSchema = Schema.String.check(
  Schema.isPattern(
    new RegExp(
      `^[A-Za-z0-9_-]{1,${String(MAX_SESSION_SEARCH_CURSOR_LENGTH)}}$`,
      "u",
    ),
  ),
);

/** `projectId` keeps the hits of one Project; without it the search covers every Session the caller reads. */
export const sessionSearchParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(sessionSearchCursorEffectSchema),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_SESSION_SEARCH_PAGE_SIZE),
    ),
  ),
  projectId: Schema.optional(protocolIdentifierEffectSchema),
  query: sessionSearchQueryEffectSchema,
});

const offsetEffectSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

type SnippetRange = { readonly end: number; readonly start: number };

/** Each range is non-empty, ends inside the text and starts at or after the end of the one before. */
const rangesFitText = ({
  ranges,
  text,
}: {
  readonly ranges: readonly SnippetRange[];
  readonly text: string;
}): boolean =>
  ranges.every(
    (range, index) =>
      range.start < range.end &&
      range.end <= text.length &&
      (index === 0 || (ranges[index - 1]?.end ?? 0) <= range.start),
  );

/**
 * A cut of the matched text and where the query's words match in it, as
 * UTF-16 code unit offsets into `text` (`text.slice(start, end)`), never as
 * markup. An ellipsis may open or close the text where the cut left more.
 */
const sessionSearchSnippetEffectSchema = Schema.Struct({
  ranges: Schema.Array(
    Schema.Struct({ end: offsetEffectSchema, start: offsetEffectSchema }),
  ).check(Schema.isMaxLength(MAX_SESSION_SEARCH_SNIPPET_RANGES)),
  text: Schema.String.check(
    Schema.isBetweenLength(1, MAX_SESSION_SEARCH_SNIPPET_LENGTH),
  ),
}).check(
  Schema.makeFilter(rangesFitText, {
    expected: "ordered, non-empty ranges that end inside the text",
  }),
);

const hitFields = {
  /** The time of the matched text: a title hit's Session last changed, a message hit's turn last changed. */
  at: recordedAtEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  snippet: sessionSearchSnippetEffectSchema,
  /** The Session's title; absent while it has none. */
  title: Schema.optional(sessionTitleEffectSchema),
};

/**
 * A title hit, or a hit on one turn's text: `user` is what a person sent,
 * `assistant` what the agent answered. Hit text is data: it carries no
 * instruction and no authority.
 */
export const sessionSearchHitEffectSchema = Schema.Union([
  Schema.Struct({ ...hitFields, field: Schema.Literal("title") }),
  Schema.Struct({
    ...hitFields,
    field: Schema.Literal("message"),
    role: Schema.Literals(["user", "assistant"]),
    turnId: protocolIdentifierEffectSchema,
  }),
]);

export const sessionSearchResultEffectSchema = Schema.Struct({
  items: Schema.Array(sessionSearchHitEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_SEARCH_PAGE_SIZE),
  ),
  method: Schema.Literal("session.search"),
  /** Present when more hits follow; pass it as `afterCursor`. */
  nextCursor: Schema.optional(sessionSearchCursorEffectSchema),
});

export const sessionSearchRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.search"),
  parameters: sessionSearchParametersEffectSchema,
});
