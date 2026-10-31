import { dirname, join } from "node:path";

import { Effect, FileSystem, Option, Schema } from "effect";

import { NODE_BUNDLE_FILES } from "../bundle/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";

import {
  bundleIn,
  channelOfVersion,
  CHECKSUMS_ASSET,
  HELPER_PREFIX,
  installableVersion,
  layoutOf,
  PROJECT_ASSET,
  refuse,
  type ReleaseLayout,
  versionDirectory,
} from "./layout.js";
import { requireNoLivePnpm, runPnpmInstall } from "./pnpm.js";
import {
  decodeJournal,
  decodeProject,
  encodeInstallRecord,
  encodeJournal,
  type InstallRecord,
  makeInstallRecord,
  parseChecksums,
  type ReleaseProject,
  type ReleaseTarball,
  sha256Hex,
} from "./records.js";
import { ReleaseSource } from "./source.js";
import {
  ensureHome,
  failedTo,
  INSTALL_RECORD_FILE,
  isSymlink,
  isTemporaryOf,
  JOURNAL_FILE,
  nonce,
  readInstalled,
  replaceAtomically,
  STAGING_PREFIX,
  syncDirectory,
  syncTree,
  withInstallLock,
} from "./store.js";

const SUPPORTED_PLATFORMS = ["darwin-arm64", "linux-x64"];

export type InstallResult = {
  readonly alreadyInstalled: boolean;
  readonly record: InstallRecord;
};

export const resolveRequest = (request: string) =>
  request === "nightly" || request === "canary"
    ? ReleaseSource.use((source) => source.resolveChannel(request)).pipe(
        Effect.flatMap(installableVersion),
        Effect.filterOrFail(
          (version) => channelOfVersion(version) === request,
          (version) =>
            refuse(
              `The ${request} tag names ${version}, which is not a ${request} build.`,
            ),
        ),
      )
    : installableVersion(request);

type Download = {
  readonly project: ReleaseProject;
  readonly projectSha256: string;
  readonly tarballs: readonly (ReleaseTarball & {
    readonly bytes: Uint8Array;
  })[];
};

const fetchVerified = (version: string, name: string, expected: string) =>
  ReleaseSource.use((source) => source.fetchAsset(version, name)).pipe(
    Effect.filterOrFail(
      (bytes) => sha256Hex(bytes) === expected,
      () =>
        refuse(
          `${name} does not match its digest in ${CHECKSUMS_ASSET}; nothing was installed.`,
        ),
    ),
  );

/** Everything the install needs, fetched and checked before the install writes a file. */
const download = (
  version: string,
): Effect.Effect<Download, NodeRuntimeError, ReleaseSource> =>
  Effect.gen(function* () {
    const sums = yield* ReleaseSource.use((source) =>
      source.fetchAsset(version, CHECKSUMS_ASSET),
    );
    const checksums = yield* parseChecksums(
      Buffer.from(sums).toString("utf8"),
      version,
    );
    const project = yield* fetchVerified(
      version,
      PROJECT_ASSET,
      checksums.projectSha256,
    ).pipe(
      Effect.flatMap((bytes) =>
        decodeProject(Buffer.from(bytes).toString("utf8")),
      ),
    );
    const tarballs = yield* Effect.forEach(checksums.tarballs, (tarball) =>
      fetchVerified(version, tarball.name, tarball.sha256).pipe(
        Effect.map((bytes) => ({ ...tarball, bytes })),
      ),
    );
    return { project, projectSha256: checksums.projectSha256, tarballs };
  });

const requireOwnJournal = (path: string, entries: readonly string[]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!entries.includes(JOURNAL_FILE)) {
      return yield* Effect.fail(
        refuse(
          `${path} is not a staging directory maia-node created; move it away.`,
        ),
      );
    }
    yield* fileSystem
      .readFileString(join(path, JOURNAL_FILE))
      .pipe(
        Effect.mapError(failedTo("read an install journal")),
        Effect.flatMap(decodeJournal),
      );
  });

const removeStagingDirectory = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (yield* isSymlink(path)) {
      return yield* Effect.fail(
        refuse(`${path} is a symbolic link; Maia will not remove it.`),
      );
    }
    const entries = yield* fileSystem
      .readDirectory(path)
      .pipe(Effect.mapError(failedTo("read a staging directory")));
    if (!entries.every((name) => isTemporaryOf(JOURNAL_FILE, name))) {
      yield* requireOwnJournal(path, entries);
    }
    yield* requireNoLivePnpm(path);
    yield* fileSystem
      .remove(path, { recursive: true })
      .pipe(Effect.mapError(failedTo("remove an abandoned staging directory")));
  });

/**
 * Under the install lock no installer runs, so every staging directory is a
 * leftover, but a pnpm the dead installer started can still run in one. The
 * command removes a directory that has no files, holds nothing but the
 * temporary of a journal write that never finished, or holds this build's
 * journal, once the process list shows no pnpm in it, and stops at anything
 * else.
 */
export const recoverStaging = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem
      .readDirectory(layout.versionsDirectory)
      .pipe(Effect.mapError(failedTo("list installed versions")));
    yield* Effect.forEach(
      names.filter((name) => name.startsWith(STAGING_PREFIX)),
      (name) => removeStagingDirectory(join(layout.versionsDirectory, name)),
      { discard: true },
    );
  });

const writeNew = (path: string, content: string | Uint8Array) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.writeFile(
      path,
      typeof content === "string" ? Buffer.from(content, "utf8") : content,
      { flag: "wx", mode: 0o600 },
    ),
  ).pipe(Effect.mapError(failedTo(`write ${path}`)));

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

const packageAtVersion = (
  staging: string,
  packageId: string,
  version: string,
) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(
      join(staging, "node_modules", packageId, "package.json"),
    ),
  ).pipe(
    Effect.flatMap(decodeManifest),
    Effect.map((manifest) => manifest.version === version),
    Effect.orElseSucceed(() => false),
  );

const present = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(path)).pipe(
    Effect.orElseSucceed(() => false),
  );

/** The files that start the Node: the launcher program and the bundle beside it. */
const nodeFilesIn = (staging: string) => [
  bundleIn(staging, "maia-node"),
  join(dirname(bundleIn(staging, "maia-node")), NODE_BUNDLE_FILES.main),
];

const requireComplete = (
  staging: string,
  version: string,
  tarballs: readonly ReleaseTarball[],
) =>
  Effect.gen(function* () {
    const packages = yield* Effect.forEach(tarballs, ({ packageId }) =>
      packageAtVersion(staging, packageId, version),
    );
    const programs = yield* Effect.forEach(
      [bundleIn(staging, "maia"), ...nodeFilesIn(staging)],
      present,
    );
    if (packages.includes(false) || programs.includes(false)) {
      return yield* Effect.fail(
        refuse(
          `The installed tree is not release ${version}: a package or program is missing or at another version.`,
        ),
      );
    }
  });

const requireUnlinkedHelper = (staging: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = dirname(bundleIn(staging, "maia-node"));
    const helpers = (yield* fileSystem
      .readDirectory(directory)
      .pipe(Effect.mapError(failedTo("list the process hosts")))).filter(
      (name) => name.startsWith(HELPER_PREFIX),
    );
    yield* Effect.forEach(
      helpers,
      (name) =>
        fileSystem.stat(join(directory, name)).pipe(
          Effect.mapError(failedTo("inspect the process host")),
          Effect.filterOrFail(
            (info) => Option.getOrUndefined(info.nlink) === 1,
            () =>
              refuse(
                "The installed process host is hard-linked, which the Node refuses at start; the install was discarded.",
              ),
          ),
        ),
      { discard: true },
    );
  });

/**
 * The Node finds its home from the path of its own bundle (`guardManagedStart`),
 * so a launcher or bundle that resolves outside the tree would start with no guard.
 */
const requireSelfContained = (staging: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tree = yield* fileSystem
      .realPath(staging)
      .pipe(Effect.mapError(failedTo("resolve the installed Node")));
    const files = yield* Effect.forEach(nodeFilesIn(staging), (file) =>
      fileSystem
        .realPath(file)
        .pipe(Effect.mapError(failedTo("resolve the installed Node"))),
    );
    if (files.some((file) => !file.startsWith(`${tree}/`))) {
      return yield* Effect.fail(
        refuse(
          "The installed Node resolves outside its version directory, where its start guard cannot find the home; the install was discarded.",
        ),
      );
    }
  });

/**
 * Checks the installed tree is the release: every package at this version,
 * both programs present, a Node that resolves inside the tree, and a
 * process-host helper without a hard link (the Node refuses a linked one at
 * start, so the install refuses it first).
 */
const verifyTree = (
  staging: string,
  version: string,
  tarballs: readonly ReleaseTarball[],
) =>
  requireComplete(staging, version, tarballs).pipe(
    Effect.andThen(requireSelfContained(staging)),
    Effect.andThen(requireUnlinkedHelper(staging)),
  );

/** Writes the journal first, then the tarballs and the project files pnpm needs. */
const writeInputs = (staging: string, version: string, release: Download) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { files } = release.project;
    yield* replaceAtomically(
      join(staging, JOURNAL_FILE),
      encodeJournal(version),
      0o600,
    );
    yield* fileSystem
      .makeDirectory(join(staging, "tarballs"), { mode: 0o700 })
      .pipe(Effect.mapError(failedTo("create the tarballs directory")));
    yield* Effect.forEach(
      release.tarballs,
      ({ bytes, name }) => writeNew(join(staging, "tarballs", name), bytes),
      { discard: true },
    );
    yield* writeNew(join(staging, "package.json"), files.packageJson);
    yield* writeNew(join(staging, "pnpm-workspace.yaml"), files.workspace);
    yield* writeNew(join(staging, "pnpm-lock.yaml"), files.lockfile);
  });

const populate = (staging: string, version: string, release: Download) =>
  Effect.gen(function* () {
    yield* writeInputs(staging, version, release);
    yield* runPnpmInstall(staging, release.project.pnpm);
    yield* verifyTree(staging, version, release.tarballs);
    const record = makeInstallRecord({
      projectSha256: release.projectSha256,
      tarballs: release.tarballs.map(({ name, sha256 }) => ({ name, sha256 })),
      version,
    });
    yield* writeNew(
      join(staging, INSTALL_RECORD_FILE),
      encodeInstallRecord(record),
    );
    yield* syncTree(staging);
    return record;
  });

/**
 * Builds the version in a staging directory beside its final place, then
 * renames it into `versions/<version>/`. The rename is what makes the
 * version exist; a failure first removes the staging directory.
 */
const stageAndPublish = (
  layout: ReleaseLayout,
  version: string,
  release: Download,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staging = join(
      layout.versionsDirectory,
      `${STAGING_PREFIX}${yield* nonce}`,
    );
    yield* fileSystem
      .makeDirectory(staging, { mode: 0o700 })
      .pipe(Effect.mapError(failedTo("create a staging directory")));
    const record = yield* populate(staging, version, release).pipe(
      Effect.tapError(() =>
        fileSystem
          .remove(staging, { force: true, recursive: true })
          .pipe(Effect.ignore),
      ),
    );
    yield* fileSystem
      .rename(staging, versionDirectory(layout, version))
      .pipe(Effect.mapError(failedTo("move the install into place")));
    yield* syncDirectory(layout.versionsDirectory).pipe(
      Effect.mapError(failedTo("flush versions/")),
    );
    return record;
  });

/** Installs under the install lock, after the caller reclaimed leftover staging with `recoverStaging`. */
export const installLocked = (layout: ReleaseLayout, version: string) =>
  Effect.gen(function* () {
    const existing = yield* readInstalled(layout, version);
    if (existing !== undefined) {
      return {
        alreadyInstalled: true,
        record: existing,
      } satisfies InstallResult;
    }
    const release = yield* download(version);
    const record = yield* stageAndPublish(layout, version, release);
    return { alreadyInstalled: false, record } satisfies InstallResult;
  });

export const requireSupportedPlatform = (platform: string) =>
  SUPPORTED_PLATFORMS.includes(platform)
    ? Effect.void
    : Effect.fail(
        refuse(
          `Release install supports ${SUPPORTED_PLATFORMS.join(" and ")} only; this machine is ${platform}.`,
        ),
      );

/**
 * Makes the home usable and names it by its real path, so the checks of
 * recovery and what it removes name the same directory.
 */
export const resolveHome = (layout: ReleaseLayout) =>
  ensureHome(layout).pipe(
    Effect.andThen(
      FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.realPath(layout.root),
      ).pipe(Effect.mapError(failedTo("resolve the Maia home"))),
    ),
    Effect.map(layoutOf),
  );

/**
 * Installs one exact nightly or canary beside the others. A channel name
 * resolves to the exact version its dist-tag names now. Stable and next are
 * refused (D-132). An installed version is never changed again. The home is
 * resolved to its real path once, before the lock.
 */
export const installRelease = (input: {
  readonly layout: ReleaseLayout;
  readonly platform: string;
  readonly request: string;
}) =>
  Effect.gen(function* () {
    yield* requireSupportedPlatform(input.platform);
    const version = yield* resolveRequest(input.request);
    const layout = yield* resolveHome(input.layout);
    return yield* withInstallLock(
      layout,
      recoverStaging(layout).pipe(
        Effect.andThen(installLocked(layout, version)),
      ),
    );
  });
