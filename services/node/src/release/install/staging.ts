import { dirname, join } from "node:path";

import { Effect, FileSystem, Option, Schema } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

import { NODE_BUNDLE_FILES } from "../../bundle/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  bundleIn,
  HELPER_PREFIX,
  refuse,
  type ReleaseLayout,
  runProcess,
  versionDirectory,
} from "../base/index.js";
import {
  decodeInstallRecord,
  encodeInstallRecord,
  encodeJournal,
  failedTo,
  INSTALL_RECORD_FILE,
  type InstallRecord,
  JOURNAL_FILE,
  makeInstallRecord,
  nonce,
  type ReleaseProject,
  type ReleaseTarball,
  replaceAtomically,
  sha256Hex,
  STAGING_PREFIX,
  syncDirectory,
  syncTree,
  tarballsOfRecord,
} from "../store/index.js";

import { runPnpmInstall } from "./pnpm.js";

/** The system's own tar, by absolute path, so no directory on `PATH` stands in for it. */
const TAR = "/usr/bin/tar";

const UNPACK_DEADLINE = "5 minutes";

export type Download = {
  readonly project: ReleaseProject;
  readonly projectSha256: string;
  readonly tarballs: readonly (ReleaseTarball & {
    readonly bytes: Uint8Array;
  })[];
};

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
            (info) => Option.getOrUndefined(info.nlink) === 1n,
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

export const populate = (staging: string, version: string, release: Download) =>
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
export const stageAndPublish = <TServices>(
  layout: ReleaseLayout,
  version: string,
  populateIn: (
    staging: string,
  ) => Effect.Effect<InstallRecord, NodeRuntimeError, TServices>,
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
    const removeStaging = fileSystem
      .remove(staging, { force: true, recursive: true })
      .pipe(Effect.ignore);
    const record = yield* populateIn(staging).pipe(
      Effect.tapError(() => removeStaging),
    );
    yield* fileSystem
      .rename(staging, versionDirectory(layout, version))
      .pipe(Effect.mapError(failedTo("move the install into place")));
    yield* syncDirectory(layout.versionsDirectory).pipe(
      Effect.mapError(failedTo("flush versions/")),
    );
    return record;
  });

/** Every listed tarball in the unpacked tree, at the digest its record names. */
const requireRecordedTarballs = (
  staging: string,
  tarballs: readonly ReleaseTarball[],
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      tarballs,
      ({ name, sha256 }) =>
        fileSystem.readFile(join(staging, "tarballs", name)).pipe(
          Effect.mapError(failedTo(`read tarballs/${name}`)),
          Effect.filterOrFail(
            (bytes) => sha256Hex(bytes) === sha256,
            () =>
              refuse(
                `tarballs/${name} does not match its digest in the install record; nothing was installed.`,
              ),
          ),
        ),
      { discard: true },
    );
  });

/** Unpacks `archive` into `staging` with the system's tar and no environment. */
const unpackArchive = (staging: string, archive: string) =>
  Effect.gen(function* () {
    const unpacked = yield* runProcess(
      "tar",
      ChildProcess.make(TAR, ["-x", "-f", archive, "-C", staging], {
        env: {},
        extendEnv: false,
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      }),
      UNPACK_DEADLINE,
    );
    if (unpacked.exitCode !== 0) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "release_failed",
          `Could not unpack the release archive (tar exit ${String(unpacked.exitCode)}): ${unpacked.stderr.trim().slice(0, 512)}`,
        ),
      );
    }
  });

/** The install record the archive holds, when it names `version`. */
const archivedRecord = (staging: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const record = yield* fileSystem
      .readFileString(join(staging, INSTALL_RECORD_FILE))
      .pipe(
        Effect.mapError(failedTo("read the archive's install record")),
        Effect.flatMap(decodeInstallRecord),
      );
    if (record.version !== version) {
      return yield* Effect.fail(
        refuse(
          `The archive holds release ${record.version}, not ${version}; nothing was installed.`,
        ),
      );
    }
    return record;
  });

/**
 * Fills a staging directory from an archive of a tree `release install`
 * built on another machine: the journal first, then the archive's files,
 * then the same checks a download gets. The archive's own install record
 * names the version and the tarballs that built it; each tarball must still
 * match its digest, and the tree must pass `verifyTree`.
 */
export const populateFromArchive = (
  staging: string,
  version: string,
  archive: string,
) =>
  Effect.gen(function* () {
    yield* replaceAtomically(
      join(staging, JOURNAL_FILE),
      encodeJournal(version),
      0o600,
    );
    yield* unpackArchive(staging, archive);
    const record = yield* archivedRecord(staging, version);
    const tarballs = yield* tarballsOfRecord(record);
    yield* requireRecordedTarballs(staging, tarballs);
    yield* verifyTree(staging, version, tarballs);
    yield* syncTree(staging);
    return record;
  });
