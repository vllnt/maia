import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

/** Where a page ended: the last hit's tier (title before message), match score, time and key. */
export type SearchPosition = {
  readonly at: string;
  readonly key: string;
  readonly score: number;
  readonly tier: 0 | 1;
};

const nonEmpty = Schema.String.check(Schema.isMinLength(1));
const positionSchema = Schema.fromJsonString(
  Schema.Tuple([
    Schema.Literals([0, 1]),
    Schema.Number.check(Schema.isFinite()),
    nonEmpty,
    nonEmpty,
  ]),
);
const decodePosition = Schema.decodeUnknownSync(positionSchema);
const encodePosition = Schema.encodeSync(positionSchema);

/** The opaque cursor of a page: the position of its last hit, so the next page starts right after it. */
export const encodeCursor = (position: SearchPosition): string =>
  Buffer.from(
    encodePosition([position.tier, position.score, position.at, position.key]),
  ).toString("base64url");

/** The position a cursor names; the Node refuses a cursor it did not issue. */
export const decodeCursor = (cursor: string): SearchPosition => {
  try {
    const [tier, score, at, key] = decodePosition(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    return { at, key, score, tier };
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The Session search cursor is invalid.",
    );
  }
};
