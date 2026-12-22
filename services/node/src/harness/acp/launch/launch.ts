import { isAbsolute, join, posix } from "node:path";

import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { processResourcePolicy } from "../../../runtime/process/resource/contract/index.js";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/index.js";
import type { AcpEntry } from "../../acp-entry/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import { executorSessionMemoryBytes } from "../../host-authority/index.js";

/**
 * The Node variables an ACP CLI keeps: what finds its binary and its own
 * sign-in (the home folder, the user and the desktop session's keyring). No
 * other variable reaches it, so no Maia secret does.
 */
const INHERITED = [
  "DBUS_SESSION_BUS_ADDRESS",
  "HOME",
  "LOGNAME",
  "PATH",
  "USER",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
] as const;

/** The memory cap comes from the Session's authority. */
const limits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumProcessCount: 64,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

const streamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

/** The Session's private temporary folder under the Node's private root. */
export const acpTemporaryFolder = (
  entry: Pick<AcpEntry, "id">,
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    entry.id,
    activation.sessionId,
    "tmp",
  );

/** Creates the Session's private temporary folder, readable by the Node's user alone. */
export const prepareAcpTemporaryFolder = (
  fileSystem: FileSystem.FileSystem,
  path: string,
): Effect.Effect<void, NodeRuntimeError> =>
  fileSystem.makeDirectory(path, { mode: 0o700, recursive: true }).pipe(
    Effect.andThen(fileSystem.chmod(path, 0o700)),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "path_invalid",
        "The ACP executor's private temporary folder could not be prepared.",
      ),
    ),
  );

const launchEnvironment = (
  base: Readonly<NodeJS.ProcessEnv>,
  temporary: string,
): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    INHERITED.flatMap((name) => {
      const value = base[name];
      return value === undefined ? [] : [[name, value]];
    }),
  ),
  ["LANG"]: "C.UTF-8",
  ["TMPDIR"]: temporary,
});

const HOME_DENIALS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".netrc",
  ".config/gh",
] as const;

const cleanDenial = (path: string) => {
  const c =
    isAbsolute(path) && !/[\0\n]/u.test(path)
      ? posix.normalize(path).replace(/\/+$/u, "")
      : "";
  return c === "" || c === "/" ? [] : [c];
};

/**
 * Deduplicated read denials for an ACP read Session (F5): Landlock enforces
 * them on Linux, the Seatbelt profile on macOS (ACP-2).
 */
export const acpReadDenials = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "runtimeDirectory"
  >,
  base: Readonly<NodeJS.ProcessEnv>,
  extra: readonly string[] = [],
): readonly string[] => {
  const [home] = base.HOME === undefined ? [] : cleanDenial(base.HOME);
  const paths = [
    ...extra,
    activation.runtimeDirectory,
    join(activation.nodePrivateRoot, "maia.sqlite"),
    ...(home === undefined ? [] : HOME_DENIALS.map((d) => join(home, d))),
  ];
  return [...new Set(paths.flatMap(cleanDenial))];
};

/** The approved executable started as the entry's ACP server, under the entry's owner kind. */
export const acpLaunchRequest = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly entry: AcpEntry;
  readonly executable: string;
  readonly readDenials?: readonly string[];
  readonly temporary: string;
}): ProcessResourceLaunchRequest => ({
  arguments_: input.entry.serverArguments,
  environment: launchEnvironment(input.base, input.temporary),
  executable: input.executable,
  limits: {
    ...limits,
    maximumMemoryBytes: executorSessionMemoryBytes(input.activation),
  },
  owner: {
    commandId: input.activation.commandId,
    kind: input.entry.ownerKind,
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  readDenials: acpReadDenials(input.activation, input.base, input.readDenials),
  standardInput: "pipe",
  streamLimits,
  workingDirectory: input.activation.workingDirectory,
});
