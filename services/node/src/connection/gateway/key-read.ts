import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  type Stats,
} from "node:fs";
import { type FileHandle, lstat } from "node:fs/promises";
import { join } from "node:path";

import { Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * Custody of a gateway API key: one owner-private file in the Connection's
 * Maia-managed root, under the rules the Node applies to `auth.json` (a
 * regular file, mode 0600, one hard link, no symbolic link). The key is
 * written once and never logged, journaled or returned; callers hold it as
 * `Redacted` until it reaches a worker's environment or an HTTP header, the
 * two places it may go.
 */
export const GATEWAY_KEY_FILE_NAME = "gateway-key";
/** A GitHub App's private key, kept as base64url PKCS#8 under the same rules. */
export const GITHUB_APP_KEY_FILE_NAME = "github-app-key";
/** A Routine trigger's signing secret, kept under the same rules in the trigger's own root. */
export const TRIGGER_SECRET_FILE_NAME = "signing-secret";
export type KeyFileName =
  | typeof GATEWAY_KEY_FILE_NAME
  | typeof GITHUB_APP_KEY_FILE_NAME
  | typeof TRIGGER_SECRET_FILE_NAME;
/** The name of each key file in a refusal, what it serves, and how its owner recovers. */
const KEY_FILES = {
  [GATEWAY_KEY_FILE_NAME]: {
    label: "gateway API key",
    owner: "connection",
    recovery:
      "disable it with 'maia connection disable' and run 'maia login gateway' with a new name",
    retry: "run the same command again to finish",
  },
  [GITHUB_APP_KEY_FILE_NAME]: {
    label: "GitHub App private key",
    owner: "connection",
    recovery:
      "revoke it with 'maia connection github revoke' and create a new Connection",
    retry: "run the same command again to finish",
  },
  [TRIGGER_SECRET_FILE_NAME]: {
    label: "trigger signing secret",
    owner: "trigger",
    recovery:
      "disable the trigger with 'maia routine trigger disable' and add a new one",
    retry:
      "fix the storage, then replay the original confirmation with the same command ID, proof and input digest",
  },
} as const satisfies Record<
  KeyFileName,
  {
    readonly label: string;
    readonly owner: "connection" | "trigger";
    readonly recovery: string;
    readonly retry: string;
  }
>;
/** The key files a Connection's root holds. */
export const isConnectionKeyName = (name: string): name is KeyFileName =>
  name === GATEWAY_KEY_FILE_NAME || name === GITHUB_APP_KEY_FILE_NAME;
const MAXIMUM_KEY_FILE_BYTES = 8 * 1024;
export const MAXIMUM_KEY_BYTES = 4096;
export const keyPattern = /^[!-~]{8,4096}$/u;
const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
export const createFlags =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
/**
 * `O_NOFOLLOW` refuses a link in the key's place and `O_NONBLOCK` keeps a FIFO
 * swapped in after the path check from blocking the open.
 */
const readFlags =
  constants.O_RDONLY |
  noFollow |
  (process.platform === "win32" ? 0 : constants.O_NONBLOCK);
const utf8 = new TextDecoder("utf-8", { fatal: true });

const unsafeKey = (name: KeyFileName) => (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The ${KEY_FILES[name].label} is missing or unsafe, so this ${KEY_FILES[name].owner} fails closed: ${KEY_FILES[name].recovery}.`,
  );
export const storeFailure = (name: KeyFileName) => (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    `The ${KEY_FILES[name].label} could not be stored; ${KEY_FILES[name].retry}.`,
  );

const ownedByUser = (metadata: Stats): boolean =>
  typeof process.getuid !== "function" || metadata.uid === process.getuid();

const isPrivateDirectory = (metadata: Stats): boolean =>
  metadata.isDirectory() &&
  !metadata.isSymbolicLink() &&
  ownedByUser(metadata) &&
  (process.platform === "win32" || (metadata.mode & 0o077) === 0);

const isPrivateKeyFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  metadata.nlink === 1 &&
  ownedByUser(metadata) &&
  metadata.size <= MAXIMUM_KEY_FILE_BYTES &&
  (process.platform === "win32" || (metadata.mode & 0o777) === 0o600);

const sameFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino;

export const requirePrivateRoot = (
  root: string,
  failure: () => NodeRuntimeError,
) =>
  Effect.tryPromise({ catch: failure, try: () => lstat(root) }).pipe(
    Effect.filterOrFail(isPrivateDirectory, failure),
  );

export const closeHandle = (name: KeyFileName, handle: FileHandle) =>
  Effect.tryPromise({
    catch: storeFailure(name),
    try: () => handle.close(),
  }).pipe(Effect.ignore);

export const promised = <TValue>(
  name: KeyFileName,
  try_: () => Promise<TValue>,
) => Effect.tryPromise({ catch: storeFailure(name), try: try_ });

export const writeKey = (
  name: KeyFileName,
  handle: FileHandle,
  key: Redacted.Redacted,
) =>
  promised(name, () =>
    handle.writeFile(`${Redacted.value(key)}\n`, "utf8"),
  ).pipe(
    Effect.andThen(promised(name, () => handle.chmod(0o600))),
    Effect.andThen(promised(name, () => handle.sync())),
  );

/**
 * Fills the buffer from the start of the file until end of file or the
 * buffer is full. The buffer is one byte over the bound, so a file that grew
 * past its checked size reads long and fails.
 */
const readBounded = (descriptor: number): Uint8Array => {
  const buffer = new Uint8Array(MAXIMUM_KEY_FILE_BYTES + 1);
  const fill = (filled: number): number => {
    const count = readSync(
      descriptor,
      buffer,
      filled,
      buffer.length - filled,
      filled,
    );
    return count === 0 || filled + count === buffer.length
      ? filled + count
      : fill(filled + count);
  };
  return buffer.subarray(0, fill(0));
};

/** The key an open descriptor holds, or none when the file is not the one checked. */
const readOpenKey = (descriptor: number, linked: Stats): string | undefined => {
  const opened = fstatSync(descriptor);
  if (!isPrivateKeyFile(opened) || !sameFile(opened, linked)) return undefined;
  const bytes = readBounded(descriptor);
  if (bytes.length !== opened.size) return undefined;
  const text = utf8.decode(bytes);
  return text.endsWith("\n") ? text.slice(0, -1) : text;
};

const isKeyText = (text: string | undefined): text is string =>
  text !== undefined && keyPattern.test(text);

/**
 * Reads the key file under the custody rules: a private parent when the
 * store made one, a private root, a private regular file with one link, the
 * same file after the open, a bounded read and a printable key. Each check
 * fails closed with `unsafeKey`.
 */
const readKeySync = (
  { parent, root }: KeyLocation,
  path: string,
): string | undefined => {
  if (parent !== undefined && !isPrivateDirectory(lstatSync(parent)))
    return undefined;
  if (!isPrivateDirectory(lstatSync(root))) return undefined;
  const linked = lstatSync(path);
  if (!isPrivateKeyFile(linked)) return undefined;
  const descriptor = openSync(path, readFlags);
  try {
    return readOpenKey(descriptor, linked);
  } finally {
    closeSync(descriptor);
  }
};

/**
 * Reads the key fresh on every call with the same checks as the store;
 * anything unexpected fails closed. The read is synchronous: a bounded read
 * of one small local file costs less than the thread-pool round trips of
 * asynchronous calls, which the proxy pays on every request. It blocks the
 * event loop for as long as the file system takes to answer, so the key's
 * root belongs on a local disk.
 */
export const readKeyFile = Effect.fn("KeyFile.read")(function* (
  location: KeyLocation,
) {
  const { name, root } = location;
  const text = yield* Effect.try({
    catch: unsafeKey(name),
    try: () => readKeySync(location, join(root, name)),
  }).pipe(Effect.filterOrFail(isKeyText, unsafeKey(name)));
  return Redacted.make(text);
});

export const readGatewayKey = (root: string) =>
  readKeyFile({ name: GATEWAY_KEY_FILE_NAME, root });

/**
 * A key's file: its name, the owner's root that holds it, and the directory
 * the store made to hold such roots, which it checks as it checks a root.
 */
export type KeyLocation = {
  readonly name: KeyFileName;
  readonly parent?: string;
  readonly root: string;
};
