import type { BigIntStats } from "node:fs";
import { lstat, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { Context, Effect, Layer, Option, Ref, Semaphore, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcess,
  ProcessResourceManagerService,
  ProcessResourceOwner,
} from "../../runtime/process/resource/contract/index.js";
import { ProcessResourceManager } from "../../runtime/process/resource/index.js";

const GIT_DEADLINE_MS = 5000;
const MAX_GIT_OUTPUT_BYTES = 64 * 1024;
const MAX_REPOSITORY_PATH_BYTES = 4096;

const gitResourceLimits = {
  maximumCpuTimeMilliseconds: GIT_DEADLINE_MS,
  maximumMemoryBytes: 512 * 1024 * 1024,
  maximumProcessCount: 32,
  maximumWallTimeMilliseconds: GIT_DEADLINE_MS,
} as const;

const gitStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: MAX_GIT_OUTPUT_BYTES,
} as const;

export type RepositoryInspectionOwner = ProcessResourceOwner & {
  readonly kind: "git-inspection";
};

export type RepositoryInspectionRequest = {
  /**
   * A known worktree's stored Git directory: Git then never rereads the
   * worktree's own `.git` file, which its worker could rewrite.
   */
  readonly gitDirectory?: string;
  readonly owner: RepositoryInspectionOwner;
  readonly rootPath: string;
};

export type InspectedRepository = {
  readonly branch: string;
  readonly dirty: boolean;
  readonly gitCommonDirectory: string;
  readonly gitCommonDirectoryIdentity: RepositoryDirectoryIdentity;
  readonly gitDirectory?: string;
  readonly gitDirectoryIdentity?: RepositoryDirectoryIdentity;
  readonly headRevision: string;
  readonly rootIdentity: RepositoryDirectoryIdentity;
  readonly rootPath: string;
};

export type RepositoryDirectoryIdentity = {
  readonly device: bigint;
  readonly inode: bigint;
};

export type RevalidatableRepositoryIdentity = Pick<
  InspectedRepository,
  | "gitCommonDirectory"
  | "gitCommonDirectoryIdentity"
  | "gitDirectory"
  | "gitDirectoryIdentity"
  | "rootIdentity"
  | "rootPath"
>;

export const repositoryPathKey = (path: string): string =>
  process.platform === "win32" ? path.toLocaleLowerCase("en-US") : path;

const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const validateDirectory = (
  metadata: BigIntStats,
  message: string,
): Effect.Effect<void, NodeRuntimeError> =>
  metadata.isDirectory() &&
  !metadata.isSymbolicLink() &&
  ownedByCurrentUser(metadata)
    ? Effect.void
    : Effect.fail(makeNodeRuntimeError("repository_invalid", message));

const isMissing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, "code") === "ENOENT";

/** A folder that is no longer there: `missing` says so, `message` covers every other failure. */
const statDirectory = Effect.fn("RepositoryInspector.statDirectory")(function* (
  path: string,
  message: string,
  missing: string = message,
) {
  const metadata = yield* Effect.tryPromise({
    catch: (error) =>
      makeNodeRuntimeError(
        "repository_invalid",
        isMissing(error) ? missing : message,
      ),
    try: () => lstat(path, { bigint: true }),
  });
  yield* validateDirectory(metadata, message);
  return metadata;
});

const sameDirectory = (before: BigIntStats, after: BigIntStats): boolean =>
  before.dev === after.dev && before.ino === after.ino;

const directoryIdentity = (
  metadata: BigIntStats,
): RepositoryDirectoryIdentity => ({
  device: metadata.dev,
  inode: metadata.ino,
});

const matchesIdentity = (
  metadata: BigIntStats,
  identity: RepositoryDirectoryIdentity,
): boolean =>
  metadata.dev === identity.device && metadata.ino === identity.inode;

const gitEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  const windows = process.platform === "win32";
  environment.GIT_ASKPASS = windows ? "NUL" : "/usr/bin/false";
  environment.GIT_CONFIG_GLOBAL = windows ? "NUL" : "/dev/null";
  environment.GIT_CONFIG_NOSYSTEM = "1";
  environment.GIT_OPTIONAL_LOCKS = "0";
  environment.GIT_PAGER = "cat";
  environment.GIT_SSH_COMMAND = windows ? "exit 1" : "/usr/bin/false";
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.HOME = windows ? "C:\\Windows\\Temp" : "/var/empty";
  environment.LANG = "C";
  environment.LC_ALL = "C";
  environment.NO_COLOR = "1";
  environment.PATH = windows
    ? "C:\\Windows\\System32"
    : "/usr/bin:/bin:/usr/sbin:/sbin";
  if (windows) {
    environment.SystemRoot = "C:\\Windows";
    environment.TEMP = "C:\\Windows\\Temp";
  } else {
    environment.TMPDIR = "/tmp";
  }
  return environment;
};

/**
 * What one network command may use: HTTPS to one code host, with the one
 * credential helper the Node names for it, and the variables that helper
 * finds its sign-in with. Every other protocol and helper stays off.
 */
export type GitNetworkAccess = {
  readonly credentialHelper: string;
  readonly deadlineMilliseconds: number;
  readonly environment: Readonly<Record<string, string>>;
  /** `https://<host>`, the one origin the helper answers for; its scheme is the one protocol allowed. */
  readonly origin: string;
};

/** The scheme the origin names (`https` on a code host), the one protocol a network command may use. */
const schemeOf = (origin: string): string => origin.split(":", 1)[0] ?? "";

const networkArguments = (network: GitNetworkAccess | undefined) =>
  network === undefined
    ? []
    : [
        "-c",
        `credential.${network.origin}.helper=${network.credentialHelper}`,
        "-c",
        `protocol.${schemeOf(network.origin)}.allow=always`,
      ];

const makeGitArguments = (
  rootPath: string,
  arguments_: readonly string[],
  network?: GitNetworkAccess,
): readonly string[] => [
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
  "-c",
  "core.untrackedCache=false",
  "-c",
  "credential.helper=",
  "-c",
  "fetch.recurseSubmodules=false",
  "-c",
  "protocol.allow=never",
  ...networkArguments(network),
  "-c",
  "submodule.recurse=false",
  "-C",
  rootPath,
  ...arguments_,
];

const gitTestDriver = (): string | undefined =>
  process.env.MAIA_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_GIT_DRIVER
    : undefined;

type ManagedGitCommand = {
  readonly args: readonly string[];
  readonly executable: string;
  /**
   * The exact Git directory of a worktree, so Git never follows the
   * worktree's own `.git` file, which its worker could rewrite.
   */
  readonly gitDirectory?: string;
  /** A Node-private index file, for reads that must not touch the real index. */
  readonly indexFile?: string;
  /** A larger output bound for one bounded read, such as a patch. */
  readonly maximumOutputBytes?: number;
  /** A push: HTTPS to one code host through its credential helper, within its own deadline. */
  readonly network?: GitNetworkAccess;
  readonly owner: RepositoryInspectionOwner;
  readonly prefixArguments: readonly string[];
  readonly rootPath: string;
};

type GitOutputAccumulator = {
  readonly stdout: Buffer[];
  totalBytes: number;
};

type GitOutputChunk = {
  readonly bytes: Uint8Array;
  readonly retain: boolean;
};

const repositoryOutputLimit = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "repository_invalid",
    "The Git repository response exceeds its resource limit.",
  );

const collectGitOutput = Effect.fn("RepositoryInspector.collectGitOutput")(
  function* (process_: ManagedProcess, maximumOutputBytes: number) {
    const output = process_.standardOutput.pipe(
      Stream.map((bytes): GitOutputChunk => ({ bytes, retain: true })),
      Stream.merge(
        process_.standardError.pipe(
          Stream.map((bytes): GitOutputChunk => ({ bytes, retain: false })),
        ),
      ),
    );
    return yield* Stream.runFoldEffect(
      output,
      (): GitOutputAccumulator => ({ stdout: [], totalBytes: 0 }),
      (accumulator, chunk) => {
        const totalBytes = accumulator.totalBytes + chunk.bytes.byteLength;
        if (totalBytes > maximumOutputBytes) {
          return Effect.fail(repositoryOutputLimit());
        }
        accumulator.totalBytes = totalBytes;
        if (chunk.retain) accumulator.stdout.push(Buffer.from(chunk.bytes));
        return Effect.succeed(accumulator);
      },
    );
  },
);

const requireCleanManagedGit = Effect.fn(
  "RepositoryInspector.requireCleanManagedGit",
)(function* (process_: ManagedProcess) {
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Git process received an invalid Terminal control authority.",
      ),
    );
  }
  const cleanup = yield* process_.terminate;
  if (cleanup.state !== "clean") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_cleanup_failed",
        "The Git process tree cleanup outcome is unknown.",
      ),
    );
  }
});

const writeRepositoryCleanupTestBarrier = (
  process_: Pick<ManagedProcess, "treeId">,
): Effect.Effect<void, NodeRuntimeError> => {
  const barrierDirectory =
    process.env.MAIA_TEST_MODE === "1"
      ? process.env.MAIA_NODE_TEST_REPOSITORY_CLEANUP_BARRIER
      : undefined;
  if (barrierDirectory === undefined) return Effect.void;
  return Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "resource_cleanup_failed",
        "The Git cleanup test barrier could not be written.",
      ),
    try: () =>
      writeFile(
        join(barrierDirectory, `repository-cleanup-${process_.treeId}.barrier`),
        "reaped\n",
        { encoding: "utf8", flag: "wx", mode: 0o600 },
      ),
  });
};

const releaseManagedGit = (
  process_: ManagedOrdinaryProcess,
): Effect.Effect<void> =>
  requireCleanManagedGit(process_).pipe(
    Effect.andThen(writeRepositoryCleanupTestBarrier(process_)),
    // The manager owns durable cleanup fencing and telemetry. A scoped
    // finalizer must not replace the operation's typed failure with a defect;
    // the ordinary observation path reports cleanup_unknown explicitly.
    Effect.ignore,
  );

const observeManagedGitProcess = Effect.fn(
  "RepositoryInspector.observeManagedGitProcess",
)(function* (process_: ManagedProcess, maximumOutputBytes: number) {
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Git process received an invalid Terminal control authority.",
      ),
    );
  }
  const output = yield* collectGitOutput(process_, maximumOutputBytes);
  const exit = yield* process_.exit;
  yield* requireCleanManagedGit(process_);
  return {
    exit,
    stdout: Buffer.concat(output.stdout).toString("utf8"),
  } as const;
});

const requireSuccessfulGit = (
  result: Effect.Success<ReturnType<typeof observeManagedGitProcess>>,
): Effect.Effect<string, NodeRuntimeError> =>
  result.exit.state === "exited" &&
  result.exit.code === 0 &&
  result.exit.signal === null
    ? Effect.succeed(result.stdout)
    : Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "The selected directory is not an inspectable Git repository.",
        ),
      );

/**
 * A network command keeps every hardened Git variable and adds what its
 * credential helper reads its sign-in with, and nothing else: never a token.
 */
const commandEnvironment = (command: ManagedGitCommand): NodeJS.ProcessEnv => {
  const hardened = gitEnvironment();
  const helper = command.network?.environment;
  const environment: NodeJS.ProcessEnv = {
    ...helper,
    ...hardened,
    ...(helper === undefined
      ? {}
      : {
          ["HOME"]: helper.HOME ?? hardened.HOME,
          ["PATH"]: helper.PATH ?? hardened.PATH,
        }),
  };
  if (command.indexFile !== undefined)
    environment.GIT_INDEX_FILE = command.indexFile;
  if (command.gitDirectory !== undefined) {
    environment.GIT_DIR = command.gitDirectory;
    environment.GIT_WORK_TREE = command.rootPath;
  }
  return environment;
};

const deadlineOf = (command: ManagedGitCommand): number =>
  command.network?.deadlineMilliseconds ?? GIT_DEADLINE_MS;

const managedGitSpawnRequest = (
  command: ManagedGitCommand,
  gitArguments: readonly string[],
) => ({
  arguments_: [...command.prefixArguments, ...gitArguments],
  environment: commandEnvironment(command),
  executable: command.executable,
  limits: {
    ...gitResourceLimits,
    maximumCpuTimeMilliseconds: deadlineOf(command),
    maximumWallTimeMilliseconds: deadlineOf(command),
  },
  owner: command.owner,
  standardInput: "ignore" as const,
  streamLimits: gitStreamLimits,
  workingDirectory: command.rootPath,
});

const runManagedGitScoped = Effect.fn("RepositoryInspector.runGitScoped")(
  function* (
    manager: ProcessResourceManagerService,
    command: ManagedGitCommand,
  ) {
    const gitArguments = makeGitArguments(
      command.rootPath,
      command.args,
      command.network,
    );
    const process_ = yield* manager.spawn(
      managedGitSpawnRequest(command, gitArguments),
    );
    if (process_.control !== "process") {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Git process received an invalid Terminal control authority.",
        ),
      );
    }
    yield* Effect.addFinalizer(() => releaseManagedGit(process_));
    return yield* observeManagedGitProcess(
      process_,
      command.maximumOutputBytes ?? MAX_GIT_OUTPUT_BYTES,
    );
  },
);

const runManagedGitProcessResult = Effect.fn(
  "RepositoryInspector.runManagedGitProcessResult",
)(function (
  manager: ProcessResourceManagerService,
  command: ManagedGitCommand,
) {
  return Effect.scoped(runManagedGitScoped(manager, command)).pipe(
    Effect.timeoutOrElse({
      duration: deadlineOf(command),
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "repository_unavailable",
            "Git repository inspection exceeded its deadline.",
            true,
          ),
        ),
    }),
  );
});

const runManagedGitProcess = Effect.fn(
  "RepositoryInspector.runManagedGitProcess",
)(function (
  manager: ProcessResourceManagerService,
  command: ManagedGitCommand,
) {
  return runManagedGitProcessResult(manager, command).pipe(
    Effect.flatMap(requireSuccessfulGit),
  );
});

type RepositoryPaths = {
  readonly commonDirectory: string;
  readonly gitDirectory: string;
  readonly topLevel: string;
};

type RepositorySnapshot = {
  readonly branch: string;
  /** The entries Git lists as changed, staged or untracked; `dirty` when any. */
  readonly changedFiles: number;
  readonly dirty: boolean;
  readonly headRevision: string;
  /** The branch's upstream; its counts are absent once the upstream ref no longer exists. */
  readonly upstream?: {
    readonly ahead?: number;
    readonly behind?: number;
    readonly name: string;
  };
};

const pathGitArguments = [
  "rev-parse",
  "--path-format=absolute",
  "--show-toplevel",
  "--git-common-dir",
  "--absolute-git-dir",
] as const;
const statusGitArguments = [
  "status",
  "--porcelain=v2",
  "--branch",
  "--untracked-files=normal",
] as const;

const parseRepositoryPaths = (output: string): RepositoryPaths => {
  const lines = output.trimEnd().split("\n");
  const [topLevel, commonDirectory, gitDirectory] = lines;
  if (
    lines.length !== 3 ||
    topLevel === undefined ||
    commonDirectory === undefined ||
    gitDirectory === undefined
  ) {
    throw makeNodeRuntimeError(
      "repository_invalid",
      "Git returned invalid repository paths.",
    );
  }
  return { commonDirectory, gitDirectory, topLevel };
};

const headerValue = (
  lines: readonly string[],
  name: string,
): string | undefined =>
  lines
    .find((line) => line.startsWith(`# branch.${name} `))
    ?.slice(`# branch.${name} `.length);

/** `# branch.upstream <name>`, then `# branch.ab +<ahead> -<behind>` while the upstream ref exists. */
const parseUpstream = (
  lines: readonly string[],
): RepositorySnapshot["upstream"] => {
  const name = headerValue(lines, "upstream");
  if (name === undefined) return undefined;
  const counts = /^\+(\d+) -(\d+)$/u.exec(headerValue(lines, "ab") ?? "");
  return counts === null
    ? { name }
    : { ahead: Number(counts[1]), behind: Number(counts[2]), name };
};

const parseRepositorySnapshot = (output: string): RepositorySnapshot => {
  const lines = output.trimEnd().split("\n");
  const oid = headerValue(lines, "oid");
  const head = headerValue(lines, "head");
  if (
    oid === undefined ||
    head === undefined ||
    !/^[a-f0-9]{40,64}$/u.test(oid)
  ) {
    throw makeNodeRuntimeError(
      "repository_invalid",
      "Git returned an invalid repository snapshot.",
    );
  }
  const changedFiles = lines.filter(
    (line) => !line.startsWith("# ") && line.length > 0,
  ).length;
  const upstream = parseUpstream(lines);
  return {
    branch: head === "(detached)" ? "" : head,
    changedFiles,
    dirty: changedFiles > 0,
    headRevision: oid,
    ...(upstream === undefined ? {} : { upstream }),
  };
};

const requireRequestedPath = (
  requestedPath: string,
): Effect.Effect<void, NodeRuntimeError> =>
  isAbsolute(requestedPath) &&
  Buffer.byteLength(requestedPath, "utf8") <= MAX_REPOSITORY_PATH_BYTES
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "The repository path must be a bounded absolute path.",
        ),
      );

const resolveDirectory = (path: string, message: string) =>
  Effect.tryPromise({
    catch: () => makeNodeRuntimeError("repository_invalid", message),
    try: () => realpath(path),
  });

const managedGitTarget = (): {
  readonly executable: string;
  readonly prefixArguments: readonly string[];
} => {
  const driver = gitTestDriver();
  if (driver !== undefined) {
    return { executable: process.execPath, prefixArguments: [driver] };
  }
  return { executable: "/usr/bin/git", prefixArguments: [] };
};

const decodeRepositoryPaths = (output: string) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "repository_invalid",
        "Git returned invalid repository paths.",
      ),
    try: () => parseRepositoryPaths(output),
  });

const decodeRepositorySnapshot = (output: string) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "repository_invalid",
        "Git returned an invalid repository snapshot.",
      ),
    try: () => parseRepositorySnapshot(output),
  });

const readGitSnapshot = Effect.fn("RepositoryInspector.readGitSnapshot")(
  function* (
    manager: ProcessResourceManagerService,
    rootPath: string,
    request: RepositoryInspectionRequest,
  ) {
    const command = {
      ...managedGitTarget(),
      ...(request.gitDirectory === undefined
        ? {}
        : { gitDirectory: request.gitDirectory }),
      owner: request.owner,
      rootPath,
    };
    const [pathsOutput, statusOutput] = yield* Effect.all(
      [
        runManagedGitProcess(manager, { ...command, args: pathGitArguments }),
        runManagedGitProcess(manager, { ...command, args: statusGitArguments }),
      ],
      { concurrency: 2 },
    );
    const [paths, snapshot] = yield* Effect.all([
      decodeRepositoryPaths(pathsOutput),
      decodeRepositorySnapshot(statusOutput),
    ]);
    return { paths, snapshot } as const;
  },
);

const resolveRepositoryPaths = (paths: RepositoryPaths) =>
  Effect.all(
    {
      commonDirectory: resolveDirectory(
        paths.commonDirectory,
        "The Git common directory could not be resolved.",
      ),
      gitDirectory: resolveDirectory(
        paths.gitDirectory,
        "The Git directory could not be resolved.",
      ),
      topLevel: resolveDirectory(
        paths.topLevel,
        "The Git repository root could not be resolved.",
      ),
    },
    { concurrency: 3 },
  );

const statGitDirectories = (paths: {
  readonly commonDirectory: string;
  readonly gitDirectory: string;
}) =>
  Effect.all(
    {
      commonDirectoryMetadata: statDirectory(
        paths.commonDirectory,
        "The Git common directory is unavailable or unsafe.",
      ),
      gitDirectoryMetadata: statDirectory(
        paths.gitDirectory,
        "The Git directory is unavailable or unsafe.",
      ),
    },
    { concurrency: 2 },
  );

const resolveGitPaths = Effect.fn("RepositoryInspector.resolveGitPaths")(
  function* (repositoryPaths: RepositoryPaths, requestedRoot: string) {
    const paths = yield* resolveRepositoryPaths(repositoryPaths);
    if (
      repositoryPathKey(paths.topLevel) !== repositoryPathKey(requestedRoot)
    ) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "The selected path must be the exact Git repository root.",
        ),
      );
    }
    const metadata = yield* statGitDirectories(paths);
    return { ...metadata, ...paths } as const;
  },
);

const requireUnchangedRoot = Effect.fn("RepositoryInspector.requireUnchanged")(
  function* (before: BigIntStats, path: string) {
    const after = yield* statDirectory(
      path,
      "The repository root changed during inspection.",
    );
    if (!sameDirectory(before, after)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "The repository root changed during inspection.",
        ),
      );
    }
    return after;
  },
);

const requireRepositoryIdentity = Effect.fn(
  "RepositoryInspector.requireIdentity",
)(function* (
  path: string,
  identity: RepositoryDirectoryIdentity,
  messages: { readonly changed: string; readonly missing?: string },
) {
  const metadata = yield* statDirectory(
    path,
    messages.changed,
    messages.missing,
  );
  if (!matchesIdentity(metadata, identity)) {
    return yield* Effect.fail(
      makeNodeRuntimeError("repository_invalid", messages.changed),
    );
  }
});

const revalidateRepository = Effect.fn("RepositoryInspector.revalidate")(
  function* ({
    gitCommonDirectory,
    gitCommonDirectoryIdentity,
    gitDirectory,
    gitDirectoryIdentity,
    rootIdentity,
    rootPath,
  }: RevalidatableRepositoryIdentity) {
    yield* requireRepositoryIdentity(rootPath, rootIdentity, {
      changed: "The repository root changed before use.",
      missing: "The Project's folder is missing: it was moved or deleted.",
    });
    yield* requireRepositoryIdentity(
      gitCommonDirectory,
      gitCommonDirectoryIdentity,
      { changed: "The Git common directory changed before use." },
    );
    if (
      gitDirectory !== undefined &&
      gitDirectoryIdentity !== undefined &&
      gitDirectory !== gitCommonDirectory
    )
      yield* requireRepositoryIdentity(gitDirectory, gitDirectoryIdentity, {
        changed: "The worktree's Git directory changed before use.",
      });
  },
);

/** A volume's device number when the Node recorded it and now: a reboot can renumber a volume (macOS does), and its inodes stay. */
export type VolumeRenumbering = { readonly from: bigint; readonly to: bigint };

const VOLUME_UNPROVEN =
  "The recorded directory does not prove a renumbered volume.";

/** Every directory a record names: the root, the Git common directory and a worktree's own Git directory. */
const recordedDirectories = (recorded: RevalidatableRepositoryIdentity) => [
  { identity: recorded.rootIdentity, path: recorded.rootPath },
  {
    identity: recorded.gitCommonDirectoryIdentity,
    path: recorded.gitCommonDirectory,
  },
  ...(recorded.gitDirectory === undefined ||
  recorded.gitDirectoryIdentity === undefined ||
  recorded.gitDirectory === recorded.gitCommonDirectory
    ? []
    : [
        {
          identity: recorded.gitDirectoryIdentity,
          path: recorded.gitDirectory,
        },
      ]),
];

/** A recorded directory today: an owned directory, no link, whose path still resolves to itself. */
const resolvedDirectory = Effect.fn("RepositoryInspector.resolvedDirectory")(
  function* (path: string) {
    const metadata = yield* statDirectory(path, VOLUME_UNPROVEN);
    const resolved = yield* Effect.tryPromise({
      catch: () => makeNodeRuntimeError("repository_invalid", VOLUME_UNPROVEN),
      try: () => realpath(path),
    });
    if (resolved !== path)
      return yield* Effect.fail(
        makeNodeRuntimeError("repository_invalid", VOLUME_UNPROVEN),
      );
    return metadata;
  },
);

/**
 * How a reboot renumbered the volume under a recorded repository or
 * worktree, when one did: every directory the record names still resolves
 * to its path and keeps its inode, and all moved together from the one
 * recorded device to one new device. None for anything else, so
 * revalidation refuses it as before: a folder swapped in (another inode), a
 * link, a missing path, or a Git directory on another volume.
 */
export const volumeRenumbering = Effect.fn(
  "RepositoryInspector.volumeRenumbering",
)(
  function* (recorded: RevalidatableRepositoryIdentity) {
    const directories = recordedDirectories(recorded);
    const current = yield* Effect.forEach(directories, ({ path }) =>
      resolvedDirectory(path),
    );
    const from = recorded.rootIdentity.device;
    const to = current[0]?.dev;
    const renumbered =
      to !== undefined &&
      to !== from &&
      directories.every(
        ({ identity }, index) =>
          identity.device === from &&
          current[index]?.dev === to &&
          current[index].ino === identity.inode,
      );
    return renumbered
      ? Option.some<VolumeRenumbering>({ from, to })
      : Option.none<VolumeRenumbering>();
  },
  Effect.orElseSucceed(() => Option.none<VolumeRenumbering>()),
);

const inspectedRepository = (input: {
  readonly paths: Effect.Success<ReturnType<typeof resolveGitPaths>>;
  readonly snapshot: RepositorySnapshot;
  readonly stableRoot: BigIntStats;
}): InspectedRepository => ({
  branch: input.snapshot.branch,
  dirty: input.snapshot.dirty,
  gitCommonDirectory: input.paths.commonDirectory,
  gitCommonDirectoryIdentity: directoryIdentity(
    input.paths.commonDirectoryMetadata,
  ),
  gitDirectory: input.paths.gitDirectory,
  gitDirectoryIdentity: directoryIdentity(input.paths.gitDirectoryMetadata),
  headRevision: input.snapshot.headRevision,
  rootIdentity: directoryIdentity(input.stableRoot),
  rootPath: input.paths.topLevel,
});

const inspectRepository = Effect.fn("RepositoryInspector.inspectUnadmitted")(
  function* (
    manager: ProcessResourceManagerService,
    request: RepositoryInspectionRequest,
  ): Effect.fn.Return<InspectedRepository, NodeRuntimeError> {
    yield* requireRequestedPath(request.rootPath);
    const before = yield* statDirectory(
      request.rootPath,
      "The repository root is unavailable or unsafe.",
    );
    const rootPath = yield* resolveDirectory(
      request.rootPath,
      "The repository root could not be resolved.",
    );
    const snapshot = yield* readGitSnapshot(manager, rootPath, request);
    return inspectedRepository({
      paths: yield* resolveGitPaths(snapshot.paths, rootPath),
      snapshot: snapshot.snapshot,
      stableRoot: yield* requireUnchangedRoot(before, rootPath),
    });
  },
);

/**
 * Two inspections run at once. A burst (parallel coding Session creates)
 * waits in a bounded line instead of failing: up to 62 more wait, each at
 * most 30 seconds.
 */
const inspectionAdmission = {
  running: 2,
  waiting: 62,
  waitMilliseconds: 30_000,
} as const;

const inspectionAtCapacity = (reason: "queue_full" | "wait_expired") =>
  Effect.logWarning(
    "maia.node.repository_inspection_saturated",
    new Map<string, unknown>([["reason", reason]]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        makeNodeRuntimeError(
          "repository_unavailable",
          "Repository inspection is at capacity.",
          true,
        ),
      ),
    ),
  );

/**
 * Runs the inspection once a slot frees. The deadline bounds the wait, not
 * the inspection: one that started is never cut short by it.
 */
const runWhenFree = <TValue>(
  running: Semaphore.Semaphore,
  inspection: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.flatMap(Ref.make(false), (started) =>
    Effect.raceFirst(
      running.withPermits(1)(
        Ref.set(started, true).pipe(Effect.andThen(inspection)),
      ),
      Effect.sleep(inspectionAdmission.waitMilliseconds).pipe(
        Effect.andThen(Ref.get(started)),
        Effect.flatMap((begun) =>
          begun ? Effect.never : inspectionAtCapacity("wait_expired"),
        ),
      ),
    ),
  );

const makeRepositoryInspector = Effect.gen(function* () {
  const manager = yield* ProcessResourceManager;
  const running = yield* Semaphore.make(inspectionAdmission.running);
  const admitted = yield* Semaphore.make(
    inspectionAdmission.running + inspectionAdmission.waiting,
  );
  const inspect = Effect.fn("RepositoryInspector.inspect")(
    (request: RepositoryInspectionRequest) =>
      admitted
        .withPermitsIfAvailable(1)(
          runWhenFree(running, inspectRepository(manager, request)),
        )
        .pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => inspectionAtCapacity("queue_full"),
              onSome: Effect.succeed,
            }),
          ),
        ),
  );
  return { inspect, revalidate: revalidateRepository } as const;
});

export class RepositoryInspector extends Context.Service<
  RepositoryInspector,
  {
    readonly inspect: (
      request: RepositoryInspectionRequest,
    ) => ReturnType<typeof inspectRepository>;
    readonly revalidate: (
      repository: RevalidatableRepositoryIdentity,
    ) => ReturnType<typeof revalidateRepository>;
  }
>()("@maiaos/node/project-workspace/RepositoryInspector") {
  static readonly layer = Layer.effect(
    RepositoryInspector,
    makeRepositoryInspector.pipe(Effect.map(RepositoryInspector.of)),
  );
}

export const repositoryInspectorInternals = {
  commandEnvironment,
  decodeRepositorySnapshot,
  makeGitArguments,
  managedGitTarget,
  runManagedGitProcess,
  runManagedGitProcessResult,
  statusGitArguments,
} as const;
