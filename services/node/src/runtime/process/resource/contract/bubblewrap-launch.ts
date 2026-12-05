import { isAbsolute, posix } from "node:path";

/**
 * The one bubblewrap a Node runs a Project's setup script or a routine's
 * precheck in. The Node never looks it up on PATH, so no folder there can
 * stand in for it.
 */
export const BUBBLEWRAP_PATH = "/usr/bin/bwrap";

/**
 * Namespaces and lifetime: the command ends with the Node and shares no user,
 * process, IPC, host name or cgroup view. The network stays shared; the
 * vendor sandbox work (S47b) owns its isolation.
 */
const ISOLATION_FLAGS = [
  "--die-with-parent",
  "--new-session",
  "--unshare-user",
  "--unshare-pid",
  "--unshare-ipc",
  "--unshare-uts",
  "--unshare-cgroup",
] as const;

/**
 * What the command sees of the system: the whole file system, write-protected,
 * and over it `/run`, which is empty but for the resolver's folder, and `/tmp`,
 * which is empty. With no user or system bus, daemon socket or runtime folder
 * of the user in `/run`, the command cannot start a process outside the
 * sandbox through a bus, where that process could write anywhere the user can.
 */
const VIEW_FLAGS = [
  "--ro-bind",
  "/",
  "/",
  "--dev",
  "/dev",
  "--proc",
  "/proc",
  "--tmpfs",
  "/run",
  "--ro-bind-try",
  "/run/systemd/resolve",
  "/run/systemd/resolve",
  "--tmpfs",
  "/tmp",
] as const;

/** The flags every contained script's bubblewrap starts with, in this order. */
export const BUBBLEWRAP_SANDBOX_FLAGS: readonly string[] = [
  ...ISOLATION_FLAGS,
  ...VIEW_FLAGS,
];

/** The folders a contained script may write or read beyond the view: its worktree and the repository's Git directory. */
type ScriptFolders = {
  readonly gitCommonDirectory: string;
  readonly rootPath: string;
};

const cleanPath = (path: string | undefined): path is string =>
  path !== undefined &&
  isAbsolute(path) &&
  path !== "/" &&
  posix.normalize(path) === path;

/** Whether `arguments_` holds `expected` from `index` on. */
const holds = (
  arguments_: readonly string[],
  index: number,
  expected: readonly string[],
): boolean =>
  expected.every((value, offset) => arguments_[index + offset] === value);

/** Reads `--tmpfs <folder>` masks from `index`: the hidden folders and the scratch folder. */
const afterMasks = (arguments_: readonly string[], index: number): number =>
  arguments_[index] === "--tmpfs" && cleanPath(arguments_[index + 1])
    ? afterMasks(arguments_, index + 2)
    : index;

/** The repository's Git directory, write-protected, or an empty write-protected mask over it; answers where the next part starts. */
const afterGitDirectory = (
  arguments_: readonly string[],
  index: number,
  folder: string,
): number | undefined => {
  if (holds(arguments_, index, ["--ro-bind", folder, folder])) return index + 3;
  return holds(arguments_, index, ["--tmpfs", folder, "--remount-ro", folder])
    ? index + 4
    : undefined;
};

/**
 * Whether a bubblewrap argument vector is the one a contained script runs
 * under: the pinned flags, then folder masks, the worktree as the one bind
 * that may be writable, the Git directory write-protected or masked, the
 * worktree as working folder, and after `--` the command. The policy refuses
 * anything else, such as a writable bind of another folder, so the process
 * host never drops Landlock's write rules for a bubblewrap Maia did not
 * configure.
 */
export const validBubblewrapArguments = (
  arguments_: readonly string[],
  folders: ScriptFolders,
): boolean => {
  if (!holds(arguments_, 0, BUBBLEWRAP_SANDBOX_FLAGS)) return false;
  const root = folders.rootPath;
  const worktree = afterMasks(arguments_, BUBBLEWRAP_SANDBOX_FLAGS.length);
  if (
    !holds(arguments_, worktree, ["--bind", root, root]) &&
    !holds(arguments_, worktree, ["--ro-bind", root, root])
  )
    return false;
  const git = afterGitDirectory(
    arguments_,
    worktree + 3,
    folders.gitCommonDirectory,
  );
  return (
    git !== undefined &&
    holds(arguments_, git, ["--chdir", root, "--"]) &&
    arguments_.length > git + 3
  );
};
