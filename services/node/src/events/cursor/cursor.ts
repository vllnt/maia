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

export type CursorCheck =
  | { readonly claims: EventCursorClaims; readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "cursor_expired" | "invalid_cursor";
    };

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

/**
 * The claims of a cursor this key signed for this filter, expired or not, or
 * nothing: checks the prefix, the HMAC, the claims' shape and the filter, in
 * that order.
 */
export const authenticClaims = (
  key: Buffer,
  token: string,
  digest: string,
): EventCursorClaims | undefined => {
  if (!token.startsWith(EVENT_CURSOR_PREFIX)) return undefined;
  const encoded = token.slice(EVENT_CURSOR_PREFIX.length);
  const bytes = Buffer.from(encoded, "base64url");
  // Node decodes base64url leniently: accept one spelling per cursor.
  if (bytes.toString("base64url") !== encoded) return undefined;
  if (bytes.length <= MAC_BYTES) return undefined;
  const body = bytes.subarray(0, bytes.length - MAC_BYTES);
  const expected = signature(key, body);
  if (!timingSafeEqual(expected, bytes.subarray(bytes.length - MAC_BYTES)))
    return undefined;
  let decoded: unknown;
  try {
    decoded = decodeJson(body.toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = eventCursorClaimsSchema.safeParse(decoded);
  return parsed.success && parsed.data.filterDigest === digest
    ? parsed.data
    : undefined;
};

/** Checks the prefix, the HMAC, the claims' shape, the filter and the expiry, in that order. */
export const verifyCursor = (
  key: Buffer,
  token: string,
  input: { readonly digest: string; readonly now: string },
): CursorCheck => {
  const claims = authenticClaims(key, token, input.digest);
  if (claims === undefined) return invalid;
  return Date.parse(claims.expiresAt) <= Date.parse(input.now)
    ? { ok: false, reason: "cursor_expired" }
    : { claims, ok: true };
};
