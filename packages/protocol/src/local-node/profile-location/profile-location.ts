import { createHash } from "node:crypto";
import { homedir, tmpdir, userInfo } from "node:os";
import { posix, win32 } from "node:path";

const MAX_IDENTITY_LENGTH = 256;
const MAX_PATH_LENGTH = 4096;
const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const pathForPlatform = (platform: NodeJS.Platform) =>
  platform === "win32" ? win32 : posix;

export const LOCAL_NODE_MAX_PROFILE_LENGTH = 64;

export type LocalNodeProfileLocation = {
  readonly connectionDescriptorPath: string;
  readonly controlEndpointAddress: string;
  readonly credentialPath: string;
  readonly endpointAddress: string;
  readonly lockPath: string;
  readonly profile: string;
  readonly profileHash: string;
  readonly runtimeDirectory: string;
  readonly runtimeRoot: string;
  readonly transport: "unix" | "windows-pipe";
};

export type LocalNodeProfileLocationInput = {
  readonly effectiveUserIdentity: string;
  readonly localApplicationData?: string;
  readonly platform: NodeJS.Platform;
  readonly profile: string;
  readonly runtimeRootOverride?: string;
  readonly systemTemporaryDirectory: string;
  readonly xdgRuntimeDirectory?: string;
};

export type CurrentLocalNodeProfileLocationInput = {
  readonly profile: string;
  readonly runtimeRootOverride?: string;
};

const validateBoundedString = (
  value: string,
  maximumLength: number,
  label: string,
): void => {
  if (value.length === 0 || value.length > maximumLength) {
    throw new TypeError(`${label} is invalid.`);
  }
};

const validateInput = (input: LocalNodeProfileLocationInput): void => {
  const path = pathForPlatform(input.platform);
  validateBoundedString(
    input.effectiveUserIdentity,
    MAX_IDENTITY_LENGTH,
    "The effective user identity",
  );
  validateBoundedString(
    input.systemTemporaryDirectory,
    MAX_PATH_LENGTH,
    "The system temporary directory",
  );
  if (
    input.profile.length > LOCAL_NODE_MAX_PROFILE_LENGTH ||
    !PROFILE_PATTERN.test(input.profile)
  ) {
    throw new TypeError("The Maia profile name is invalid.");
  }
  if (
    input.runtimeRootOverride !== undefined &&
    (!path.isAbsolute(input.runtimeRootOverride) ||
      input.runtimeRootOverride.length > MAX_PATH_LENGTH)
  ) {
    throw new TypeError("The Maia runtime root override is invalid.");
  }
};

const profileHash = (identity: string, profile: string): string =>
  createHash("sha256")
    .update(`${identity}:${profile}`)
    .digest("hex")
    .slice(0, 16);

export type LocalNodeControlEndpointInput = {
  readonly endpointAddress: string;
  readonly runtimeDirectory: string;
  readonly transport: "unix" | "windows-pipe";
};

export const resolveLocalNodeControlEndpointAddress = (
  input: LocalNodeControlEndpointInput,
): string =>
  input.transport === "windows-pipe"
    ? `${input.endpointAddress}-control`
    : posix.join(input.runtimeDirectory, "control.sock");

const windowsRuntimeRoot = (input: LocalNodeProfileLocationInput): string => {
  const path = pathForPlatform(input.platform);
  const root = input.localApplicationData;
  if (
    root === undefined ||
    !path.isAbsolute(root) ||
    root.length > MAX_PATH_LENGTH
  ) {
    throw new TypeError("LOCALAPPDATA must be an absolute bounded path.");
  }
  return path.join(root, "Maia", "runtime");
};

const defaultRuntimeRoot = (input: LocalNodeProfileLocationInput): string => {
  const path = pathForPlatform(input.platform);
  if (input.platform === "win32") return windowsRuntimeRoot(input);
  if (
    input.platform === "linux" &&
    input.xdgRuntimeDirectory !== undefined &&
    path.isAbsolute(input.xdgRuntimeDirectory) &&
    input.xdgRuntimeDirectory.length <= MAX_PATH_LENGTH
  ) {
    return path.join(input.xdgRuntimeDirectory, "maia");
  }
  return path.join(
    input.systemTemporaryDirectory,
    `maia-${input.effectiveUserIdentity}`,
  );
};

export const resolveLocalNodeProfileLocation = (
  input: LocalNodeProfileLocationInput,
): LocalNodeProfileLocation => {
  validateInput(input);
  const path = pathForPlatform(input.platform);
  const hash = profileHash(input.effectiveUserIdentity, input.profile);
  const runtimeRoot = input.runtimeRootOverride ?? defaultRuntimeRoot(input);
  const runtimeDirectory = path.join(runtimeRoot, hash);
  const isWindows = input.platform === "win32";
  const transport = isWindows ? "windows-pipe" : "unix";
  const endpointAddress = isWindows
    ? `\\\\.\\pipe\\maia-${hash}`
    : path.join(runtimeDirectory, "node.sock");
  return {
    connectionDescriptorPath: path.join(runtimeDirectory, "connection.json"),
    controlEndpointAddress: resolveLocalNodeControlEndpointAddress({
      endpointAddress,
      runtimeDirectory,
      transport,
    }),
    credentialPath: path.join(runtimeDirectory, "auth.token"),
    endpointAddress,
    lockPath: path.join(runtimeDirectory, "instance.lock"),
    profile: input.profile,
    profileHash: hash,
    runtimeDirectory,
    runtimeRoot,
    transport,
  };
};

const effectiveUserIdentity = (): string =>
  typeof process.getuid === "function"
    ? String(process.getuid())
    : userInfo().username;

export const resolveCurrentLocalNodeProfileLocation = (
  input: CurrentLocalNodeProfileLocationInput,
): LocalNodeProfileLocation =>
  resolveLocalNodeProfileLocation({
    effectiveUserIdentity: effectiveUserIdentity(),
    localApplicationData: process.env.LOCALAPPDATA,
    platform: process.platform,
    profile: input.profile,
    ...(input.runtimeRootOverride === undefined
      ? {}
      : { runtimeRootOverride: input.runtimeRootOverride }),
    systemTemporaryDirectory: tmpdir(),
    xdgRuntimeDirectory: process.env.XDG_RUNTIME_DIR,
  });

/**
 * The platform folder that holds one state folder per profile, named by its
 * hash, when no `runtime.root` keeps the profile's files together. The
 * caller reads `XDG_STATE_HOME`; neither macOS nor Windows uses it.
 */
export const currentLocalNodeStateRoot = (
  xdgStateDirectory: string | undefined,
): string => {
  const path = pathForPlatform(process.platform);
  if (process.platform === "win32") {
    const { runtimeRoot } = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
    });
    return path.join(runtimeRoot, "..", "state");
  }
  if (process.platform === "darwin") {
    return path.join(
      homedir(),
      "Library",
      "Application Support",
      "Maia",
      "state",
    );
  }
  const stateRoot =
    xdgStateDirectory !== undefined && path.isAbsolute(xdgStateDirectory)
      ? xdgStateDirectory
      : path.join(homedir(), ".local", "state");
  return path.join(stateRoot, "maia", "state");
};
