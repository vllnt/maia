import { homedir, userInfo } from "node:os";
import { dirname } from "node:path";

import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect, type FileSystem, Option } from "effect";

import {
  readUserNamespaces,
  type UserNamespaceSources,
} from "../../harness/sandbox-host/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  BUBBLEWRAP_PATH,
  BUBBLEWRAP_SANDBOX_FLAGS,
} from "../../runtime/process/resource/contract/index.js";

import { isInside } from "./files/index.js";
import {
  type ContainedScriptRunner,
  type ContainedServer,
  makeContainedScriptRunner,
  makeContainedServer,
  realExecutable,
  type SessionWorktreeSetupRunnerInput,
  type SetupContainment,
  type SetupLaunch,
} from "./setup/index.js";

/**
 * Where the Node keeps its own files: its state, its runtime folder (the
 * credential and the socket) and its observability folder, one per profile.
 * The folders can sit apart, and under any `TMPDIR` or `XDG_*` folder the
 * environment names. Each sits in a root that also holds the other profiles'
 * folders and, for the runtime, the Sessions' temp folders and sockets.
 */
export type NodePrivatePaths = {
  readonly observabilityPath: string;
  readonly runtimeDirectory: string;
  readonly stateDirectory: string;
};

/**
 * The folders a setup command must not see: the OS user's home, where the
 * user's credentials, keys and tool state live, and the Node's own folders
 * with the roots that hold them. A profile folder stays named too, for a root
 * that is the file system root, which a mask cannot cover.
 */
export const setupHiddenFolders = (
  paths: NodePrivatePaths,
): readonly string[] => {
  const homes = [homedir()];
  try {
    homes.push(userInfo().homedir);
  } catch {
    // A user without an account entry has the home the environment names.
  }
  return [
    ...new Set([
      ...homes,
      ...[
        paths.stateDirectory,
        paths.runtimeDirectory,
        dirname(paths.observabilityPath),
      ].flatMap((folder) => [folder, dirname(folder)]),
    ]),
  ];
};

/** The folders that exist and are not the root, without those inside another: a mask over one covers the rest. */
const foldersToHide = (
  fileSystem: FileSystem.FileSystem,
  folders: readonly string[],
): Effect.Effect<readonly string[]> =>
  Effect.forEach(folders, (folder) =>
    fileSystem.realPath(folder).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<string>())),
    ),
  ).pipe(
    Effect.map((real) => {
      const found = [
        ...new Set(real.flatMap(Option.toArray).filter((path) => path !== "/")),
      ];
      return found.filter(
        (path) =>
          !found.some((other) => other !== path && isInside(other, path)),
      );
    }),
  );

/**
 * Bubblewrap flags, in mount order: the isolation and the view, then the
 * `hidden` folders and the scratch folder, empty and in memory, so the command
 * reads nothing of the user's home or the Node's private files and its scratch
 * vanishes with it. The worktree comes back writable, and the repository's Git
 * directory comes back write-protected so the command cannot commit, or empty
 * and write-protected when the command may not read it (the file system is
 * readable, so the directory needs a mask of its own, laid after the worktree
 * so the mask also covers a Git directory inside the worktree, as in a main
 * checkout).
 * The command shares the network and the Node's abstract sockets, such as
 * X11's; the vendor sandbox work (S47b) owns both.
 */
const bubblewrapFlags = (
  launch: {
    readonly gitCommonDirectory: string;
    readonly gitCommonReadable: boolean;
    readonly readOnlyWorktree?: boolean;
    readonly temporaryDirectory: string;
    readonly worktreeRoot: string;
  },
  hidden: readonly string[],
): readonly string[] => [
  ...BUBBLEWRAP_SANDBOX_FLAGS,
  ...hidden.flatMap((folder) => ["--tmpfs", folder]),
  "--tmpfs",
  launch.temporaryDirectory,
  launch.readOnlyWorktree === true ? "--ro-bind" : "--bind",
  launch.worktreeRoot,
  launch.worktreeRoot,
  ...(launch.gitCommonReadable
    ? ["--ro-bind", launch.gitCommonDirectory, launch.gitCommonDirectory]
    : [
        "--tmpfs",
        launch.gitCommonDirectory,
        "--remount-ro",
        launch.gitCommonDirectory,
      ]),
  "--chdir",
  launch.worktreeRoot,
  "--",
];

const bubblewrapMissing = (path: string) =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.bubblewrap,
    `The Project setup command runs in a bubblewrap sandbox, and ${path} is not a regular executable file: install the bubblewrap package, then retry.`,
  );

const bubblewrapUntrusted = (path: string) =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.bubblewrap,
    `The Project setup command runs in a bubblewrap sandbox, and ${path} is not owned by root, or a group or another user can write it: install the bubblewrap package from the system's packages, then retry.`,
  );

const userNamespacesRestricted = () =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.userNamespaces,
    "The Project setup command runs in a bubblewrap sandbox, which needs a user namespace, and kernel.apparmor_restrict_unprivileged_userns is 1 with no AppArmor profile for bwrap loaded: set that sysctl to 0, or load the bwrap-userns-restrict profile, then retry. The owner applies the fix; Maia never changes the host.",
  );

/** What the host must give a contained script; tests point each part at a fixture. */
export type BubblewrapHost = {
  /** The user that must own bubblewrap: root on a Node, the test's own user for a stand-in. */
  readonly bwrapOwner?: number;
  /** Where bubblewrap is; a test names a stand-in, a Node never does. */
  readonly bwrapPath?: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly userNamespaces?: UserNamespaceSources;
};

/**
 * Whether this host can run a contained script, read without running
 * anything: a regular executable file at `/usr/bin/bwrap`, not a link, that
 * root owns and nobody else can write, and user namespaces that kernel and
 * AppArmor leave to bubblewrap. Answers that path, or the refusal that names
 * what is missing; macOS has no bubblewrap, so it always refuses.
 */
export const bubblewrapReady = Effect.fn("SessionWorktree.bubblewrapReady")(
  function* (host: BubblewrapHost) {
    const path = host.bwrapPath ?? BUBBLEWRAP_PATH;
    const real = yield* realExecutable(host.fileSystem, path);
    if (Option.getOrUndefined(real) !== path)
      return yield* Effect.fail(bubblewrapMissing(path));
    const info = yield* host.fileSystem
      .stat(path)
      .pipe(Effect.mapError(() => bubblewrapMissing(path)));
    if (
      Option.getOrUndefined(info.uid) !== (host.bwrapOwner ?? 0) ||
      (info.mode & 0o022) !== 0
    )
      return yield* Effect.fail(bubblewrapUntrusted(path));
    const namespaces = yield* readUserNamespaces(
      host.fileSystem,
      host.userNamespaces,
    );
    if (namespaces === "restricted")
      return yield* Effect.fail(userNamespacesRestricted());
    return path;
  },
);

type BubblewrapInput = BubblewrapHost & {
  readonly hidden: readonly string[];
};

/**
 * The launch that runs the command under the `bwrap` executable. Bubblewrap
 * at its one path asks for its own filesystem sandbox; a stand-in a test
 * names keeps the process host's rules.
 */
const bubblewrapLaunch = (
  executable: string,
  launch: Parameters<SetupContainment>[0],
  hidden: readonly string[],
): SetupLaunch => ({
  arguments_: [
    ...bubblewrapFlags(launch, hidden),
    launch.executable,
    ...launch.arguments_,
  ],
  executable,
  ...(executable === BUBBLEWRAP_PATH
    ? { filesystem: "vendor-sandbox" as const }
    : {}),
});

/**
 * Runs the setup command inside the bubblewrap at `/usr/bin/bwrap` once
 * `bubblewrapReady` admits this host; otherwise the command never starts and
 * the refusal names the cause. `hidden` names the folders the command cannot
 * see.
 */
export const bubblewrapContainment =
  ({ hidden, ...host }: BubblewrapInput): SetupContainment =>
  (launch) =>
    Effect.all([
      bubblewrapReady(host),
      foldersToHide(host.fileSystem, hidden),
    ]).pipe(
      Effect.map(([executable, folders]) =>
        bubblewrapLaunch(executable, launch, folders),
      ),
    );

type BubblewrapRunnerInput = Omit<
  SessionWorktreeSetupRunnerInput,
  "contain"
> & {
  readonly nodePaths: NodePrivatePaths;
};

const inBubblewrap = (
  input: BubblewrapRunnerInput,
): SessionWorktreeSetupRunnerInput => ({
  ...input,
  contain: bubblewrapContainment({
    ...input,
    hidden: setupHiddenFolders(input.nodePaths),
  }),
});

/**
 * The runner a Node composes: every command runs inside bubblewrap, out of
 * sight of the user's home and the Node's own folders.
 */
export const makeBubblewrapScriptRunner = (
  input: BubblewrapRunnerInput,
): ContainedScriptRunner => makeContainedScriptRunner(inBubblewrap(input));

/** The dev server runner a Node composes, inside the same bubblewrap sandbox as setup. */
export const makeBubblewrapServer = (
  input: BubblewrapRunnerInput,
): ContainedServer => makeContainedServer(inBubblewrap(input));
