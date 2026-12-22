import { randomBytes } from "node:crypto";

import type { EventCursorClaims } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  authenticClaims,
  filterDigest,
  mintCursor,
  verifyCursor,
} from "./cursor.js";

const key = randomBytes(32);
const now = "2026-10-31T10:00:00.000Z";
const input = { digest: filterDigest({}), now };
const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const claims: EventCursorClaims = {
  epoch: "0123456789abcdef0123456789abcdef",
  expiresAt: "2026-11-30T10:00:00.000Z",
  filterDigest: filterDigest({}),
  node: "node_local",
  seq: "42",
};

describe("event cursors", () => {
  it("round-trips the claims under the same key", () => {
    expect(verifyCursor(key, mintCursor(key, claims), input)).toEqual({
      claims,
      ok: true,
    });
  });

  it("refuses another key, a changed claim, garbage and a bad prefix", () => {
    const token = mintCursor(key, claims);
    const flipped = `${token.slice(0, 20)}${token[20] === "A" ? "B" : "A"}${token.slice(21)}`;
    [
      verifyCursor(randomBytes(32), token, input),
      verifyCursor(key, flipped, input),
      verifyCursor(key, "ev1.", input),
      verifyCursor(key, "ev1.AAAA", input),
      verifyCursor(key, token.replace("ev1.", "ev2."), input),
    ].forEach((check) => {
      expect(check).toEqual({ ok: false, reason: "invalid_cursor" });
    });
  });

  it("accepts one spelling of a cursor", () => {
    const tokens = ["a", "ab", "abc", "abcd"].map((suffix) =>
      mintCursor(key, { ...claims, node: `node_${suffix}` }),
    );
    // Spare bits in the last character allow a second spelling.
    const token = tokens.find((candidate) => candidate.length % 4 !== 0) ?? "";
    const last = token.at(-1) ?? "";
    const other = Array.from({ length: BASE64URL.length }, (_, index) =>
      BASE64URL.charAt(index),
    ).find(
      (character) =>
        character !== last &&
        Buffer.from(
          `${token.slice(0, -1)}${character}`.slice(4),
          "base64url",
        ).equals(Buffer.from(token.slice(4), "base64url")),
    );
    expect(other).toBeDefined();
    expect(verifyCursor(key, token, input).ok).toBe(true);
    expect(
      verifyCursor(key, `${token.slice(0, -1)}${other ?? ""}`, input),
    ).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
  });

  it("checks the filter before the expiry", () => {
    const expired = mintCursor(key, { ...claims, expiresAt: now });
    expect(
      verifyCursor(key, expired, {
        digest: filterDigest({ kinds: ["a.y"] }),
        now,
      }),
    ).toEqual({ ok: false, reason: "invalid_cursor" });
  });

  it("refuses a signed token whose claims do not decode", () => {
    const bad = mintCursor(key, { ...claims, seq: "-1" });
    expect(verifyCursor(key, bad, input)).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
  });

  it("reports an expired cursor as expired, not invalid", () => {
    const token = mintCursor(key, { ...claims, expiresAt: now });
    expect(verifyCursor(key, token, input)).toEqual({
      ok: false,
      reason: "cursor_expired",
    });
  });

  it("keeps an expired cursor's claims for the reader, and none for a forged or foreign one", () => {
    const token = mintCursor(key, { ...claims, expiresAt: now });
    expect(authenticClaims(key, token, input.digest)).toEqual({
      ...claims,
      expiresAt: now,
    });
    expect(authenticClaims(randomBytes(32), token, input.digest)).toBe(
      undefined,
    );
    expect(authenticClaims(key, token, filterDigest({ kinds: ["a.y"] }))).toBe(
      undefined,
    );
  });

  it("digests a filter by content, not by the order of its kinds", () => {
    expect(filterDigest({ kinds: ["b.x", "a.y"] })).toBe(
      filterDigest({ kinds: ["a.y", "b.x", "a.y"] }),
    );
    expect(filterDigest({ kinds: ["a.y"] })).not.toBe(filterDigest({}));
    expect(filterDigest({ subject: { id: "s1", type: "session" } })).not.toBe(
      filterDigest({ subject: { id: "s2", type: "session" } }),
    );
  });
});
