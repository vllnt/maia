import { isAbsolute, join } from "node:path";

import { Effect, FileSystem } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  channelOfVersion,
  CHECKSUMS_ASSET,
  installableVersion,
  layoutOf,
  PROJECT_ASSET,
  refuse,
  type ReleaseLayout,
} from "../base/index.js";
import { ReleaseSource } from "../base/index.js";
import { prunedAfter, type PruneReport } from "../store/index.js";
import {
  decodeJournal,
  decodeProject,
  type InstallRecord,
  parseChecksums,
  sha256Hex,
} from "../store/index.js";
import {
  ensureHome,
  failedTo,
  homeFacts,
  isSymlink,
  isTemporaryOf,
  JOURNAL_FILE,
  readInstalled,
  STAGING_PREFIX,
  type UpdateLister,
  withInstallLock,
} from "../store/index.js";

import { requireNoLivePnpm } from "./pnpm.js";
import {
  type Download,
  populate,
  populateFromArchive,
  stageAndPublish,
} from "./staging.js";

const SUPPORTED_PLATFORMS = ["darwin-arm64", "linux-x64"];

export type InstallResult = {
  readonly alreadyInstalled: boolean;
  /** The installs the command removed afterwards and why each other one stays. */
  readonly pruned?: PruneReport;
  readonly record: InstallRecord;
};

/**
 * Under the install lock, after an install whatever its outcome: the
 * clean-up, which keeps the version the command installed. It needs the
 * update records, which the caller lists (`list`); without them the install
 * removes nothing.
 */
const thenPrune =
  (layout: ReleaseLayout, list: undefined | UpdateLister) =>
  <TError, TServices>(
    install: Effect.Effect<InstallResult, TError, TServices>,
  ) =>
    list === undefined
      ? install
      : install.pipe(
          prunedAfter(layout, {
            command: (result: InstallResult) => [result.record.version],
            facts: homeFacts(layout, list),
          }),
        );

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

/** The record of an installed `version`, else what `install` installs. */
const unlessInstalled = <TServices>(
  layout: ReleaseLayout,
  version: string,
  install: Effect.Effect<InstallRecord, NodeRuntimeError, TServices>,
) =>
  Effect.gen(function* () {
    const existing = yield* readInstalled(layout, version);
    if (existing !== undefined) {
      return {
        alreadyInstalled: true,
        record: existing,
      } satisfies InstallResult;
    }
    const record = yield* install;
    return { alreadyInstalled: false, record } satisfies InstallResult;
  });

/** Installs under the install lock, after the caller reclaimed leftover staging with `recoverStaging`. */
export const installLocked = (layout: ReleaseLayout, version: string) =>
  unlessInstalled(
    layout,
    version,
    Effect.flatMap(download(version), (release) =>
      stageAndPublish(layout, version, (staging) =>
        populate(staging, version, release),
      ),
    ),
  );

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
 * refused (D-202). An installed version is never changed again. The home is
 * resolved to its real path once, before the lock.
 */
export const installRelease = (input: {
  readonly layout: ReleaseLayout;
  /** Lists the update records, so the clean-up after the install keeps their targets; without it the install removes nothing. */
  readonly listUpdates?: UpdateLister;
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
        thenPrune(layout, input.listUpdates),
      ),
    );
  });

/**
 * Installs one exact version from an archive of its installed tree, such as
 * the one the Desktop app carries, with no download and no pnpm. It takes
 * the install lock, reclaims leftover staging, stages, verifies and renames
 * into place as `installRelease` does; an installed version is never
 * changed again.
 */
export const installReleaseFromArchive = (input: {
  readonly archive: string;
  readonly layout: ReleaseLayout;
  /** As for `installRelease`. */
  readonly listUpdates?: UpdateLister;
  readonly platform: string;
  readonly version: string;
}) =>
  Effect.gen(function* () {
    yield* requireSupportedPlatform(input.platform);
    const version = yield* installableVersion(input.version);
    if (!isAbsolute(input.archive)) {
      return yield* Effect.fail(
        refuse("The archive must be named by an absolute path."),
      );
    }
    const layout = yield* resolveHome(input.layout);
    const install = stageAndPublish(layout, version, (staging) =>
      populateFromArchive(staging, version, input.archive),
    );
    return yield* withInstallLock(
      layout,
      recoverStaging(layout).pipe(
        Effect.andThen(unlessInstalled(layout, version, install)),
        thenPrune(layout, input.listUpdates),
      ),
    );
  });
