import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  realpath,
} from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

type ConfigurationTrust = "default" | "operation" | "project" | "user";

const configurationPolicy = {
  maximumDiscoveryAliases: 4,
  maximumFileBytes: 128 * 1024,
  maximumPathBytes: 4096,
} as const;

const openReadFlags =
  constants.O_RDONLY |
  (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);

export type ConfigurationRoot = {
  readonly path: string;
  readonly trust: Exclude<ConfigurationTrust, "default" | "operation">;
};

type ReadConfigurationFileInput = ConfigurationRoot & {
  readonly filePath: string;
  readonly optional: boolean;
};

export type ReadConfigurationFileResult = {
  readonly bytes: number;
  readonly digest: string;
  readonly path: string;
  readonly text: string;
};

const isNodeErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const isMissing = (error: unknown): boolean => isNodeErrorCode(error, "ENOENT");

export const sameConfigurationFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino;

export const sameConfigurationFileSnapshot = (
  left: Stats,
  right: Stats,
): boolean =>
  sameConfigurationFile(left, right) &&
  left.size === right.size &&
  left.ctimeMs === right.ctimeMs &&
  left.mtimeMs === right.mtimeMs;

const readIntoBoundedBuffer = async (
  handle: FileHandle,
  buffer: Buffer,
  offset = 0,
): Promise<number> => {
  if (offset === buffer.byteLength) return offset;
  const read = await handle.read(
    buffer,
    offset,
    buffer.byteLength - offset,
    offset,
  );
  return read.bytesRead === 0
    ? offset
    : readIntoBoundedBuffer(handle, buffer, offset + read.bytesRead);
};

export const readConfigurationFileHandle = async (
  handle: FileHandle,
  maximumBytes: number,
): Promise<Buffer> => {
  const buffer = Buffer.allocUnsafe(maximumBytes + 1);
  const bytesRead = await readIntoBoundedBuffer(handle, buffer);
  if (bytesRead > maximumBytes) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration file exceeds its byte limit.",
    );
  }
  return buffer.subarray(0, bytesRead);
};

const pathIsInside = (root: string, candidate: string): boolean => {
  const fromRoot = relative(root, candidate);
  return (
    fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot))
  );
};

const validateConfigurationPath = (path: string): void => {
  if (Buffer.byteLength(path, "utf8") > configurationPolicy.maximumPathBytes) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "A Maia configuration path exceeds its byte limit.",
    );
  }
};

const validateFileMetadata = (
  metadata: Stats,
  trust: ReadConfigurationFileInput["trust"],
): void => {
  const owned =
    typeof process.getuid !== "function" || metadata.uid === process.getuid();
  const privateMode =
    process.platform === "win32" || (metadata.mode & 0o077) === 0;
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1 ||
    (trust === "user" && (!owned || !privateMode))
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration file is unsafe.",
    );
  }
  if (metadata.size > configurationPolicy.maximumFileBytes) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration file exceeds its byte limit.",
    );
  }
};

const validateStablePath = async (
  handle: FileHandle,
  filePath: string,
  metadata: Stats,
): Promise<void> => {
  const [canonicalPath, current] = await Promise.all([
    realpath(filePath),
    lstat(filePath),
  ]);
  const afterRead = await handle.stat();
  if (
    canonicalPath !== filePath ||
    !sameConfigurationFileSnapshot(metadata, current) ||
    !sameConfigurationFileSnapshot(metadata, afterRead)
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration path changed or contains a symbolic link.",
    );
  }
};

const readFromHandle = async (
  handle: FileHandle,
  input: ReadConfigurationFileInput,
): Promise<ReadConfigurationFileResult> => {
  const metadata = await handle.stat();
  validateFileMetadata(metadata, input.trust);
  const contents = await readConfigurationFileHandle(
    handle,
    configurationPolicy.maximumFileBytes,
  );
  await validateStablePath(handle, input.filePath, metadata);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration file is not valid UTF-8.",
    );
  }
  return {
    bytes: contents.byteLength,
    digest: createHash("sha256").update(contents).digest("hex"),
    path: input.filePath,
    text,
  };
};

const openConfigurationFile = async (
  input: ReadConfigurationFileInput,
): Promise<FileHandle | undefined> => {
  try {
    return await open(input.filePath, openReadFlags);
  } catch (error) {
    if (input.optional && isMissing(error)) return;
    throw error;
  }
};

export const readConfigurationFile = async (
  input: ReadConfigurationFileInput,
): Promise<ReadConfigurationFileResult | undefined> => {
  validateConfigurationPath(input.path);
  validateConfigurationPath(input.filePath);
  if (!pathIsInside(input.path, input.filePath)) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration path escapes its root.",
    );
  }
  const handle = await openConfigurationFile(input);
  if (handle === undefined) return;
  try {
    return await readFromHandle(handle, input);
  } finally {
    await handle.close();
  }
};

const validateRoot = async (
  path: string,
  trust: ConfigurationRoot["trust"],
): Promise<ConfigurationRoot> => {
  validateConfigurationPath(path);
  const absolute = resolve(path);
  const [metadata, canonical] = await Promise.all([
    lstat(absolute),
    realpath(absolute),
  ]);
  validateConfigurationPath(canonical);
  const owned =
    typeof process.getuid !== "function" || metadata.uid === process.getuid();
  const privateMode =
    process.platform === "win32" || (metadata.mode & 0o077) === 0;
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (trust === "user" && (!owned || !privateMode))
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration root is unsafe.",
    );
  }
  return { path: canonical, trust };
};

const validateRootBeforePermissionChange = (
  metadata: Stats,
  trust: ConfigurationRoot["trust"],
): void => {
  const owned =
    typeof process.getuid !== "function" || metadata.uid === process.getuid();
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (trust === "user" && !owned)
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration root is unsafe.",
    );
  }
};

type NormalizedDirectory = {
  readonly current: Stats;
  readonly opened: Stats;
};

const verifyNormalizedDirectory = (directory: NormalizedDirectory): void => {
  if (
    !sameConfigurationFile(directory.opened, directory.current) ||
    (directory.opened.mode & 0o077) !== 0
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration root changed while permissions were prepared.",
    );
  }
};

const normalizePrivateDirectory = async (
  path: string,
  trust: ConfigurationRoot["trust"],
): Promise<void> => {
  if (process.platform === "win32") {
    validateRootBeforePermissionChange(await lstat(path), trust);
    return;
  }
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const initial = await handle.stat();
    validateRootBeforePermissionChange(initial, trust);
    if ((initial.mode & 0o077) !== 0) await handle.chmod(0o700);
    const [opened, current] = await Promise.all([handle.stat(), lstat(path)]);
    verifyNormalizedDirectory({ current, opened });
  } finally {
    await handle.close();
  }
};

export const prepareUserConfigurationRoot = async (
  path: string,
): Promise<ConfigurationRoot> => {
  validateConfigurationPath(path);
  const absolute = resolve(path);
  try {
    await mkdir(absolute, { mode: 0o700 });
  } catch (error) {
    if (!isNodeErrorCode(error, "EEXIST")) throw error;
  }
  await normalizePrivateDirectory(absolute, "user");
  return validateRoot(absolute, "user");
};

export const preparePrivateConfigurationDirectory = async (
  root: ConfigurationRoot,
  path: string,
): Promise<ConfigurationRoot> => {
  validateConfigurationPath(path);
  const absolute = resolve(path);
  if (!pathIsInside(root.path, absolute)) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration directory escapes its root.",
    );
  }
  try {
    await mkdir(absolute, { mode: 0o700 });
  } catch (error) {
    if (!isNodeErrorCode(error, "EEXIST")) throw error;
  }
  await normalizePrivateDirectory(absolute, "user");
  const prepared = await validateRoot(absolute, "user");
  if (!pathIsInside(root.path, prepared.path)) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration directory escapes its root.",
    );
  }
  return prepared;
};

const existingRoot = async (
  path: string,
  trust: ConfigurationRoot["trust"],
): Promise<ConfigurationRoot | undefined> => {
  try {
    return await validateRoot(path, trust);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
};

export const discoverUserConfigurationRoot = async (
  canonicalRoot: string,
  aliases: readonly string[],
): Promise<ConfigurationRoot | undefined> => {
  if (aliases.length > configurationPolicy.maximumDiscoveryAliases) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "Too many Maia configuration discovery aliases were supplied.",
    );
  }
  const canonical = await existingRoot(canonicalRoot, "user");
  if (canonical !== undefined) return canonical;
  const discovered = await Promise.all(
    aliases.map((path) => existingRoot(path, "user")),
  );
  const candidates = discovered.filter(
    (root): root is ConfigurationRoot => root !== undefined,
  );
  if (candidates.length > 1) {
    throw makeNodeRuntimeError(
      "configuration_ambiguous",
      "Multiple Maia configuration discovery aliases exist.",
    );
  }
  return candidates[0];
};

export const discoverProjectConfigurationRoot = async (
  projectRoot: string,
): Promise<ConfigurationRoot | undefined> => {
  validateConfigurationPath(projectRoot);
  const canonicalProject = await realpath(resolve(projectRoot));
  validateConfigurationPath(canonicalProject);
  const metadata = await lstat(canonicalProject);
  if (!metadata.isDirectory()) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The registered Maia project root is not a directory.",
    );
  }
  return existingRoot(resolve(canonicalProject, ".maia"), "project");
};
