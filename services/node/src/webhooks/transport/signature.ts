import { createHmac, timingSafeEqual } from "node:crypto";

/** The largest clock difference, in seconds, a receiver should accept. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const SIGNATURE_PATTERN = /^v1=[\da-f]{64}$/u;

/** `v1=<hex>`: HMAC-SHA256 over the ASCII timestamp, a dot, and the exact body bytes. */
export const signBody = (
  secret: string,
  timestamp: number,
  body: Uint8Array,
): string =>
  `v1=${createHmac("sha256", secret)
    .update(`${String(timestamp)}.`)
    .update(body)
    .digest("hex")}`;

/** The reference check a receiver runs on the raw bytes it received. */
export const verifyBody = (input: {
  readonly body: Uint8Array;
  readonly nowSeconds: number;
  readonly secret: string;
  readonly signature: string;
  readonly timestamp: string;
}): boolean => {
  const stamp = /^\d{1,12}$/u.test(input.timestamp)
    ? Number(input.timestamp)
    : Number.NaN;
  if (
    !Number.isFinite(stamp) ||
    Math.abs(input.nowSeconds - stamp) > SIGNATURE_TOLERANCE_SECONDS ||
    !SIGNATURE_PATTERN.test(input.signature)
  ) {
    return false;
  }
  const expected = Buffer.from(signBody(input.secret, stamp, input.body));
  const given = Buffer.from(input.signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
};
