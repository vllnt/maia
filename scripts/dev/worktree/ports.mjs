import console from "node:console";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Every checkout owns one block of loopback ports, so parallel worktrees
 * never share one. Blocks sit at 20000-29999, below the ports the OS hands
 * out to outgoing connections (Linux from 32768, macOS from 49152) and
 * Kubernetes' NodePort range (from 30000), so a dev server never races a
 * random client socket. The first dev command a checkout runs records its
 * slot in the checkout's own Git folder (`checkoutPortSlot`), whoever made
 * the checkout, so `git worktree remove` frees it. Each block holds the fixed
 * dev-server ports and, from `leaseOffset` on, the range the worktree's dev
 * Node leases to Sessions (`port_range` in its config.toml). Nothing takes
 * the block's first port: Desktop development runs no listener.
 */

/** @typedef {Readonly<{ first: number; last: number; nodeLeaseRange: string; slot: number; webDevelopment: number; webDevelopmentFront: number; webE2e: number }>} PortBlock */
/** @typedef {Readonly<{ linked: boolean; own: string; shared: string }>} GitDirectories */

export const portBlockBase = 20_000;
export const portBlockSize = 100;
export const portSlotCount = 100;
const leaseOffset = 10;
const slotRecord = "maia-dev-ports.json";
export const isolationRecord = "maia-dev-isolation.json";
const lockWaitMilliseconds = 10_000;
const staleLockMilliseconds = 5000;

/** @param {unknown} slot @returns {slot is number} */
export const isPortSlot = (slot) =>
  Number.isSafeInteger(slot) &&
  /** @type {number} */ (slot) >= 0 &&
  /** @type {number} */ (slot) < portSlotCount;

/** The slot a checkout tries first, and keeps outside Git. @param {string} root */
export const hashedPortSlot = (root) =>
  createHash("sha256").update(realpathSync(root)).digest().readUInt32BE(0) %
  portSlotCount;

/** @param {number} slot @returns {PortBlock} */
export const portBlock = (slot) => {
  if (!isPortSlot(slot)) {
    throw new Error(
      `Port slot ${String(slot)} is outside 0-${String(portSlotCount - 1)}.`,
    );
  }
  const first = portBlockBase + slot * portBlockSize;
  const last = first + portBlockSize - 1;
  return {
    first,
    last,
    nodeLeaseRange: `${String(first + leaseOffset)}-${String(last)}`,
    slot,
    webDevelopment: first + 2,
    webDevelopmentFront: first + 5,
    webE2e: first + 6,
  };
};

/**
 * The first slot from `preferred` on, wrapping, that no other checkout
 * holds.
 * @param {number} preferred @param {ReadonlySet<number>} taken
 */
export const freePortSlot = (preferred, taken) => {
  const slot = Array.from(
    { length: portSlotCount },
    (_, step) => (preferred + step) % portSlotCount,
  ).find((candidate) => !taken.has(candidate));
  if (slot === undefined) {
    throw new Error(
      `All ${String(portSlotCount)} port blocks are taken; remove a worktree with git worktree remove, pnpm dev:worktree remove or pnpm dev:clean.`,
    );
  }
  return slot;
};

/**
 * A checkout's own Git folder (`.git`, or `.git/worktrees/<id>` of a linked
 * worktree, which a `.git` file names) and the one its clone shares; undefined
 * outside Git. Git writes `commondir` in a linked worktree's folder alone: a
 * `.git` file that names a folder without one belongs to a main checkout
 * whose Git folder lies elsewhere (`--separate-git-dir`, a submodule).
 * @param {string} root @returns {GitDirectories | undefined}
 */
export const gitDirectories = (root) => {
  const marker = join(root, ".git");
  const metadata = lstatSync(marker, { throwIfNoEntry: false });
  if (metadata?.isDirectory() === true) {
    return { linked: false, own: marker, shared: marker };
  }
  const line = metadata?.isFile()
    ? readFileSync(marker, "utf8")
        .split("\n")
        .find((entry) => entry.startsWith("gitdir: "))
    : undefined;
  if (line === undefined) return;
  const own = resolve(root, line.slice("gitdir: ".length).trim());
  const common = join(own, "commondir");
  const linked = existsSync(common);
  return {
    linked,
    own,
    shared: linked ? resolve(own, readFileSync(common, "utf8").trim()) : own,
  };
};

/** @param {string} file @returns {number | undefined} */
const slotIn = (file) => {
  try {
    const record = /** @type {unknown} */ (
      JSON.parse(readFileSync(file, "utf8"))
    );
    const slot =
      typeof record === "object" && record !== null
        ? /** @type {unknown} */ (Reflect.get(record, "portSlot"))
        : undefined;
    return isPortSlot(slot) ? slot : undefined;
  } catch {
    return;
  }
};

/** The slot a Git folder records: a dev worktree's isolation names it first. @param {string} directory */
const recordedSlot = (directory) =>
  slotIn(join(directory, isolationRecord)) ??
  slotIn(join(directory, slotRecord));

/**
 * The checkout a Git folder belongs to, when it still exists: a worktree's
 * folder names it in `gitdir`, also relative to itself, and a shared folder
 * named `.git` lies in the main checkout.
 * @param {string} directory
 */
const checkoutOf = (directory) => {
  try {
    const pointer = join(directory, "gitdir");
    if (existsSync(pointer)) {
      const marker = resolve(directory, readFileSync(pointer, "utf8").trim());
      return realpathSync(dirname(marker));
    }
    return basename(directory) === ".git"
      ? realpathSync(dirname(directory))
      : undefined;
  } catch {
    return;
  }
};

/**
 * The Git folder of every checkout of the clone with the slot it recorded,
 * the shared folder first.
 * @param {string} root
 * @returns {ReadonlyArray<Readonly<{ directory: string; path: string | undefined; slot: number | undefined }>>}
 */
export const listPortSlots = (root) => {
  const shared = gitDirectories(root)?.shared;
  if (shared === undefined) return [];
  const worktrees = join(shared, "worktrees");
  const linked = existsSync(worktrees)
    ? readdirSync(worktrees).map((name) => join(worktrees, name))
    : [];
  return [shared, ...linked].map((directory) => ({
    directory,
    path: checkoutOf(directory),
    slot: recordedSlot(directory),
  }));
};

/**
 * The slots other checkouts hold: the ones they recorded, and `reserved`, the
 * hashed slot of each checkout that recorded none yet, which a checkout on a
 * commit older than the record still uses.
 * @param {GitDirectories} directories @param {string} root
 */
const takenSlots = ({ own }, root) => {
  const others = listPortSlots(root).filter(
    ({ directory }) => directory !== own,
  );
  const recorded = others.flatMap(({ slot }) => slot ?? []);
  return {
    recorded: new Set(recorded),
    reserved: new Set([
      ...recorded,
      ...others.flatMap(({ path, slot }) =>
        slot === undefined && path !== undefined ? [hashedPortSlot(path)] : [],
      ),
    ]),
  };
};

/** @param {unknown} error @param {ReadonlyArray<string>} codes */
const hasCode = (error, codes) =>
  error instanceof Error &&
  "code" in error &&
  codes.includes(String(error.code));

/**
 * Takes `lock`, a directory (creating one is atomic) that holds the taker's
 * `mark`, or says another process holds it. A lock older than any assignment
 * takes belongs to a process that died, and goes.
 * @param {string} lock @param {string} mark
 */
const takeLock = (lock, mark) => {
  try {
    mkdirSync(lock);
    writeFileSync(mark, "");
    return true;
  } catch (error) {
    if (!hasCode(error, ["EEXIST"])) throw error;
    const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (made !== undefined && Date.now() - made > staleLockMilliseconds) {
      rmSync(lock, { force: true, recursive: true });
    }
    return false;
  }
};

/** @param {string} lock @param {string} mark @param {number} deadline @returns {void} */
const waitForLock = (lock, mark, deadline) => {
  if (takeLock(lock, mark)) return;
  if (Date.now() > deadline) {
    throw new Error(
      `Another dev command holds ${lock}; remove that directory if none runs.`,
    );
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  waitForLock(lock, mark, deadline);
};

/**
 * Runs `action` alone among the processes that take `lock`. `held` tells the
 * action whether the lock still is its own, and no other process removes it,
 * so a process that stalled past the takeover neither records nor unlocks.
 * @template T @param {string} lock @param {(held: () => boolean) => T} action @returns {T}
 */
export const withLock = (lock, action) => {
  const mark = join(
    lock,
    `${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  const held = () => existsSync(mark);
  waitForLock(lock, mark, Date.now() + lockWaitMilliseconds);
  try {
    return action(held);
  } finally {
    if (held()) rmSync(lock, { force: true, recursive: true });
  }
};

/**
 * Picks and records the slot of a checkout that has none, under the lock.
 * @param {GitDirectories} directories @param {string} root @returns {number}
 */
const recordPortSlot = (directories, root) =>
  withLock(join(directories.shared, "maia-dev-ports.lock"), (held) => {
    const raced = recordedSlot(directories.own);
    if (raced !== undefined) return raced;
    const taken = takenSlots(directories, root);
    const preferred = hashedPortSlot(root);
    const slot =
      taken.reserved.size < portSlotCount
        ? freePortSlot(preferred, taken.reserved)
        : freePortSlot(preferred, taken.recorded);
    const file = join(directories.own, slotRecord);
    const draft = `${file}.${String(process.pid)}`;
    writeFileSync(draft, `${JSON.stringify({ portSlot: slot })}\n`);
    if (!held()) {
      rmSync(draft, { force: true });
      return recordPortSlot(directories, root);
    }
    renameSync(draft, file);
    return slot;
  });

/**
 * The port slot of a checkout. Its first dev command picks one no other
 * checkout of the clone holds, starting at the slot hashed from its path, and
 * records it in the checkout's Git folder, under a lock in the shared one, so
 * two checkouts never pick the same slot. The hashed slot stays for a
 * directory outside Git, a dev worktree whose isolation predates port slots,
 * and a Git folder this user cannot write.
 * @param {string} root
 */
export const checkoutPortSlot = (root) => {
  const directories = gitDirectories(root);
  if (directories === undefined) return hashedPortSlot(root);
  const recorded = recordedSlot(directories.own);
  if (recorded !== undefined) return recorded;
  if (existsSync(join(directories.own, isolationRecord))) {
    return hashedPortSlot(root);
  }
  try {
    return recordPortSlot(directories, root);
  } catch (error) {
    if (hasCode(error, ["EACCES", "ENOENT", "EPERM", "EROFS"])) {
      return hashedPortSlot(root);
    }
    throw error;
  }
};

/** `pnpm dev:ports [--json]`: this checkout's block, recorded on the way, and every other checkout's. @param {string} root @param {boolean} json */
export const printPorts = (root, json) => {
  checkoutPortSlot(root);
  const here = realpathSync(root);
  const rows = listPortSlots(root).flatMap(({ path, slot }) =>
    path === undefined
      ? []
      : [
          {
            current: path === here,
            path,
            ...(slot === undefined ? {} : { ports: portBlock(slot) }),
          },
        ],
  );
  if (json) {
    console.info(JSON.stringify(rows));
    return;
  }
  rows.forEach(({ current, path, ports }) => {
    const block =
      ports === undefined
        ? "none yet (first dev command)"
        : `${String(ports.first)}-${String(ports.last)}  web ${String(ports.webDevelopment)}`;
    console.info(`${current ? "*" : " "} ${block}\t${path}`);
  });
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  printPorts(
    resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
    process.argv.includes("--json"),
  );
}
