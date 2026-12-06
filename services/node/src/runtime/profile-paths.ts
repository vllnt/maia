import { chmod, lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES } from "@maiaos/protocol";
import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import { Context, Effect, Layer } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "./errors/index.js";

export type ProfilePathsInput = {
  readonly profile: string;
  /** `runtime.root` of config.toml: every file of the profile under `<root>/<hash>/`. */
  readonly runtimeRootOverride?: string;
};

export type ResolvedProfilePaths = {
  readonly connectionDescriptorPath: string;
  readonly credentialPath: string;
  readonly databasePath: string;
  readonly endpointAddress: string;
  readonly lockPath: string;
  readonly observabilityPath: string;
  readonly profile: string;
  readonly runtimeDirectory: string;
  readonly stateDirectory: string;
  readonly transport: "unix" | "windows-pipe";
};

const ensurePrivateDirectory = async (path: string): Promise<void> => {
  await mkdir(path, { mode: 0o700, recursive: true });
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The local runtime path is not a private directory.",
    );
  }
  if (
    typeof process.getuid === "function" &&
    metadata.uid !== process.getuid()
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The local runtime directory belongs to another user.",
    );
  }
  if (process.platform !== "win32") await chmod(path, 0o700);
};

const currentRuntimeRoot = (): string =>
  resolveCurrentLocalNodeProfileLocation({ profile: "default" }).runtimeRoot;

const defaultObservabilityRoot = (): string => {
  if (process.platform === "win32") {
    return join(currentRuntimeRoot(), "..", "observability");
  }
  if (process.platform === "darwin") {
    return join(
      homedir(),
      "Library",
      "Application Support",
      "Maia",
      "observability",
    );
  }
  const xdgStateDirectory = process.env.XDG_STATE_HOME;
  const stateRoot =
    xdgStateDirectory !== undefined && isAbsolute(xdgStateDirectory)
      ? xdgStateDirectory
      : join(homedir(), ".local", "state");
  return join(stateRoot, "maia", "observability");
};

const defaultStateRoot = (): string => {
  if (process.platform === "win32") {
    return join(currentRuntimeRoot(), "..", "state");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Maia", "state");
  }
  const xdgStateDirectory = process.env.XDG_STATE_HOME;
  const stateRoot =
    xdgStateDirectory !== undefined && isAbsolute(xdgStateDirectory)
      ? xdgStateDirectory
      : join(homedir(), ".local", "state");
  return join(stateRoot, "maia", "state");
};

const databaseFileName = "maia.sqlite";

const validateSocketPath = (
  endpointAddress: string,
  input: ProfilePathsInput,
): void => {
  if (
    process.platform !== "win32" &&
    Buffer.byteLength(endpointAddress) > LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      input.runtimeRootOverride === undefined
        ? "The Maia runtime root is too long for a Unix-domain socket; set a shorter runtime.root in config.toml."
        : `runtime.root in config.toml is too long for a Unix-domain socket: the socket path must stay within ${String(LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES)} bytes.`,
    );
  }
};

const createResolvedPaths = (
  input: ProfilePathsInput,
  directories: {
    readonly observability: string;
    readonly runtime: string;
    readonly state: string;
  },
  location: LocalNodeProfileLocation,
): ResolvedProfilePaths => {
  return {
    connectionDescriptorPath: location.connectionDescriptorPath,
    credentialPath: location.credentialPath,
    databasePath: join(directories.state, databaseFileName),
    endpointAddress: location.endpointAddress,
    lockPath: location.lockPath,
    observabilityPath: join(directories.observability, "events.ndjson"),
    profile: input.profile,
    runtimeDirectory: directories.runtime,
    stateDirectory: directories.state,
    transport: location.transport,
  };
};

const resolvePersistentDirectories = async (): Promise<{
  readonly observability: string;
  readonly state: string;
}> => {
  const observabilityRoot = defaultObservabilityRoot();
  await ensurePrivateDirectory(observabilityRoot);
  const stateRoot = defaultStateRoot();
  await ensurePrivateDirectory(stateRoot);
  return { observability: observabilityRoot, state: stateRoot };
};

const resolveDefaultPaths = async (
  input: ProfilePathsInput,
  location: LocalNodeProfileLocation,
): Promise<ResolvedProfilePaths> => {
  const persistent = await resolvePersistentDirectories();
  const observabilityDirectory = join(
    persistent.observability,
    location.profileHash,
  );
  await ensurePrivateDirectory(observabilityDirectory);
  const stateDirectory = join(persistent.state, location.profileHash);
  await ensurePrivateDirectory(stateDirectory);
  return createResolvedPaths(
    input,
    {
      observability: observabilityDirectory,
      runtime: location.runtimeDirectory,
      state: stateDirectory,
    },
    location,
  );
};

const resolvePaths = async (
  input: ProfilePathsInput,
): Promise<ResolvedProfilePaths> => {
  const location = resolveCurrentLocalNodeProfileLocation(input);
  validateSocketPath(location.endpointAddress, input);
  validateSocketPath(location.controlEndpointAddress, input);
  await ensurePrivateDirectory(location.runtimeRoot);
  await ensurePrivateDirectory(location.runtimeDirectory);
  if (input.runtimeRootOverride !== undefined) {
    return createResolvedPaths(
      input,
      {
        observability: location.runtimeDirectory,
        runtime: location.runtimeDirectory,
        state: location.runtimeDirectory,
      },
      location,
    );
  }
  return resolveDefaultPaths(input, location);
};

const resolve = Effect.fn("ProfilePaths.resolve")(function* (
  input: ProfilePathsInput,
): Effect.fn.Return<ResolvedProfilePaths, NodeRuntimeError> {
  return yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "path_invalid",
        "Could not prepare the local runtime directory.",
      ),
    try: () => resolvePaths(input),
  });
});

/**
 * The path `resolve` gives `databasePath`, computed without creating any
 * directory, for offline readers that must not leave anything behind.
 */
const locateDatabase = Effect.fn("ProfilePaths.locateDatabase")(function* (
  input: ProfilePathsInput,
): Effect.fn.Return<string, NodeRuntimeError> {
  return yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "path_invalid",
        "Could not locate the local runtime state.",
      ),
    try: () => {
      const location = resolveCurrentLocalNodeProfileLocation(input);
      const stateDirectory =
        input.runtimeRootOverride === undefined
          ? join(defaultStateRoot(), location.profileHash)
          : location.runtimeDirectory;
      return join(stateDirectory, databaseFileName);
    },
  });
});

export class ProfilePaths extends Context.Service<
  ProfilePaths,
  {
    readonly locateDatabase: typeof locateDatabase;
    readonly resolve: typeof resolve;
  }
>()("@maiaos/node/runtime/ProfilePaths") {
  static readonly layer = Layer.succeed(
    ProfilePaths,
    ProfilePaths.of({ locateDatabase, resolve }),
  );
}
