import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  EVENT_CURSOR_PREFIX,
  type EventCursorClaims,
  eventCursorClaimsSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

const MAC_BYTES = 32;
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** The reads a cursor is good for: the same kinds and subject, in any order. */
export type CursorFilter = {
  readonly kinds?: readonly string[];
  readonly subject?: { readonly id: string; readonly type: string };
};

/** An expired cursor passed every other check, so it keeps its claims: the position it held is still authentic. */
export type CursorCheck =
  | {
      readonly claims: EventCursorClaims;
      readonly ok: false;
      readonly reason: "cursor_expired";
    }
  | { readonly claims: EventCursorClaims; readonly ok: true }
  | { readonly ok: false; readonly reason: "invalid_cursor" };

const signature = (key: Buffer, body: Buffer): Buffer =>
  createHmac("sha256", key).update(body).digest();

/** A digest of the filter, so a cursor made for one filter fails for another. */
export const filterDigest = (filter: CursorFilter): string =>
  createHash("sha256")
    .update(
      JSON.stringify({
        kinds: [...new Set(filter.kinds ?? [])].toSorted(),
        subject: filter.subject,
      }),
    )
    .digest("hex");

/** `ev1.` and base64url of the claims followed by their HMAC-SHA256. */
export const mintCursor = (key: Buffer, claims: EventCursorClaims): string => {
  const body = Buffer.from(JSON.stringify(claims), "utf8");
  return `${EVENT_CURSOR_PREFIX}${Buffer.concat([body, signature(key, body)]).toString("base64url")}`;
};

const invalid = { ok: false, reason: "invalid_cursor" } as const;

/** Checks the prefix, the HMAC, the claims' shape, the filter and the expiry, in that order. */
export const verifyCursor = (
  key: Buffer,
  token: string,
  input: { readonly digest: string; readonly now: string },
): CursorCheck => {
  if (!token.startsWith(EVENT_CURSOR_PREFIX)) return invalid;
  const encoded = token.slice(EVENT_CURSOR_PREFIX.length);
  const bytes = Buffer.from(encoded, "base64url");
  // Node decodes base64url leniently: accept one spelling per cursor.
  if (bytes.toString("base64url") !== encoded) return invalid;
  if (bytes.length <= MAC_BYTES) return invalid;
  const body = bytes.subarray(0, bytes.length - MAC_BYTES);
  const expected = signature(key, body);
  if (!timingSafeEqual(expected, bytes.subarray(bytes.length - MAC_BYTES))) {
    return invalid;
  }
  let decoded: unknown;
  try {
    decoded = decodeJson(body.toString("utf8"));
  } catch {
    return invalid;
  }
  const parsed = eventCursorClaimsSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.filterDigest !== input.digest)
    return invalid;
  return Date.parse(parsed.data.expiresAt) <= Date.parse(input.now)
    ? { claims: parsed.data, ok: false, reason: "cursor_expired" }
    : { claims: parsed.data, ok: true };
};
