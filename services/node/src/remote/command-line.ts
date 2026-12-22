import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Effect, type FileSystem, Layer, Logger, type Stdio } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { serveBridge } from "./bridge/index.js";
import { remoteCommandFor } from "./command/index.js";
import { jsonLine } from "./host/index.js";
import type { ReleaseDefault } from "./install/index.js";
import {
  installReply,
  probeReply,
  type RemoteCliIo,
  rollbackReply,
  switchReply,
  uninstallReply,
  updateReply,
  writeFailure,
  writeReply,
} from "./output.js";
import type { RemoteCommandLine } from "./parse.js";
import { INSTALL_CONTRACT } from "./update/index.js";
export {
  parseRemoteCommandLine,
  REMOTE_USAGE,
  type RemoteCommandLine,
} from "./parse.js";

const EXIT_SOFTWARE = 70;

export type RemotePlatform =
  ChildProcessSpawner | FileSystem.FileSystem | Stdio.Stdio;

export const remotePlatformLayer: Layer.Layer<RemotePlatform> = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeStdio.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type TargetCommand = Exclude<
  RemoteCommandLine,
  { command: "bridge" | "pause" | "resume" | "update" }
>;

/** Where one command writes, and what names the release of an install that names none. */
type RemoteRun = {
  readonly io: RemoteCliIo;
  readonly release: ReleaseDefault;
};

const replyFor = (command: TargetCommand, fallback: ReleaseDefault) => {
  switch (command.command) {
    case "install":
      return installReply(command, fallback);

    case "probe":
      return probeReply(command);

    case "rollback":
      return rollbackReply(command);

    case "uninstall":
      return uninstallReply(command);
  }
};

/**
 * In the install contract the first stdout line names the contract before the
 * install reads the host; the answer, success or failure, follows it as one
 * JSON line, and the step log stays on stderr.
 */
const streamsOf = (command: TargetCommand, io: RemoteCliIo) => {
  const contract =
    command.command === "install" && command.contract !== undefined;
  return {
    announce: contract
      ? Effect.sync(() => {
          io.stdout(jsonLine({ contract: INSTALL_CONTRACT }));
        })
      : Effect.void,
    failures: contract ? { ...io, stderr: io.stdout } : io,
    json: contract || command.json,
  };
};

const runTarget = (
  command: TargetCommand,
  { io, release }: RemoteRun,
): Effect.Effect<
  number,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> => {
  const { announce, failures, json } = streamsOf(command, io);
  return announce.pipe(
    Effect.andThen(replyFor(command, release)),
    Effect.provide(remoteCommandFor(command.host)),
    Effect.map((reply) => writeReply(io, json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(failures, json, error)),
    ),
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        io.stderr(
          `maia-node: The remote command failed unexpectedly: ${defect instanceof Error ? defect.message : "unknown defect"}\n`,
        );
        return EXIT_SOFTWARE;
      }),
    ),
  );
};

const runSwitch = (
  command: Extract<RemoteCommandLine, { command: "pause" | "resume" }>,
  io: RemoteCliIo,
): Effect.Effect<number, never, FileSystem.FileSystem> =>
  switchReply(command).pipe(
    Effect.map((reply) => writeReply(io, command.json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(io, command.json, error)),
    ),
  );

const runUpdateCommand = (
  command: Extract<RemoteCommandLine, { command: "update" }>,
  io: RemoteCliIo,
): Effect.Effect<number, never, ChildProcessSpawner | FileSystem.FileSystem> =>
  updateReply(command).pipe(
    Effect.map((reply) => writeReply(io, command.json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(io, command.json, error)),
    ),
  );

/**
 * Where log lines go. Text mode writes one `<UTC time> <message>` line to
 * stderr, which is the updater's journal. `--json` mode keeps stderr for the
 * failure JSON, so it replaces Effect's default logger with none.
 */
export const logsFor = (json: boolean, io: RemoteCliIo) =>
  Logger.layer(
    json
      ? []
      : [
          Logger.make(({ date, message }) => {
            io.stderr(
              `${date.toISOString()} ${[message].flat().map(String).join(" ")}\n`,
            );
          }),
        ],
  );

const runOther = (
  command: Exclude<RemoteCommandLine, { command: "bridge" }>,
  run: RemoteRun,
): Effect.Effect<
  number,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> => {
  const logs = logsFor(command.json, run.io);
  if (command.command === "pause" || command.command === "resume") {
    return runSwitch(command, run.io).pipe(Effect.provide(logs));
  }
  return (
    command.command === "update"
      ? runUpdateCommand(command, run.io)
      : runTarget(command, run)
  ).pipe(Effect.provide(logs));
};

/** Runs a parsed bridge or remote command on the Node platform layer. */
export const runRemoteCommandLine = (
  command: RemoteCommandLine,
  options: {
    readonly io: RemoteCliIo;
    /** Names the release of an install that names none. */
    readonly release: ReleaseDefault;
    readonly runtimeRootOverride?: string;
    readonly version: string;
  },
): Effect.Effect<number, never, RemotePlatform> =>
  command.command === "bridge"
    ? serveBridge({
        profile: command.profile,
        ...(options.runtimeRootOverride === undefined
          ? {}
          : { runtimeRootOverride: options.runtimeRootOverride }),
        version: options.version,
      })
    : runOther(command, options);
