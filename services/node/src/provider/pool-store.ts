import { constants, type Dirent, type Stats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { Effect } from "effect";

import {
  preparePrivateConfigurationDirectory,
  prepareUserConfigurationRoot,
  readConfigurationFileHandle,
  sameConfigurationFileSnapshot,
} from "../configuration/filesystem.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import {
  isOwnedPrivatePoolFile,
  MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES,
  parsePrivateProviderPoolFile,
  type PrivateProviderPoolFile,
} from "./pool-file.js";

export const MAX_PRIVATE_PROVIDER_POOL_FILES = 16;
const genericFailureMessage = "The Maia provider pool store is unavailable.";
const readFlags =
  constants.O_RDONLY |
  (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);

export type ProviderPoolStore = {
  readonly list: Effect.Effect<
    readonly PrivateProviderPoolFile[],
    NodeRuntimeError
  >;
};

const decodeUtf8 = (contents: Buffer): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(contents);

const verifyFileSnapshot = async (
  handle: Awaited<ReturnType<typeof open>>,
  path: string,
  before: Stats,
): Promise<void> => {
  const [after, current, canonical] = await Promise.all([
    handle.stat(),
    lstat(path),
    realpath(path),
  ]);
  if (
    canonical !== path ||
    !sameConfigurationFileSnapshot(before, after) ||
    !sameConfigurationFileSnapshot(before, current) ||
    !isOwnedPrivatePoolFile(current)
  )
    throw new Error("unstable provider pool file");
};

const readPoolFile = async (
  directory: string,
  fileName: string,
): Promise<PrivateProviderPoolFile> => {
  const path = join(directory, fileName);
  const handle = await open(path, readFlags);
  try {
    const before = await handle.stat();
    if (
      !isOwnedPrivatePoolFile(before) ||
      before.size > MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES
    )
      throw new Error("unsafe provider pool file");
    const contents = await readConfigurationFileHandle(
      handle,
      MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES,
    );
    await verifyFileSnapshot(handle, path, before);
    return parsePrivateProviderPoolFile(decodeUtf8(contents));
  } finally {
    await handle.close();
  }
};

const validPoolEntry = (entry: Dirent): boolean =>
  entry.isFile() &&
  !entry.isSymbolicLink() &&
  entry.name.endsWith(".json") &&
  basename(entry.name) === entry.name;

const listPoolFiles = async (userRootPath: string) => {
  const userRoot = await prepareUserConfigurationRoot(userRootPath);
  const poolsRoot = await preparePrivateConfigurationDirectory(
    userRoot,
    join(userRoot.path, "provider-pools"),
  );
  const entries = await readdir(poolsRoot.path, { withFileTypes: true });
  if (
    entries.length > MAX_PRIVATE_PROVIDER_POOL_FILES ||
    entries.some((entry) => !validPoolEntry(entry))
  )
    throw new Error("invalid provider pool directory");
  const names = entries.map(({ name }) => name).sort();
  const pools = await Promise.all(
    names.map((name) => readPoolFile(poolsRoot.path, name)),
  );
  const ids = pools.map(({ poolId }) => poolId);
  if (
    new Set(ids).size !== ids.length ||
    pools.filter((pool) => pool.default).length > 1
  )
    throw new Error("invalid provider pool set");
  return pools;
};

export const defaultProviderPoolUserRoot = (): string =>
  join(homedir(), ".maia");

export const makeProviderPoolStore = (
  userRootPath = defaultProviderPoolUserRoot(),
): ProviderPoolStore => ({
  list: Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError("configuration_invalid", genericFailureMessage),
    try: () => listPoolFiles(userRootPath),
  }),
});
