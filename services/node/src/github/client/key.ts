import { createPrivateKey, createSign, type KeyObject } from "node:crypto";

import { Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  githubKeyRef,
  type SecretStoreService,
} from "../../secret-store/index.js";

import { JWT_LIFETIME_SECONDS, MINIMUM_KEY_BITS } from "./policy.js";

/**
 * The App's private key as the Node keeps it in custody: base64url PKCS#8,
 * which a 2048-bit key holds in about 1.6 KB, inside every secret store's
 * limit. A key that is no RSA key of at least 2048 bits fails, and the
 * failure says nothing of the value.
 */
export const encodeAppKey = (
  pem: string,
): Effect.Effect<Redacted.Redacted, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "configuration_invalid",
        `The GitHub App private key must be an RSA key of at least ${String(MINIMUM_KEY_BITS)} bits in PEM form.`,
      ),
    try: () => {
      const key = createPrivateKey(pem);
      if (
        key.asymmetricKeyType !== "rsa" ||
        (key.asymmetricKeyDetails?.modulusLength ?? 0) < MINIMUM_KEY_BITS
      )
        throw new Error("unsupported key");
      return Redacted.make(
        key.export({ format: "der", type: "pkcs8" }).toString("base64url"),
      );
    },
  });

/** The key read back from custody, ready to sign. */
export const loadAppKey = (
  stored: Redacted.Redacted,
): Effect.Effect<KeyObject, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "The GitHub App private key in custody could not be read.",
      ),
    try: () =>
      createPrivateKey({
        format: "der",
        key: Buffer.from(Redacted.value(stored), "base64url"),
        type: "pkcs8",
      }),
  });

/** An App installation a link names, with its key read back from custody. */
export const loadInstallation = <
  TApp extends { readonly connectionId: string },
>(
  secrets: SecretStoreService,
  app: TApp,
): Effect.Effect<TApp & { readonly key: KeyObject }, NodeRuntimeError> =>
  secrets.get(githubKeyRef(app.connectionId)).pipe(
    Effect.flatMap(loadAppKey),
    Effect.map((key) => ({ ...app, key })),
  );

const encodePart = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * The App's RS256 JWT for one token request: dated a minute back for clock
 * skew and valid for nine minutes, GitHub's limit being ten.
 */
export const appJwt = (
  key: KeyObject,
  appId: number,
  nowSeconds: number,
): string => {
  const signingInput = `${encodePart({ alg: "RS256", typ: "JWT" })}.${encodePart(
    {
      exp: nowSeconds + JWT_LIFETIME_SECONDS,
      iat: nowSeconds - 60,
      iss: appId,
    },
  )}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(key)
    .toString("base64url");
  return `${signingInput}.${signature}`;
};
