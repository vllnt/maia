import { dirname, join } from "node:path";

import { Effect, FileSystem, Schema } from "effect";

import { ReleaseSource, sha256Hex } from "../../../release/index.js";

import { DIGEST_FILE, failure, MAX_DIGEST_BYTES } from "./limits.js";

const assetOf = (version: string): string => `maia-web-${version}.tgz`;

const digestSchema = Schema.Struct({
  asset: Schema.String,
  bytes: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 1 }),
  ),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  version: Schema.String,
});

const decodeDigest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(digestSchema),
  { onExcessProperty: "error" },
);

export type Digest = typeof digestSchema.Type;

/**
 * The digest of the web archive of `version`, or nothing when the release
 * ships none. A file with more or fewer than the four keys, or one that names
 * another version or asset, fails.
 */
export const readDigest = (manifest: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = join(dirname(manifest), DIGEST_FILE);
    if (!(yield* fileSystem.exists(file))) return;
    const info = yield* fileSystem.stat(file);
    if (info.type !== "File" || Number(info.size) > MAX_DIGEST_BYTES) {
      return yield* Effect.fail(
        failure("The web digest file of the release is not a small file."),
      );
    }
    const digest: Digest = yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeDigest),
      Effect.mapError(() =>
        failure("The web digest file of the release is not valid."),
      ),
    );
    if (digest.version !== version || digest.asset !== assetOf(version)) {
      return yield* Effect.fail(
        failure("The web digest file of the release names another release."),
      );
    }
    return digest;
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        failure("The web digest file of the release cannot be read."),
      ),
    ),
  );

/** The archive, checked against the digest before the step writes anything. */
export const fetchArchive = (digest: Digest, version: string) =>
  ReleaseSource.use((source) => source.fetchAsset(version, digest.asset)).pipe(
    Effect.mapError((error) => failure(error.message)),
    Effect.filterOrFail(
      (bytes) =>
        bytes.byteLength === digest.bytes && sha256Hex(bytes) === digest.sha256,
      () =>
        failure(
          `${digest.asset} does not match the digest in the Node package; nothing was written.`,
        ),
    ),
  );
