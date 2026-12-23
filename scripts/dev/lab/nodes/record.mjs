import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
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
import { userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import {
  nodeState,
  processIsAlive,
  profileDirectories,
  profileTemporaryDirectory,
} from "../../isolation.mjs";
import { portBlock } from "../../worktree/ports.mjs";

import { parseJson, pick } from "./json.mjs";

/** Polls until the condition holds or the deadline passes. @param {() => boolean | Promise<boolean>} condition @param {number} timeoutMilliseconds @returns {Promise<boolean>} */
export const until = async (condition, timeoutMilliseconds) => {
  if (await condition()) return true;
  if (timeoutMilliseconds <= 0) return false;
  await delay(200);
  return until(condition, timeoutMilliseconds - 200);
};

/**
 * The dogfood lab's record (`.cache/dev/lab/lab.json`): the temporary
 * directory the Nodes started under and one profile per Node; homes and port
 * shares derive from it. worktree.mjs and clean.mjs read it to keep a worktree
 * whose lab Node runs. One lock orders the commands that start, stop or remove
 * lab Nodes.
 */

/** @typedef {Readonly<{ home: string; maiaHome: string; name: string; profile: string }>} LabNode */
/** @typedef {Readonly<{ bins: ReadonlyArray<string>; nodes: ReadonlyArray<LabNode>; runtimeDirectory?: string; tmpdir: string }>} Lab */

export const maximumLabNodes = 4;
const maximumSocketPathBytes = 100;
/** Linux's limit, which a coding Claude Code Session's sandbox sockets must meet. */
const unixSocketPathBytes = 107;
/** The variables a lab process takes from your environment. */
export const inheritedNames = "LANG LC_ALL LOGNAME PATH TERM TMPDIR USER".split(
  " ",
);

/** @param {string} root */
export const labRoot = (root) => join(root, ".cache", "dev", "lab");

/** The first 12 hex digits of the lab root's SHA-256, which name this checkout's lab Node profiles and sshd unit: each clone counts its own port slots, so two clones can share a port slot, never a lab root. @param {string} root */
export const labDigest = (root) =>
  createHash("sha256").update(labRoot(root)).digest("hex").slice(0, 12);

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

/** Where `up --ssh` keeps its sshd, keys and configuration. @param {string} root */
export const labSshPaths = (root) => {
  const directory = join(labRoot(root), "ssh");
  return {
    authorizedKeys: join(directory, "authorized_keys"),
    bin: join(directory, "bin"),
    clientConfig: join(directory, "ssh_config"),
    clientKey: join(directory, "client_ed25519"),
    directory,
    home: join(directory, "home"),
    hostKey: join(directory, "host_ed25519"),
    knownHosts: join(directory, "known_hosts"),
    log: join(directory, "sshd.log"),
    pid: join(directory, "sshd.pid"),
    serverConfig: join(directory, "sshd_config"),
  };
};

/**
 * The folders first on every lab process's PATH: the lab's own `maia`, this
 * checkout's CLI, then the lab sshd's `ssh` (`up --ssh`), so a Node's worker
 * MCP and its `ssh` never pick up an installed CLI or your ssh configuration.
 * @param {string} root
 */
export const labBins = (root) => [
  join(labRoot(root), "bin"),
  labSshPaths(root).bin,
];

/**
 * The lab sshd's process ID while it runs: a live pid whose command line
 * names this lab's configuration, so a reused pid never counts. Throws when
 * ps cannot list a pid that is still alive, since the lab then cannot tell
 * whether its sshd runs.
 * @param {string} root
 */
export const labSshdPid = (root) => {
  const { pid, serverConfig } = labSshPaths(root);
  assertNoSymlinks(root, pid);
  if (!existsSync(pid)) return;
  const value = Number(readFileSync(pid, "utf8").trim());
  if (!Number.isSafeInteger(value) || value <= 0 || !processIsAlive(value)) {
    return;
  }
  const listing = spawnSync("ps", ["-o", "args=", "-p", String(value)], {
    encoding: "utf8",
  });
  if (listing.status !== 0) {
    if (!processIsAlive(value)) return;
    throw new Error(
      `ps could not list pid ${String(value)} (${listing.error?.message ?? `exit ${String(listing.status ?? listing.signal)}`}), so the lab cannot tell whether it is the lab sshd; nothing was started, stopped or purged. Fix ps, or stop that pid if it is this lab's sshd, then run the command again.`,
    );
  }
  return listing.stdout.includes(` -f ${serverConfig} `) ? value : undefined;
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

/** Whether a folder is the lab root or inside it. @param {string} root @param {string} folder */
const isLabFolder = (root, folder) => {
  const path = relative(labRoot(root), folder);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};

/** @param {string} text */
const accountEntries = (text) =>
  text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split(":"));

/** @param {string | undefined} field @param {number} id */
const hasId = (field, id) =>
  field !== undefined && /^\d+$/u.test(field) && Number(field) === id;

/**
 * The user's private group id, the Node's own rule (`userPrivateGroupId` in
 * services/node/src/runtime/process/resource/launch/private-group.ts, whose
 * cases the lab tests repeat): the group file lists the user's primary group
 * once, under the user's name, with no member but the user, and no other
 * passwd entry names it as primary group. Anything else has none.
 * @param {Readonly<{ gid: number; group: string; passwd: string; user: string }>} input
 * @returns {number | undefined}
 */
export const userPrivateGroupId = ({ gid, group, passwd, user }) => {
  if (user.length === 0) return;
  const groups = accountEntries(group).filter((fields) =>
    hasId(fields[2], gid),
  );
  const [entry] = groups;
  const members = entry?.[3] ?? "";
  if (
    groups.length !== 1 ||
    entry?.[0] !== user ||
    (members !== "" && members !== user)
  ) {
    return;
  }
  const shared = accountEntries(passwd).some(
    (fields) => hasId(fields[3], gid) && fields[0] !== user,
  );
  return shared ? undefined : gid;
};

/** @typedef {Readonly<{ privateGroupId?: number; uid: number }>} LabUser */

/** This process's user and its private group; an unreadable account file means no private group, as for the Node. @returns {LabUser} */
const labUser = () => {
  const uid = process.geteuid?.() ?? -1;
  try {
    const privateGroupId = userPrivateGroupId({
      gid: process.getegid?.() ?? -1,
      group: readFileSync("/etc/group", "utf8"),
      passwd: readFileSync("/etc/passwd", "utf8"),
      user: userInfo().username,
    });
    return privateGroupId === undefined ? { uid } : { privateGroupId, uid };
  } catch {
    return { uid };
  }
};

/**
 * Whether anyone but the user can write a folder, the Node's
 * `ownershipProblem` rule: its owner must be the user or root, and nobody
 * else but the user's private group may write it.
 * @param {Readonly<{ gid: number; mode: number; uid: number }>} folder @param {LabUser} user
 */
export const othersCanWrite = ({ gid, mode, uid }, user) =>
  (uid !== user.uid && uid !== 0) ||
  (mode & 0o002) !== 0 ||
  ((mode & 0o020) !== 0 && gid !== user.privateGroupId);

/**
 * Throws unless no other user can change the way to a lab folder, where the
 * lab keeps the scripts first on its PATH and its keys. Every lab folder must
 * be yours and closed to writes by your group and others. Every folder above
 * it, up to the folder that holds the checkout, must pass the Node's rule:
 * yours or root's, written by nobody else but your private group, so a sticky
 * /tmp or a shared group fails. Folders above the checkout's parent are not
 * checked.
 * @param {string} root @param {string} path @param {LabUser} user
 */
const assertPrivateLabPath = (root, path, user) => {
  const parts = relative(root, path).split(sep);
  const folders = [
    dirname(root),
    root,
    ...parts.map((_, index) => join(root, ...parts.slice(0, index + 1))),
  ];
  folders.forEach((folder) => {
    const stats = statSync(folder);
    if (
      isLabFolder(root, folder) &&
      (stats.uid !== user.uid || (stats.mode & 0o022) !== 0)
    ) {
      throw new Error(
        `The lab folder ${folder} must be yours, with no write access for your group or others; run pnpm dev:lab down --purge, or chmod go-w it if you made it.`,
      );
    }
    if (othersCanWrite(stats, user)) {
      throw new Error(
        `${folder} holds the lab, and another user can change it (its owner, everyone, or a group other than your private group); move the checkout to a folder only you and root can write.`,
      );
    }
  });
};

/** Creates a folder of the checkout, mode 0700; a lab folder must also be private all the way down from the checkout's parent, for the user and private group this host gives you unless the caller names them. @param {string} root @param {string} path @param {LabUser} [user] */
export const makeDirectory = (root, path, user) => {
  assertNoSymlinks(root, path);
  mkdirSync(path, { mode: 0o700, recursive: true });
  if (isLabFolder(root, path)) {
    assertPrivateLabPath(root, path, user ?? labUser());
  }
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

/** Lab Node <name> of this checkout, whose profile names the lab root's digest, so two checkouts never share a profile or the runtime folder it names. @param {string} root @param {string} name @returns {LabNode} */
const labNode = (root, name) => {
  const { home, maiaHome } = labNodePaths(root, name);
  return {
    home,
    maiaHome,
    name,
    profile: `dev-lab-${name}-${labDigest(root)}`,
  };
};

/**
 * A new lab of `count` Nodes that start under the temporary directory `tmpdir`
 * and, when absolute, the XDG runtime directory `runtimeDirectory`.
 * @param {Readonly<{ count: number; root: string; runtimeDirectory?: string; tmpdir: string }>} options
 * @returns {Lab}
 */
export const planLab = ({ count, root, runtimeDirectory, tmpdir }) => ({
  bins: labBins(root),
  nodes: Array.from({ length: count }, (_, index) =>
    labNode(root, String(index + 1)),
  ),
  ...(runtimeDirectory !== undefined && isAbsolute(runtimeDirectory)
    ? { runtimeDirectory }
    : {}),
  tmpdir,
});

/**
 * A Linux Node's XDG_STATE_HOME: a short folder in the lab's recorded
 * XDG_RUNTIME_DIR, because a checkout's path leaves no room for the sandbox
 * sockets a coding Claude Code Session keeps under the Node's state folder.
 * systemd-logind makes that folder for you alone (/run/user/<uid>, mode
 * 0700), so no other user can create, move or link anything in it. The lab
 * makes the state home before its Node starts, so the Node's read denial of
 * its runtime folder, a sibling, leaves it readable to workers. None on macOS,
 * which keeps a Node's state under HOME.
 * @param {LabNode} node @param {Lab} lab
 */
export const labStateHome = (node, lab) =>
  lab.runtimeDirectory === undefined
    ? undefined
    : join(
        lab.runtimeDirectory,
        `ml-${createHash("sha256").update(node.profile).digest("hex").slice(0, 6)}`,
      );

/**
 * The way to the one XDG_RUNTIME_DIR a lab accepts, the folder systemd-logind
 * makes for you: /run and /run/user, both root's, then /run/user/<uid>.
 * Tests stand in a private folder of their own.
 */
export const loginRuntime = {
  steps: () => ["/run", "/run/user", `/run/user/${String(process.getuid?.())}`],
};

/** The XDG_RUNTIME_DIR a lab accepts, the last of loginRuntime's steps. */
const userRuntimeDirectory = () => loginRuntime.steps().at(-1);

/** Whether `path` is a folder, not a link, of `owner`, with none of the `forbidden` mode bits. @param {string} path @param {number | undefined} owner @param {number} forbidden */
const protectedFolder = (path, owner, forbidden) => {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  return (
    stats?.isDirectory() === true &&
    stats.uid === owner &&
    (stats.mode & forbidden) === 0
  );
};

/**
 * Throws unless the lab's recorded XDG_RUNTIME_DIR, where Linux Nodes keep
 * their state homes, is the one systemd-logind makes for you: /run/user/<uid>,
 * a folder of yours at mode 0700, under /run/user and /run, which are root's
 * and writable by nobody else, and none of them a link.
 * @param {Lab} lab @param {string} done what the refusal left undone
 */
export const assertRuntimeDirectory = (lab, done) => {
  const steps = loginRuntime.steps();
  const folder = steps.at(-1);
  if (
    lab.runtimeDirectory === folder &&
    steps.every((step) =>
      step === folder
        ? protectedFolder(step, process.geteuid?.(), 0o077)
        : protectedFolder(step, 0, 0o022),
    )
  ) {
    return;
  }
  throw new Error(
    `A Linux lab keeps each Node's state home in ${String(folder)}, the XDG_RUNTIME_DIR systemd-logind makes for you: a folder of yours at mode 0700 whose parent folders are root's and writable by nobody else, none of them a link. This lab has ${lab.runtimeDirectory ?? "none recorded"}. Nothing was ${done}. Run pnpm dev:lab down --purge, then up again from a login session with a user manager.`,
  );
};

/**
 * Whether a Node's state home is present, as a folder of yours, not a link,
 * and, before the Node starts in it, at mode 0700; throws when something else
 * sits there, so the lab neither starts a Node in it nor purges it.
 * @param {string} path @param {boolean} [starting]
 */
export const assertOwnStateHome = (path, starting = false) => {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) return false;
  const own = stats.isDirectory() && stats.uid === process.geteuid?.();
  if (own && (!starting || (stats.mode & 0o077) === 0)) return true;
  throw new Error(
    `The lab state home ${path} must be a folder of yours, not a link${starting ? ", that only you can use (mode 0700)" : ""}; nothing was ${starting ? "started" : "purged"}. Run pnpm dev:lab down --purge, or remove the folder if you made it, then run the command again.`,
  );
};

/**
 * A Node's temporary directory and XDG runtime directory, both recorded at
 * startup, and on Linux its state home. On Linux the Node keeps its runtime
 * folder under XDG_RUNTIME_DIR, outside a shared /tmp, where a Claude Code
 * Session's read denial refuses to start.
 * @param {LabNode} node @param {Lab} lab
 */
const recordedDirectories = (node, lab) => {
  const stateHome = labStateHome(node, lab);
  return {
    ["TMPDIR"]: lab.tmpdir,
    ...(stateHome === undefined ? {} : { ["XDG_STATE_HOME"]: stateHome }),
    ...(lab.runtimeDirectory === undefined
      ? {}
      : { ["XDG_RUNTIME_DIR"]: lab.runtimeDirectory }),
  };
};

/** What a lab process inherits: a fixed list, never a credential or test-mode switch. @param {Readonly<NodeJS.ProcessEnv>} environment @returns {NodeJS.ProcessEnv} */
export const inheritedEnvironment = (environment) =>
  Object.fromEntries(
    inheritedNames.flatMap((name) => {
      const value = environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );

/**
 * A Node's environment: the inherited list with the lab's folders first on
 * PATH, its HOME and MAIA_HOME, and recordedDirectories. The Node, its bridge
 * and its CLI calls share it.
 * @param {LabNode} node @param {Lab} lab @param {Readonly<NodeJS.ProcessEnv>} [environment]
 * @returns {NodeJS.ProcessEnv}
 */
export const labEnvironment = (node, lab, environment = process.env) => {
  const inherited = inheritedEnvironment(environment);
  return {
    ...inherited,
    ["HOME"]: node.home,
    ["MAIA_HOME"]: node.maiaHome,
    ["PATH"]: [...lab.bins, inherited.PATH ?? ""]
      .filter((folder) => folder !== "")
      .join(delimiter),
    ...recordedDirectories(node, lab),
  };
};

/** Where the Node keeps its state and runtime. @param {LabNode} node @param {Lab} lab */
export const labDirectories = (node, lab) =>
  profileDirectories(node.profile, recordedDirectories(node, lab), node.home);

/**
 * The Node's control socket and, on Linux, the longest sandbox socket of a
 * coding Claude Code Session (services/node runtime/session-temporary),
 * each with its limit.
 * @param {LabNode} node @param {Lab} lab
 * @returns {ReadonlyArray<readonly [string, number]>}
 */
const socketPaths = (node, lab) => {
  const directories = labDirectories(node, lab);
  const { runtime } = directories;
  const sandbox = join(
    profileTemporaryDirectory(directories),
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
          `A Node socket path would pass ${String(limit)} bytes; ${process.platform === "linux" ? "a Linux lab keeps it in /run/user/<uid>" : "start from a shorter TMPDIR"}.`,
        );
      }
    });
  });
};

/**
 * Codex's helper links, relative to the Node's state folder: one folder per
 * Session home, as Codex 0.163.0 makes them, named after Codex's alias
 * `apply_patch` and its misspelling, and on Linux its sandbox helper.
 */
const codexHelperLink =
  /^harness\/codex\/[^/]+\/home\/tmp\/(?:arg0-macos\/codex-arg0[\dA-Za-z]+\/(?:apply_patch|applypatch)|arg0-linux\/codex-arg0[\dA-Za-z]+\/(?:apply_patch|applypatch|codex-linux-sandbox))$/u;

/**
 * The npm launcher `@openai/codex/bin/codex.js`, and the native binary it
 * runs, relative to its package: from its platform package or its own
 * `vendor`.
 */
const npmCodexLauncher = /(?:^|\/)@openai\/codex\/bin\/codex\.js$/u;
const npmCodexBinary =
  /^(?:node_modules\/@openai\/codex-(?:darwin|linux|win32)-(?:arm64|x64)\/)?vendor\/[\w-]+\/bin\/codex$/u;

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

/** Whether a target is the Codex executable or, when that is the npm launcher, the native binary of the launcher's own package. @param {string} target @param {string} codex */
const isCodexBinary = (target, codex) =>
  target === codex ||
  (npmCodexLauncher.test(codex) &&
    npmCodexBinary.test(relative(dirname(dirname(codex)), target)));

/** Whether a link is one of Codex's helper links in this state folder, pointing at the Codex executable. @param {string} path @param {string} state @param {string | undefined} codex */
const isCodexHelperLink = (path, state, codex) => {
  const target = executableFile(path);
  return (
    target !== undefined &&
    codex !== undefined &&
    isCodexBinary(target, codex) &&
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
  const stateHome = labStateHome(node, lab);
  [
    node.home,
    node.maiaHome,
    ...(stateHome === undefined ? [] : [stateHome]),
  ].forEach((directory) => {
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

/** Replaces or extends a file the lab owns, mode 0600 whatever mode it had; a link at the file itself stops the write. @param {string} path @param {string} text @param {boolean} append */
export const writeLeaf = (path, text, append) => {
  const descriptor = openSync(path, leafFlags(append), 0o600);
  try {
    fchmodSync(descriptor, 0o600);
    writeFileSync(descriptor, text);
  } finally {
    closeSync(descriptor);
  }
};

/** Throws when something other than a regular file, a link included, sits where the lab keeps one of its files. @param {string} path */
export const assertRegularOrAbsent = (path) => {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats !== undefined && !stats.isFile()) {
    throw new Error(
      `${path} is not a regular file (a link, for one); the lab refuses it. Remove it, or run pnpm dev:lab down --purge.`,
    );
  }
};

/**
 * Publishes a whole file the lab owns in one rename: written at its final
 * mode to a new file beside it, then renamed over the old one, so a reader (a
 * PATH lookup, an ssh reading its configuration) never finds it half written,
 * at another mode or missing. A link or folder at the path stops it.
 * @param {string} path @param {string} text @param {number} mode
 */
export const publishLeaf = (path, text, mode) => {
  assertRegularOrAbsent(path);
  const temporary = `${path}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  const descriptor = openSync(
    temporary,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW |
      constants.O_WRONLY,
    mode,
  );
  try {
    try {
      fchmodSync(descriptor, mode);
      writeFileSync(descriptor, text);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
};

/** @param {string} root */
const invalidRecord = (root) =>
  new Error(
    `The lab record in ${labRoot(root)} is invalid or names another checkout's Nodes; nothing was started or stopped. Stop any lab Node of this checkout by hand, then delete ${labRoot(root)}.`,
  );

/** Throws when a record names a runtime folder other than your /run/user/<uid>, so no lab command uses it. @param {string} root @param {unknown} runtimeDirectory */
const assertRecordedRuntime = (root, runtimeDirectory) => {
  if (
    typeof runtimeDirectory !== "string" ||
    runtimeDirectory === userRuntimeDirectory()
  ) {
    return;
  }
  throw new Error(
    `The lab record in ${labRoot(root)} names ${runtimeDirectory} as its XDG_RUNTIME_DIR, but a lab keeps its Nodes' state in ${String(userRuntimeDirectory())} alone, the folder systemd-logind makes for you; nothing was started or stopped. Stop any lab Node of this checkout by hand, then delete ${labRoot(root)}.`,
  );
};

/** @param {string} root @param {ReadonlyArray<unknown>} entries */
const recordedNodes = (root, entries) =>
  entries.map((entry, index) => {
    const node = labNode(root, String(index + 1));
    if (pick(entry, "profile") !== node.profile) throw invalidRecord(root);
    return node;
  });

/** @param {string} root @returns {Lab | undefined} */
export const readLab = (root) => {
  const path = recordPath(root);
  assertNoSymlinks(root, path);
  if (!existsSync(path)) return;
  const record = parseJson(readFileSync(path, "utf8"));
  const tmpdir = pick(record, "tmpdir");
  const runtimeDirectory = pick(record, "runtimeDirectory");
  const entries = pick(record, "nodes");
  if (
    typeof tmpdir !== "string" ||
    !isAbsolute(tmpdir) ||
    (runtimeDirectory !== undefined &&
      (typeof runtimeDirectory !== "string" ||
        !isAbsolute(runtimeDirectory))) ||
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.length > maximumLabNodes
  ) {
    throw invalidRecord(root);
  }
  assertRecordedRuntime(root, runtimeDirectory);
  return {
    bins: labBins(root),
    nodes: recordedNodes(root, /** @type {ReadonlyArray<unknown>} */ (entries)),
    ...(typeof runtimeDirectory === "string" ? { runtimeDirectory } : {}),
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
    runtimeDirectory: lab.runtimeDirectory,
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
 * unknown one, and a running lab sshd counts as a running Node. A record that
 * fails to parse counts as unknown, so a removal fails closed.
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
    const sshd = labSshdPid(root);
    return (
      busy.find(({ state }) => state === "running") ??
      (sshd === undefined
        ? busy[0]
        : { name: "sshd", pid: sshd, state: "running" })
    );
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
