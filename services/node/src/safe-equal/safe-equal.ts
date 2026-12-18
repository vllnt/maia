import { timingSafeEqual } from "node:crypto";

/** A byte string, or text compared as its UTF-8 bytes. */
type Comparable = string | Uint8Array;

const bytesOf = (value: Comparable): Uint8Array =>
  typeof value === "string" ? Buffer.from(value, "utf8") : value;

/**
 * Whether two secrets, proofs or digests hold the same bytes, in time set by
 * their length, not their content. Text compares as UTF-8, so two strings of
 * equal length in characters but not in bytes are unequal rather than an
 * error. A length mismatch returns false at once: every caller compares
 * values whose length is public, such as a digest or a fixed-size proof.
 */
export const safeEqual = (left: Comparable, right: Comparable): boolean => {
  const first = bytesOf(left);
  const second = bytesOf(right);
  return (
    first.byteLength === second.byteLength && timingSafeEqual(first, second)
  );
};
