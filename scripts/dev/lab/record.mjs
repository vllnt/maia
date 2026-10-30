import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import process from "node:process";

import {
  nodeState,
  processIsAlive,
  profileDirectories,
} from "../isolation.mjs";
import { portBlock } from "../ports.mjs";

import { parseJson, pick } from "./json.mjs";

/**
 * The dogfood lab's record (`.cache/dev/lab/lab.json`): the temporary
 * directory the Nodes started under and one profile per Node; homes and port
 * shares derive from it. worktree.mjs and clean.mjs read it to keep a worktree
 * whose lab Node runs. One lock orders the commands that start, stop or remove
 * lab Nodes.
 */

/** @typedef {Readonly<{ home: string; maiaHome: string; name: string; profile: string }>} LabNode */
/** @typedef {Readonly<{ nodes: ReadonlyArray<LabNode>; tmpdir: string }>} Lab */

export const maximumLabNodes = 4;
const maximumSocketPathBytes = 100;
/** Linux's limit, which a coding Claude Code Session's sandbox sockets must meet. */
const unixSocketPathBytes = 107;
const inheritedNames = "LANG LC_ALL LOGNAME PATH TERM TMPDIR USER".split(" ");

/** @param {string} root */
export const labRoot = (root) => join(root, ".cache", "dev", "lab");

/** @param {string} root */
const recordPath = (root) => join(labRoot(root), "lab.json");

/** @param {string} root @param {string} name */
export const labNodePaths = (root, name) => {
  const directory = join(labRoot(root), name);
  return {
    directory,
    fixture: join(directory, "fixture"),
    home: join(directory, "home"),
    log: join(directory, "node.log"),
    maiaHome: join(directory, "maia-home"),
  };
};

/** @param {string} path */
const isSymbolicLink = (path) =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Throws unless every part of a path, from the checkout down, is a real file or folder. @param {string} root @param {string} path */
export const assertNoSymlinks = (root, path) => {
  const parts = relative(root, path).split(sep);
  if (
    parts[0] === ".." ||
    parts.some((_, index) =>
      isSymbolicLink(join(root, ...parts.slice(0, index + 1))),
    )
  ) {
    throw new Error(
      `${path} is outside the checkout or passes through a symbolic link.`,
    );
  }
};

/** @param {string} root @param {string} path */
export const makeDirectory = (root, path) => {
  assertNoSymlinks(root, path);
  mkdirSync(path, { mode: 0o700, recursive: true });
};

/** Splits a port block's Session range into disjoint equal shares. @param {number} slot @param {number} count */
export const portShares = (slot, count) => {
  const [first = 0, last = 0] = portBlock(slot)
    .nodeLeaseRange.split("-")
    .map(Number);
  const size = Math.floor((last - first + 1) / count);
  return Array.from(
    { length: count },
    (_, index) =>
      `${String(first + index * size)}-${String(first + (index + 1) * size - 1)}`,
  );
};

/** @param {string} root @param {string} name @param {string} profile @returns {LabNode} */
const labNode = (root, name, profile) => {
  const { home, maiaHome } = labNodePaths(root, name);
  return { home, maiaHome, name, profile };
};

/**
 * A new lab of `count` Nodes that start under the temporary directory `tmpdir`.
 * @param {Readonly<{ count: number; root: string; suffix?: () => string; tmpdir: string }>} options
 * @returns {Lab}
 */
export const planLab = ({
  count,
  root,
  suffix = () => randomBytes(3).toString("hex"),
  tmpdir,
}) => ({
  nodes: Array.from({ length: count }, (_, index) => {
    const name = String(index + 1);
    return labNode(root, name, `dev-lab-${name}-${suffix()}`);
  }),
  tmpdir,
});

/** What a lab process inherits: a fixed list, never a credential or test-mode switch. @param {Readonly<NodeJS.ProcessEnv>} environment @returns {NodeJS.ProcessEnv} */
export const inheritedEnvironment = (environment) =>
  Object.fromEntries(
    inheritedNames.flatMap((name) => {
      const value = environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );

/**
 * A Node's XDG_STATE_HOME: a short folder under the lab's TMPDIR, because a
 * checkout's path leaves no room for the sandbox sockets a coding Claude Code
 * Session keeps under the Node's state folder on Linux. macOS keeps the state
 * under HOME.
 * @param {LabNode} node @param {Lab} lab
 */
export const labStateHome = (node, lab) =>
  join(
    lab.tmpdir,
    `ml-${createHash("sha256").update(node.profile).digest("hex").slice(0, 6)}`,
  );

/**
 * A Node's environment: the inherited list, its HOME, MAIA_HOME and
 * XDG_STATE_HOME, and the temporary directory recorded at startup.
 * @param {LabNode} node @param {Lab} lab @param {Readonly<NodeJS.ProcessEnv>} [environment]
 * @returns {NodeJS.ProcessEnv}
 */
export const labEnvironment = (node, lab, environment = process.env) => ({
  ...inheritedEnvironment(environment),
  ["HOME"]: node.home,
  ["MAIA_HOME"]: node.maiaHome,
  ["TMPDIR"]: lab.tmpdir,
  ["XDG_STATE_HOME"]: labStateHome(node, lab),
});

/** Where the Node keeps its state and runtime. @param {LabNode} node @param {Lab} lab */
export const labDirectories = (node, lab) =>
  profileDirectories(
    node.profile,
    { ["TMPDIR"]: lab.tmpdir, ["XDG_STATE_HOME"]: labStateHome(node, lab) },
    node.home,
  );

/**
 * The Node's control socket and, on Linux, the longest sandbox socket of a
 * coding Claude Code Session (services/node harness/claude/session-launch.ts),
 * each with its limit.
 * @param {LabNode} node @param {Lab} lab
 * @returns {ReadonlyArray<readonly [string, number]>}
 */
const socketPaths = (node, lab) => {
  const { runtime, state } = labDirectories(node, lab);
  const sandbox = join(
    state,
    "ct",
    "0".repeat(12),
    `claude-socks-${"0".repeat(16)}.sock`,
  );
  return [
    [join(runtime, "control.sock"), maximumSocketPathBytes],
    ...(process.platform === "linux"
      ? [/** @type {const} */ ([sandbox, unixSocketPathBytes])]
      : []),
  ];
};

/** Throws when a socket path would pass the OS limit. @param {Lab} lab */
export const assertSocketPaths = (lab) => {
  lab.nodes.forEach((node) => {
    socketPaths(node, lab).forEach(([path, limit]) => {
      if (Buffer.byteLength(path) > limit) {
        throw new Error(
          `A Node socket path would pass ${String(limit)} bytes; start from a shorter TMPDIR.`,
        );
      }
    });
  });
};

/**
 * Codex's helper links, relative to the Node's state folder: one per Session
 * home, as Codex 0.163.0 makes them on macOS, named after Codex's alias
 * `apply_patch` and its misspelling.
 */
const codexHelperLink =
  /^harness\/codex\/[^/]+\/home\/tmp\/arg0-macos\/codex-arg0[\dA-Za-z]+\/(?:apply_patch|applypatch)$/u;

/** @param {unknown} error */
const isMissingError = (error) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

/** Whether the Node's resolver sees an entry at the path: any failure but a missing entry counts. @param {string} path */
const isPresent = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return !isMissingError(error);
  }
};

/** The real path of an executable regular file, the one the Node's resolver accepts, or undefined. @param {string} path */
const executableFile = (path) => {
  try {
    const file = realpathSync(path);
    accessSync(file, constants.X_OK);
    return statSync(file).isFile() ? file : undefined;
  } catch {
    return;
  }
};

/**
 * The Codex executable a Node resolves from its search path, as the Node
 * resolves it: a path over 16 KiB or 64 folders, or with an empty or relative
 * folder, leads nowhere, and the first entry named `codex` decides, whatever
 * its kind.
 * @param {string} searchPath
 */
const codexExecutable = (searchPath) => {
  const folders = searchPath.split(delimiter);
  if (
    Buffer.byteLength(searchPath, "utf8") > 16 * 1024 ||
    searchPath.includes("\0") ||
    folders.length > 64 ||
    !folders.every((folder) => isAbsolute(folder))
  ) {
    return;
  }
  const first = folders.map((folder) => join(folder, "codex")).find(isPresent);
  return first === undefined ? undefined : executableFile(first);
};

/** Whether a link is one of Codex's helper links in this state folder, pointing at the Codex executable. @param {string} path @param {string} state @param {string | undefined} codex */
const isCodexHelperLink = (path, state, codex) => {
  const target = executableFile(path);
  return (
    target !== undefined &&
    target === codex &&
    codexHelperLink.test(relative(state, path))
  );
};

/**
 * Throws when a link sits anywhere under HOME, MAIA_HOME or XDG_STATE_HOME,
 * which hold the Node's state and the vendor tools' configuration. The walk
 * does not follow links. The one link allowed is a Codex helper link in the
 * Node's own state folder to the Codex executable that the Node's PATH leads
 * to. The caller has created the folders and checked the way to them.
 * @param {LabNode} node @param {Lab} lab
 */
export const assertNodeDirectories = (node, lab) => {
  const { state } = labDirectories(node, lab);
  const codex = codexExecutable(labEnvironment(node, lab).PATH ?? "");
  [node.home, node.maiaHome, labStateHome(node, lab)].forEach((directory) => {
    const link = readdirSync(directory, {
      recursive: true,
      withFileTypes: true,
    }).find(
      (entry) =>
        entry.isSymbolicLink() &&
        !isCodexHelperLink(join(entry.parentPath, entry.name), state, codex),
    );
    if (link !== undefined) {
      throw new Error(
        `A symbolic link sits under ${directory}: ${join(link.parentPath, link.name)}.`,
      );
    }
  });
};

/** Open flags for a file the lab writes; opening fails on a link at the file itself. @param {boolean} append */
export const leafFlags = (append) =>
  constants.O_CREAT |
  constants.O_NOFOLLOW |
  constants.O_WRONLY |
  (append ? constants.O_APPEND : constants.O_TRUNC);

/** Replaces or extends a file the lab owns; a link at the file itself stops the write. @param {string} path @param {string} text @param {boolean} append */
export const writeLeaf = (path, text, append) => {
  const descriptor = openSync(path, leafFlags(append), 0o600);
  try {
    writeFileSync(descriptor, text);
  } finally {
    closeSync(descriptor);
  }
};

/** @param {string} root */
const invalidRecord = (root) =>
  new Error(
    `The lab record in ${labRoot(root)} is invalid; stop any lab Node by hand, then delete ${labRoot(root)}.`,
  );

/** @param {string} root @param {ReadonlyArray<unknown>} entries */
const recordedNodes = (root, entries) =>
  entries.map((entry, index) => {
    const name = String(index + 1);
    const profile = pick(entry, "profile");
    if (
      typeof profile !== "string" ||
      !new RegExp(`^dev-lab-${name}-[0-9a-f]{6}$`, "u").test(profile)
    ) {
      throw invalidRecord(root);
    }
    return labNode(root, name, profile);
  });

/** @param {string} root @returns {Lab | undefined} */
export const readLab = (root) => {
  const path = recordPath(root);
  assertNoSymlinks(root, path);
  if (!existsSync(path)) return;
  const record = parseJson(readFileSync(path, "utf8"));
  const tmpdir = pick(record, "tmpdir");
  const entries = pick(record, "nodes");
  if (
    typeof tmpdir !== "string" ||
    !isAbsolute(tmpdir) ||
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.length > maximumLabNodes
  ) {
    throw invalidRecord(root);
  }
  return {
    nodes: recordedNodes(root, /** @type {ReadonlyArray<unknown>} */ (entries)),
    tmpdir,
  };
};

/** Publishes the record in one rename, so a reader never sees half of it. @param {string} root @param {Lab} lab */
export const writeLab = (root, lab) => {
  makeDirectory(root, labRoot(root));
  const path = recordPath(root);
  const temporary = `${path}.${String(process.pid)}.tmp`;
  const record = {
    nodes: lab.nodes.map(({ profile }) => ({ profile })),
    schemaVersion: 1,
    tmpdir: lab.tmpdir,
  };
  writeFileSync(temporary, `${JSON.stringify(record, undefined, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(temporary, path);
};

/** @param {unknown} error */
const isExistsError = (error) =>
  error instanceof Error && "code" in error && error.code === "EEXIST";

/** The pid a lock names; NaN when it names none. @param {string} directory */
const lockHolder = (directory) => {
  const pidFile = join(directory, "pid");
  return existsSync(pidFile)
    ? Number(readFileSync(pidFile, "utf8"))
    : Number.NaN;
};

/** @param {string} directory */
const lockRefusal = (directory) => {
  const holder = lockHolder(directory);
  return Number.isSafeInteger(holder) && processIsAlive(holder)
    ? new Error(
        `Another lab command holds ${directory} (pid ${String(holder)}); wait for it.`,
      )
    : new Error(
        `The lab lock ${directory} has no live holder. If no lab command is running, it is stale after a crash; remove it with: rm -r ${directory}`,
      );
};

/**
 * Takes the lock that orders the commands starting, stopping or removing lab
 * Nodes; returns its release. A lock is never taken over: replacing a stale one
 * is not atomic, so a person removes it. The release leaves a lock that names
 * another process.
 * @param {string} root
 */
export const labLock = (root) => {
  const directory = join(root, ".cache", "dev", "lab.lock");
  assertNoSymlinks(root, directory);
  mkdirSync(dirname(directory), { mode: 0o700, recursive: true });
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    throw isExistsError(error) ? lockRefusal(directory) : error;
  }
  writeFileSync(join(directory, "pid"), String(process.pid), { mode: 0o600 });
  return () => {
    if (lockHolder(directory) === process.pid) {
      rmSync(directory, { force: true, recursive: true });
    }
  };
};

/**
 * A lab Node that has not stopped, with its state; a running Node wins over an
 * unknown one. A record that fails to parse counts as unknown, so a removal
 * fails closed.
 * @param {string} root
 * @returns {Readonly<{ name: string; pid?: number; state: "running" | "stopped" | "unknown" }> | undefined}
 */
export const busyLabNode = (root) => {
  try {
    const lab = readLab(root);
    if (lab === undefined) return;
    const busy = lab.nodes
      .map((node) => ({
        name: node.name,
        ...nodeState(labDirectories(node, lab).runtime),
      }))
      .filter(({ state }) => state !== "stopped");
    return busy.find(({ state }) => state === "running") ?? busy[0];
  } catch {
    return { name: "record", state: "unknown" };
  }
};

/**
 * The directories of the lab Nodes, which live outside the worktree; none
 * when the record fails to parse.
 * @param {string} root
 */
export const labRuntimeDirectories = (root) => {
  try {
    const lab = readLab(root);
    return lab === undefined
      ? []
      : lab.nodes.map((node) => labDirectories(node, lab));
  } catch {
    return [];
  }
};
