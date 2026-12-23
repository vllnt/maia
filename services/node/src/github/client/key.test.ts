import { createPublicKey, generateKeyPairSync } from "node:crypto";

import { it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { describe, expect } from "vitest";

import { APP_ID } from "../testing/api-fixtures.js";
import { isValidAppJwt } from "../testing/fake-host.js";
import {
  TEST_APP_KEY_PEM,
  TEST_APP_PUBLIC_KEY,
} from "../testing/store-fixture.js";

import { appJwt, encodeAppKey, loadAppKey } from "./key.js";

// The label joins at runtime, so no private-key header sits in source.
const LABEL = ["PRIVATE", "KEY"].join(" ");
const NOW_SECONDS = Date.parse("2026-11-20T10:00:00.000Z") / 1000;

const decode = (part: string | undefined) =>
  JSON.parse(Buffer.from(part ?? "", "base64url").toString()) as unknown;

const pemOf = (
  type: "ec" | "rsa",
  options: { readonly modulusLength?: number } = {},
): string =>
  type === "rsa"
    ? generateKeyPairSync("rsa", {
        modulusLength: options.modulusLength ?? 2048,
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      }).privateKey
    : generateKeyPairSync("ec", {
        namedCurve: "P-256",
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      }).privateKey;

describe("App key custody", () => {
  it.effect(
    "keeps an RSA key as base64url PKCS#8 that reads back and signs",
    () =>
      Effect.gen(function* () {
        const stored = yield* encodeAppKey(TEST_APP_KEY_PEM);
        expect(String(stored)).not.toContain("PRIVATE KEY");
        expect(Redacted.value(stored)).toMatch(/^[A-Za-z0-9_-]+$/u);
        const key = yield* loadAppKey(stored);
        const jwt = appJwt(key, APP_ID, NOW_SECONDS);
        expect(isValidAppJwt(jwt, TEST_APP_PUBLIC_KEY, NOW_SECONDS)).toBe(true);
      }),
  );

  it.effect(
    "takes the PKCS#1 block GitHub issues and keeps it as PKCS#8 that signs",
    () =>
      Effect.gen(function* () {
        const { privateKey, publicKey } = generateKeyPairSync("rsa", {
          modulusLength: 2048,
          privateKeyEncoding: { format: "pem", type: "pkcs1" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        expect(privateKey).toContain("BEGIN RSA PRIVATE KEY");
        const stored = yield* encodeAppKey(privateKey);
        const jwt = appJwt(yield* loadAppKey(stored), APP_ID, NOW_SECONDS);
        expect(
          isValidAppJwt(jwt, createPublicKey(publicKey), NOW_SECONDS),
        ).toBe(true);
      }),
  );

  it.effect("signs a JWT that names the App and lives nine minutes", () =>
    Effect.gen(function* () {
      const key = yield* loadAppKey(yield* encodeAppKey(TEST_APP_KEY_PEM));
      const [header, payload] = appJwt(key, APP_ID, NOW_SECONDS).split(".");
      expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
      expect(decode(payload)).toEqual({
        exp: NOW_SECONDS + 540,
        iat: NOW_SECONDS - 60,
        iss: APP_ID,
      });
    }),
  );

  it.effect(
    "refuses a key that is not RSA or has fewer than 2048 bits, without echoing it",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.forEach(
          [pemOf("ec"), pemOf("rsa", { modulusLength: 1024 })],
          (pem) => Effect.flip(encodeAppKey(pem)),
        );
        refused.forEach((error) => {
          expect(error).toMatchObject({ code: "configuration_invalid" });
          expect(error.message).not.toContain("BEGIN");
          expect(error.message).toContain("2048");
        });
      }),
  );

  it.effect("refuses a block that does not hold a key", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        encodeAppKey(`-----BEGIN ${LABEL}-----\nAAAA\n-----END ${LABEL}-----`),
      );
      expect(error).toMatchObject({ code: "configuration_invalid" });
    }),
  );

  it.effect("fails closed on custody that holds no key", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(loadAppKey(Redacted.make("AAAA")));
      expect(error).toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("could not be read"),
      });
    }),
  );
});
