import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join, posix, resolve, sep } from "node:path";

import { Effect, FileSystem, Schema, Stream } from "effect";

import { NODE_BUNDLE_FILES } from "../../bundle/index.js";
import {
  type AgentPackage,
  type ArtifactFile,
  checksumLines,
  CLI_FILE,
  HELPER_FILE,
  packageDigest,
  PANEL_DIRECTORY,
  type ReleaseArtifacts,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";

const BUNDLE_BASENAME = NODE_BUNDLE_FILES.launcher;
const MAIN_BASENAME = NODE_BUNDLE_FILES.main;
const RELEASE_MANIFEST_SCHEMA = "maia.release-manifest/v1";
/** The role of each file of the local panel's build in the release manifest. */
const PANEL_ROLE = "panel";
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

type ReleaseManifest = typeof releaseManifestSchema.Type;

const decodeReleaseManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(releaseManifestSchema),
);

const invalid = (message: string) =>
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

const hashExpected = (path: string, expected: string) =>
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

const readManifest = (path: string) =>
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

const releaseDigests = (manifest: ReleaseManifest) =>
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

const MANAGED_WORKER_ENTRY = "dist/managed-worker/main.js";
const MAX_PACKAGE_FILES = 4096;
/**
 * The commit and package-upload scripts embed the package's checksum list,
 * and a remote script travels as one argument of at most 120 KiB in base64.
 */
const MAX_PACKAGE_CHECKSUM_BYTES = 48 * 1024;

const packageRootOf = (bundlePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    // The real path: under pnpm the dependency sits beside the real package
    // in .pnpm/, not beside the link that names the release.
    const realBundle = yield* fileSystem.realPath(bundlePath);
    const entry = yield* Effect.try({
      catch: () =>
        invalid(
          "The bundle cannot resolve @maiaos/agent/managed-worker; install or copy the package beside it.",
        ),
      try: () =>
        createRequire(realBundle).resolve("@maiaos/agent/managed-worker"),
    });
    const root = yield* fileSystem.realPath(
      resolve(entry, ...MANAGED_WORKER_ENTRY.split("/").map(() => "..")),
    );
    return root;
  });

/** Every regular file of the package the worker closure covers, refusing links. */
const packageFiles = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const distribution = yield* fileSystem.readDirectory(join(root, "dist"), {
      recursive: true,
    });
    const candidates = [
      "package.json",
      "README.md",
      ...distribution.map((path) => `dist/${path.split(sep).join("/")}`),
    ];
    if (candidates.length > MAX_PACKAGE_FILES) {
      return yield* Effect.fail(
        invalid("The @maiaos/agent package is too large."),
      );
    }
    const files = yield* Effect.forEach(candidates, (path) =>
      packageFile(root, path, "The @maiaos/agent package"),
    );
    const regular = files.filter((file) => file !== undefined);
    return Buffer.byteLength(checksumLines(regular)) >
      MAX_PACKAGE_CHECKSUM_BYTES
      ? yield* Effect.fail(
          invalid(
            "The @maiaos/agent package lists too many files for one remote install script.",
          ),
        )
      : regular;
  });

const packageFile = (root: string, path: string, owner: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const linked = yield* fileSystem.readLink(join(root, path)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (linked) {
      return yield* Effect.fail(
        invalid(`${owner} holds a symbolic link: ${path}.`),
      );
    }
    const info = yield* fileSystem.stat(join(root, path));
    if (info.type === "Directory") return;
    const file = yield* hashFile(join(root, path));
    return { bytes: file.bytes, path, sha256: file.sha256 };
  });

/**
 * The `@maiaos/agent` package the bundle resolves, as the Node will on the
 * host: package.json, README.md and dist, hashed file by file.
 */
export const readAgentPackage = (
  bundlePath: string,
): Effect.Effect<AgentPackage, RemoteInstallError, FileSystem.FileSystem> =>
  packageRootOf(bundlePath).pipe(
    Effect.flatMap((root) =>
      packageFiles(root).pipe(
        Effect.map((files) => ({
          bytes: files.reduce((sum, file) => sum + file.bytes, 0),
          files,
          root,
          sha256: packageDigest(files),
        })),
      ),
    ),
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        invalid(`Could not read the @maiaos/agent package: ${error.message}`),
      ),
    ),
  );

/**
 * One panel file: the manifest lists it in `panel/` beside the launcher's own
 * path. The build holds it in `panel/` beside the manifest, never as a link,
 * and its digest has to match the manifest's.
 */
const panelFile = (
  root: string,
  manifest: ReleaseManifest,
  artifact: ReleaseManifest["artifacts"][number],
) =>
  Effect.gen(function* () {
    const relative = posix.relative(
      posix.dirname(manifest.application.path),
      artifact.path,
    );
    if (!relative.startsWith(`${PANEL_DIRECTORY}/`)) {
      return yield* Effect.fail(
        invalid(
          `${artifact.path} is not in ${PANEL_DIRECTORY}/ beside the launcher.`,
        ),
      );
    }
    const path = relative.slice(PANEL_DIRECTORY.length + 1);
    const file = yield* packageFile(root, path, "The panel build");
    return file?.sha256 === artifact.sha256
      ? file
      : yield* Effect.fail(
          invalid(
            `${relative} does not match the SHA-256 in the release manifest.`,
          ),
        );
  });

/**
 * The local panel's files, as the manifest lists them with the `panel` role.
 * A manifest that lists none ships no panel. One that lists files without the
 * page fails, because the Node would answer 404 on every panel path.
 */
const readPanel = (directory: string, manifest: ReleaseManifest) =>
  Effect.gen(function* () {
    const listed = manifest.artifacts.filter(({ role }) => role === PANEL_ROLE);
    if (listed.length === 0) return;
    const root = join(directory, PANEL_DIRECTORY);
    const files = yield* Effect.forEach(listed, (artifact) =>
      panelFile(root, manifest, artifact),
    );
    if (!files.some(({ path }) => path === "index.html")) {
      return yield* Effect.fail(
        invalid(`The release panel has no ${PANEL_DIRECTORY}/index.html.`),
      );
    }
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    return { bytes, files, root };
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(invalid(`Could not read the panel build: ${error.message}`)),
    ),
  );

/**
 * The CLI worker MCP launches on the host. The host proves the runtime runs
 * it at the release version before the release goes into place.
 */
const readCli = (directory: string, releaseVersion: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const exists = (path: string) =>
      fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
    const staged = join(directory, CLI_FILE);
    if (yield* exists(staged)) return yield* hashFile(staged);
    // The path as given, never its real path: under pnpm the real path of
    // @maiaos/node sits in .pnpm/, and the linked path alone has the sibling.
    const inNpmPackage =
      basename(resolve(directory, "../..")) === "node" &&
      basename(resolve(directory, "../../..")) === "@maiaos";
    const cliPackage = resolve(directory, "../../../cli");
    const sibling = join(cliPackage, "dist", "bin", CLI_FILE);
    if (inNpmPackage && (yield* exists(sibling))) {
      yield* requireCliVersion(cliPackage, releaseVersion);
      return yield* hashFile(sibling);
    }
    return yield* Effect.fail(
      invalid(
        `The release has no ${CLI_FILE}; stage apps/cli/dist/bin/${CLI_FILE} beside ${BUNDLE_BASENAME}, or install @maiaos/cli beside @maiaos/node.`,
      ),
    );
  });

const decodePackageVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

/** A global CLI left at an older version must never ship with a newer Node. */
const requireCliVersion = (cliPackage: string, releaseVersion: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(join(cliPackage, "package.json")),
  ).pipe(
    Effect.flatMap(decodePackageVersion),
    Effect.mapError(() =>
      invalid("Could not read the version of the installed @maiaos/cli."),
    ),
    Effect.filterOrFail(
      ({ version }) => version === releaseVersion,
      ({ version }) =>
        invalid(
          `The installed @maiaos/cli is ${version} but the release is ${releaseVersion}; install both packages at the same version.`,
        ),
    ),
  );

/** The bundle, main, helper, runtime, worker package and CLI, each checked as the release needs. */
const readBuild = (
  directory: string,
  manifest: ReleaseManifest,
  runtimePath: string,
) =>
  Effect.gen(function* () {
    const digests = yield* releaseDigests(manifest);
    const bundlePath = join(directory, BUNDLE_BASENAME);
    const [bundle, main, helper, runtime, agent, cli] = yield* Effect.all([
      hashExpected(bundlePath, manifest.application.sha256),
      hashExpected(join(directory, MAIN_BASENAME), digests.main),
      hashExpected(join(directory, HELPER_FILE), digests.helper),
      hashFile(runtimePath),
      readAgentPackage(bundlePath),
      readCli(directory, manifest.application.version),
    ]);
    const maiaVersion = manifest.application.version;
    return { agent, bundle, cli, helper, maiaVersion, main, runtime };
  });

/**
 * Reads a Linux build's `maia-node.release.json` and the launcher, its
 * bundle and the native helper beside it, and checks their digests against
 * the manifest, then the CLI staged beside them and the local panel's files
 * the manifest lists, when it lists any. The host later checks that the given
 * Node.js runtime runs the bundle and the CLI.
 */
export const readReleaseArtifacts = (input: {
  readonly releaseManifest: string;
  readonly runtime: string;
}): Effect.Effect<
  ReleaseArtifacts,
  RemoteInstallError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const manifest = yield* readManifest(input.releaseManifest);
    const directory = dirname(input.releaseManifest);
    const build = yield* readBuild(directory, manifest, input.runtime);
    const panel = yield* readPanel(directory, manifest);
    return { ...build, ...(panel === undefined ? {} : { panel }) };
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(invalid(`Could not read the release: ${error.message}`)),
    ),
  );
