import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  hasValidRegistrySignature,
  matchesIntegrity,
  type RegistryKeys,
  registryKeysSchema,
  type SignedVersion,
} from "./signature.js";

const NOW = Date.parse("2026-11-02T00:00:00Z");

/** Registry key lists arrive as JSON, where "never expires" is a null. */
const keyListOf = (...entries: readonly string[]): RegistryKeys =>
  Schema.decodeUnknownSync(registryKeysSchema)(
    JSON.parse(`{"keys":[${entries.join(",")}]}`),
  );

const NPM_SCHEME = "ecdsa-sha2-nistp256";

const entryOf = (input: {
  readonly expires?: string;
  readonly key: KeyObject;
  readonly keyid: string;
  readonly scheme?: string;
}) => {
  const expiry =
    input.expires === undefined ? "null" : JSON.stringify(input.expires);
  const key = input.key
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const scheme = input.scheme ?? NPM_SCHEME;
  return `{"expires":${expiry},"key":"${key}","keyid":"${input.keyid}","keytype":"${scheme}","scheme":"${scheme}"}`;
};

const makeKey = (keyid: string, expires?: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    entry: entryOf({
      key: publicKey,
      keyid,
      ...(expires === undefined ? {} : { expires }),
    }),
    sign: (message: string) =>
      createSign("SHA256").update(message).sign(privateKey, "base64"),
  };
};

const integrityOf = (bytes: string) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

const signed = (
  sign: (message: string) => string,
  keyid: string,
): SignedVersion => {
  const integrity = integrityOf("tarball");
  return {
    integrity,
    name: "@maiaos/node",
    signatures: [
      { keyid, sig: sign(`@maiaos/node@1.0.0-canary.1:${integrity}`) },
    ],
    version: "1.0.0-canary.1",
  };
};

const signedBy = (privateKey: KeyObject, keyid: string): SignedVersion =>
  signed(
    (message) =>
      createSign("SHA256").update(message).sign(privateKey, "base64"),
    keyid,
  );

describe("registry signature", () => {
  const key = makeKey("SHA256:known");
  const keys = keyListOf(key.entry);

  it("accepts a signature from a known key", () => {
    expect(
      hasValidRegistrySignature(signed(key.sign, "SHA256:known"), keys, NOW),
    ).toBe(true);
  });

  it("refuses a signature made for another version or integrity", () => {
    const published = signed(key.sign, "SHA256:known");
    expect(
      hasValidRegistrySignature({ ...published, version: "1.0.0" }, keys, NOW),
    ).toBe(false);
    expect(
      hasValidRegistrySignature(
        { ...published, integrity: integrityOf("other") },
        keys,
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses a signature from another key, an unknown key id and no signature", () => {
    const stranger = makeKey("SHA256:known");
    expect(
      hasValidRegistrySignature(
        signed(stranger.sign, "SHA256:known"),
        keys,
        NOW,
      ),
    ).toBe(false);
    expect(
      hasValidRegistrySignature(signed(key.sign, "SHA256:unknown"), keys, NOW),
    ).toBe(false);
    expect(
      hasValidRegistrySignature(
        { ...signed(key.sign, "SHA256:known"), signatures: [] },
        keys,
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses an expired key and a key that is not a key", () => {
    const expired = makeKey("SHA256:old", "2026-10-01T00:00:00Z");
    expect(
      hasValidRegistrySignature(
        signed(expired.sign, "SHA256:old"),
        keyListOf(expired.entry),
        NOW,
      ),
    ).toBe(false);
    expect(
      hasValidRegistrySignature(
        signed(key.sign, "SHA256:known"),
        keyListOf(
          `{"expires":null,"key":"AAAA","keyid":"SHA256:known","keytype":"${NPM_SCHEME}","scheme":"${NPM_SCHEME}"}`,
        ),
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses an RSA key and a P-384 key even with a valid signature", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    expect(
      hasValidRegistrySignature(
        signedBy(rsa.privateKey, "SHA256:rsa"),
        keyListOf(entryOf({ key: rsa.publicKey, keyid: "SHA256:rsa" })),
        NOW,
      ),
    ).toBe(false);
    expect(
      hasValidRegistrySignature(
        signedBy(p384.privateKey, "SHA256:p384"),
        keyListOf(entryOf({ key: p384.publicKey, keyid: "SHA256:p384" })),
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses a key whose declared scheme is not npm's ECDSA scheme", () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    expect(
      hasValidRegistrySignature(
        signed(
          (message) =>
            createSign("SHA256")
              .update(message)
              .sign(pair.privateKey, "base64"),
          "SHA256:other",
        ),
        keyListOf(
          entryOf({
            key: pair.publicKey,
            keyid: "SHA256:other",
            scheme: "rsa-sha256",
          }),
        ),
        NOW,
      ),
    ).toBe(false);
  });

  it("treats the expiry instant as expired and refuses a time that is not a number", () => {
    const expires = "2026-11-03T00:00:00Z";
    const timed = makeKey("SHA256:timed", expires);
    const at = Date.parse(expires);
    const check = (now: number) =>
      hasValidRegistrySignature(
        signed(timed.sign, "SHA256:timed"),
        keyListOf(timed.entry),
        now,
      );
    expect(check(at - 1)).toBe(true);
    expect(check(at)).toBe(false);
    expect(check(Number.NaN)).toBe(false);
    expect(check(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("accepts when any one signature verifies", () => {
    const published = signed(key.sign, "SHA256:known");
    expect(
      hasValidRegistrySignature(
        {
          ...published,
          signatures: [
            { keyid: "SHA256:unknown", sig: "AAAA" },
            ...published.signatures,
          ],
        },
        keys,
        NOW,
      ),
    ).toBe(true);
  });
});

describe("tarball integrity", () => {
  it("matches only the sha512 of the same bytes", () => {
    const bytes = Buffer.from("tarball");
    expect(matchesIntegrity(bytes, integrityOf("tarball"))).toBe(true);
    expect(matchesIntegrity(bytes, integrityOf("tampered"))).toBe(false);
    expect(
      matchesIntegrity(
        bytes,
        `sha1-${createHash("sha1").update(bytes).digest("base64")}`,
      ),
    ).toBe(false);
  });
});
