import { dirname, join } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  CLI_FILE,
  HELPER_FILE,
  type ReleaseArtifacts,
} from "../../host/index.js";
import type { RemoteInstallError } from "../step/index.js";

import { readAgentPackage } from "./agent-package.js";
import {
  BUNDLE_BASENAME,
  hashExpected,
  hashFile,
  invalid,
  MAIN_BASENAME,
  readManifest,
  releaseDigests,
  type ReleaseManifest,
} from "./manifest.js";
import { readPanel } from "./panel.js";

/**
 * The CLI worker MCP launches on the host: `maia.mjs` beside the bundle,
 * where the Node's build places it and a remote install stages it. The host
 * proves the runtime runs it at the release version before the release goes
 * into place.
 */
const readCli = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staged = join(directory, CLI_FILE);
    if (
      yield* fileSystem.exists(staged).pipe(Effect.orElseSucceed(() => false))
    )
      return yield* hashFile(staged);
    return yield* Effect.fail(
      invalid(
        `The release has no ${CLI_FILE}; stage apps/cli/dist/bin/${CLI_FILE} beside ${BUNDLE_BASENAME}, or rebuild the Node.`,
      ),
    );
  });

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
      readCli(directory),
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
