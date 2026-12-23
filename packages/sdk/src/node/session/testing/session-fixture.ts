import * as SecureRandom from "effect/crypto/SecureRandom";
import * as PlatformError from "effect/PlatformError";

/** A deterministic SecureRandom service: every random byte is 171. */
export const fixedCrypto = SecureRandom.make((size) =>
  new Uint8Array(size).fill(171),
);

export const refused = (tag: "AlreadyExists" | "NotFound", method: string) =>
  PlatformError.systemError({ _tag: tag, method, module: "FileSystem" });
