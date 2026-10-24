import { createHash, timingSafeEqual } from "node:crypto";

import type { SecretRef } from "./service.js";

/** The service name every managed backend binds into the payload of its secrets. */
export const SECRET_SERVICE = "maia.node.secret.v1";
const ENCODING_VERSION = 1;
const DIGEST_BYTES = 32;
export const MAXIMUM_VALUE_BYTES = 2048;
const MAXIMUM_NAME_BYTES = 128;
const MAXIMUM_STORE_ID_BYTES = 64;

/**
 * The storage name of a secret, one name for the tuple (encoding version,
 * store, scope, id, name). JSON keeps the parts apart and base64url keeps the
 * name safe to send on a command line.
 */
export const secretAccount = (storeId: string, ref: SecretRef): string =>
  Buffer.from(
    JSON.stringify([ENCODING_VERSION, storeId, ref.scope, ref.id, ref.name]),
    "utf8",
  ).toString("base64url");

const accountDigest = (account: string): Buffer =>
  createHash("sha256").update(`${SECRET_SERVICE}\0${account}`).digest();

/** The stored bytes: version, a digest of the item's own name, then the value. */
export const sealPayload = (account: string, value: Buffer): Buffer =>
  Buffer.concat([
    Buffer.from([ENCODING_VERSION]),
    accountDigest(account),
    value,
  ]);

export const sameBytes = (left: Buffer, right: Buffer): boolean =>
  left.byteLength === right.byteLength && timingSafeEqual(left, right);

/** The value in a payload, or nothing when the bytes are not this item's payload. */
export const openPayload = (
  account: string,
  bytes: Buffer,
): Buffer | undefined => {
  const header = bytes.subarray(1, 1 + DIGEST_BYTES);
  return bytes[0] === ENCODING_VERSION &&
    header.byteLength === DIGEST_BYTES &&
    sameBytes(header, accountDigest(account))
    ? bytes.subarray(1 + DIGEST_BYTES)
    : undefined;
};

export const validStoreId = (storeId: string): boolean =>
  Buffer.byteLength(storeId) <= MAXIMUM_STORE_ID_BYTES &&
  /^[\w.-]+$/u.test(storeId);

export const namesFit = (ref: SecretRef): boolean =>
  [ref.id, ref.name].every((part) => {
    const bytes = Buffer.byteLength(part);
    return bytes >= 1 && bytes <= MAXIMUM_NAME_BYTES;
  });
