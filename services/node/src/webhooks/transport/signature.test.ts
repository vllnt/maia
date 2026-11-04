import { createHmac, timingSafeEqual } from "node:crypto";

import { describe, expect, it } from "vitest";

import { signBody, verifyBody } from "./signature.js";

const body = new TextEncoder().encode('{"a":1}');
const secret = "shh";
const now = 1_800_000_000;

describe("signBody and verifyBody", () => {
  it("signs a known vector", () => {
    expect(signBody(secret, now, body)).toBe(
      "v1=9bc271939cf22d67d5493bde845408d464f929e20665fcb349b27a18485e9fc9",
    );
  });

  it("accepts the signature of the exact bytes within the window", () => {
    const signature = signBody(secret, now, body);
    expect(
      verifyBody({
        body,
        nowSeconds: now + 299,
        secret,
        signature,
        timestamp: String(now),
      }),
    ).toBe(true);
  });

  it("rejects a changed body, secret, timestamp or format", () => {
    const signature = signBody(secret, now, body);
    const base = {
      body,
      nowSeconds: now,
      secret,
      signature,
      timestamp: String(now),
    };
    expect(
      verifyBody({ ...base, body: new TextEncoder().encode('{"a":2}') }),
    ).toBe(false);
    expect(verifyBody({ ...base, secret: "other" })).toBe(false);
    expect(verifyBody({ ...base, timestamp: String(now + 1) })).toBe(false);
    expect(verifyBody({ ...base, signature: signature.toUpperCase() })).toBe(
      false,
    );
    expect(verifyBody({ ...base, signature: signature.slice(3) })).toBe(false);
  });

  it("rejects a timestamp outside the 300 second window", () => {
    const signature = signBody(secret, now, body);
    const base = { body, secret, signature, timestamp: String(now) };
    expect(verifyBody({ ...base, nowSeconds: now + 301 })).toBe(false);
    expect(verifyBody({ ...base, nowSeconds: now - 301 })).toBe(false);
  });
});

/**
 * The receiver snippet of "Subscribe to Maia events", written without
 * `signature.ts` so the guide stands on the wire format alone.
 */
const verifyMaiaWebhook = (
  secret: string,
  headers: Headers,
  rawBody: Buffer,
): boolean => {
  const timestamp = headers.get("maia-timestamp") ?? "";
  const given = headers.get("maia-signature") ?? "";
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!/^\d{1,12}$/u.test(timestamp) || !(age <= 300)) return false;
  const expected = `v1=${createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest("hex")}`;
  return (
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  );
};

describe("the receiver snippet in the subscription guide", () => {
  const stamp = Math.floor(Date.now() / 1000);
  const raw = Buffer.from(body);
  const headersFor = (signedAt: number, signature?: string) =>
    new Headers([
      ["maia-signature", signature ?? signBody(secret, signedAt, body)],
      ["maia-timestamp", String(signedAt)],
    ]);

  it("accepts what the Node signs, over the raw bytes", () => {
    expect(verifyMaiaWebhook(secret, headersFor(stamp), raw)).toBe(true);
  });

  it("rejects the fixed vector once its timestamp is old", () => {
    expect(verifyMaiaWebhook(secret, headersFor(now), raw)).toBe(false);
  });

  it("rejects a re-serialized body, another secret, a stale timestamp and a malformed header", () => {
    const fresh = headersFor(stamp);
    expect(verifyMaiaWebhook(secret, fresh, Buffer.from('{"a": 1}'))).toBe(
      false,
    );
    expect(verifyMaiaWebhook("other", fresh, raw)).toBe(false);
    expect(verifyMaiaWebhook(secret, headersFor(stamp - 301), raw)).toBe(false);
    expect(verifyMaiaWebhook(secret, headersFor(stamp, "v1=zz"), raw)).toBe(
      false,
    );
    expect(verifyMaiaWebhook(secret, new Headers(), raw)).toBe(false);
  });
});
