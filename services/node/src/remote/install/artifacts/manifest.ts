import { createHash } from "node:crypto";
import { basename } from "node:path";

import { Effect, FileSystem, Schema, Stream } from "effect";

import { NODE_BUNDLE_FILES } from "../../../bundle/index.js";
import { type ArtifactFile, HELPER_FILE } from "../../host/index.js";
import { RemoteInstallError } from "../step/index.js";

export const BUNDLE_BASENAME = NODE_BUNDLE_FILES.launcher;
export const MAIN_BASENAME = NODE_BUNDLE_FILES.main;
const RELEASE_MANIFEST_SCHEMA = "maia.release-manifest/v1";

const MAX_RELEASE_MANIFEST_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;

const sha256Schema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

/** The fields of `maia-node.release.json` the installer relies on. */
const releaseManifestSchema = Schema.Struct({
  application: Schema.Struct({
    name: Schema.Literal("@maiaos/node"),
    path: Schema.String,
    sha256: sha256Schema,
    version: Schema.String.check(Schema.isPattern(/^[0-9A-Za-z.-]{1,64}$/u)),
  }),
  artifacts: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      role: Schema.String,
      sha256: sha256Schema,
    }),
  ),
  schemaVersion: Schema.Literal(RELEASE_MANIFEST_SCHEMA),
});

export type ReleaseManifest = typeof releaseManifestSchema.Type;

const decodeReleaseManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(releaseManifestSchema),
);

export const invalid = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

/** SHA-256 and size of a local file, read as a stream. */
export const hashFile = (
  path: string,
): Effect.Effect<ArtifactFile, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAX_ARTIFACT_BYTES) {
      return yield* Effect.fail(
        invalid(`${path} is not a bounded regular file.`),
      );
    }
    const hash = createHash("sha256");
    yield* Stream.runForEach(fileSystem.stream(path), (chunk) =>
      Effect.sync(() => hash.update(chunk)),
    );
    return { bytes: Number(info.size), path, sha256: hash.digest("hex") };
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(invalid(`Could not read ${path}: ${error.message}`)),
    ),
  );

export const hashExpected = (path: string, expected: string) =>
  hashFile(path).pipe(
    Effect.flatMap((file) =>
      file.sha256 === expected
        ? Effect.succeed(file)
        : Effect.fail(
            invalid(
              `${basename(path)} does not match the SHA-256 in the release manifest.`,
            ),
          ),
    ),
  );

export const readManifest = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(path);
    if (Number(info.size) > MAX_RELEASE_MANIFEST_BYTES) {
      return yield* Effect.fail(invalid("The release manifest is too large."));
    }
    return yield* fileSystem.readFileString(path).pipe(
      Effect.flatMap(decodeReleaseManifest),
      Effect.mapError(() => invalid("The release manifest is invalid.")),
    );
  });

export const releaseDigests = (manifest: ReleaseManifest) =>
  Effect.gen(function* () {
    const helper = manifest.artifacts.find(
      (artifact) =>
        artifact.role === "native-helper" &&
        basename(artifact.path) === HELPER_FILE,
    );
    if (basename(manifest.application.path) !== BUNDLE_BASENAME) {
      return yield* Effect.fail(
        invalid("The release has no maia-node bundle."),
      );
    }
    const main = manifest.artifacts.find(
      (artifact) =>
        artifact.role === "application-main" &&
        basename(artifact.path) === MAIN_BASENAME,
    );
    if (main === undefined) {
      return yield* Effect.fail(
        invalid(`The release has no ${MAIN_BASENAME}; rebuild the Node.`),
      );
    }
    return helper === undefined
      ? yield* Effect.fail(
          invalid(`The release has no ${HELPER_FILE}; build it on linux-x64.`),
        )
      : { helper: helper.sha256, main: main.sha256 };
  });
