import {
  createHash,
  createPublicKey,
  createVerify,
  type KeyObject,
} from "node:crypto";

import { Schema } from "effect";

/** One npm registry signing key, as `/-/npm/v1/keys` lists it. */
export const registryKeysSchema = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      expires: Schema.NullOr(Schema.String),
      key: Schema.String,
      keyid: Schema.String,
      keytype: Schema.String,
      scheme: Schema.String,
    }),
  ),
});

export type RegistryKeys = typeof registryKeysSchema.Type;

/** What the registry says about one published version. */
export type SignedVersion = {
  readonly integrity: string;
  readonly name: string;
  readonly signatures: readonly {
    readonly keyid: string;
    readonly sig: string;
  }[];
  readonly version: string;
};

const SHA512_PREFIX = "sha512-";

/**
 * Whether the bytes are the tarball the registry's integrity names. sha512
 * counts as proof; the check refuses any other algorithm.
 */
export const matchesIntegrity = (
  bytes: Uint8Array,
  integrity: string,
): boolean =>
  integrity.startsWith(SHA512_PREFIX) &&
  createHash("sha512").update(bytes).digest("base64") ===
    integrity.slice(SHA512_PREFIX.length);

/** The scheme npm signs with: ECDSA over P-256 and SHA-256. */
const NPM_SCHEME = "ecdsa-sha2-nistp256";
const NPM_CURVE = "prime256v1";

type RegistryKey = RegistryKeys["keys"][number];

/** The EC P-256 key a registry entry names, or undefined for any other type or scheme. */
const ecdsaKeyOf = (entry: RegistryKey): KeyObject | undefined => {
  if (entry.keytype !== NPM_SCHEME || entry.scheme !== NPM_SCHEME) return;
  try {
    const key = createPublicKey({
      format: "der",
      key: Buffer.from(entry.key, "base64"),
      type: "spki",
    });
    return key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === NPM_CURVE
      ? key
      : undefined;
  } catch {
    return;
  }
};

const signsMessage = (
  message: string,
  entry: RegistryKey,
  signature: string,
): boolean => {
  const key = ecdsaKeyOf(entry);
  if (key === undefined) return false;
  try {
    return createVerify("SHA256")
      .update(message)
      .verify(key, signature, "base64");
  } catch {
    return false;
  }
};

/** Whether the key is still valid at `now`; an unreadable expiry counts as expired. */
const unexpired = (entry: RegistryKey, now: number): boolean => {
  if (entry.expires === null) return true;
  const expires = Date.parse(entry.expires);
  return Number.isFinite(expires) && now < expires;
};

/**
 * True when at least one signature on `name@version:integrity` verifies with
 * an ECDSA P-256 key the registry lists and that has not expired at `now`
 * (milliseconds since the epoch). This is the check `npm audit signatures`
 * makes; an unlisted key, an expired key, another key type, a missing
 * signature and a `now` that is not a finite number all fail closed.
 */
export const hasValidRegistrySignature = (
  published: SignedVersion,
  registryKeys: RegistryKeys,
  now: number,
): boolean => {
  if (!Number.isFinite(now)) return false;
  const message = `${published.name}@${published.version}:${published.integrity}`;
  return published.signatures.some((signature) => {
    const entry = registryKeys.keys.find(
      ({ keyid }) => keyid === signature.keyid,
    );
    return (
      entry !== undefined &&
      unexpired(entry, now) &&
      signsMessage(message, entry, signature.sig)
    );
  });
};
