import type { Effect, FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand } from "../command/index.js";
import type { RootSpec } from "../host/index.js";
import type { RemoteInstallError } from "../install/index.js";

export const EXIT_OK = 0;

export const EXIT_USAGE = 64;

export const EXIT_UNAVAILABLE = 69;

export const EXIT_TEMPORARY = 75;

export const EXIT_FAILED = 70;

export type RemoteCliIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RemoteTarget = {
  readonly host: string;
  readonly json: boolean;
  readonly profile: string;
  readonly root: RootSpec;
  readonly rootText: string;
};

/** A command's exit code, its human text and its `--json` result. */
export type Reply = {
  readonly code: number;
  readonly human: string;
  readonly result: unknown;
};

export type ReplyEffect = Effect.Effect<
  Reply,
  RemoteInstallError,
  ChildProcessSpawner | FileSystem.FileSystem | RemoteCommand
>;

/**
 * Human text may quote what a remote host printed, so every control
 * character but tab and newline becomes `?` before it reaches a terminal.
 */

export const mebibytes = (bytes: number): string =>
  `${(bytes / 1_048_576).toFixed(1)} MiB`;

export const seconds = (milliseconds: number): string =>
  `${(milliseconds / 1000).toFixed(1)} s`;

export { withoutTerminalControls as printable } from "../host/index.js";
