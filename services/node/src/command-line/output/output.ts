import type { ProtocolError } from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";

import {
  formatHumanHelp,
  type NodeHelpResult,
  type NodeVersionResult,
} from "../help/index.js";
import {
  formatRelease,
  type NodeReleaseResult,
} from "../release-command/index.js";
import {
  formatStateCheck,
  type NodeStateCheckResult,
} from "../state-check/index.js";

export const EXIT_SOFTWARE = 70;
export const EXIT_TEMPORARY_FAILURE = 75;
const EXIT_USAGE = 64;

export type NodeCliIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type NodeCliSuccessResult =
  NodeHelpResult | NodeReleaseResult | NodeStateCheckResult | NodeVersionResult;

export type NodeCliSuccessOutput = {
  readonly ok: true;
  readonly result: NodeCliSuccessResult;
};

export type NodeCliErrorOutput = {
  readonly error: ProtocolError;
  readonly ok: false;
};

const formatHuman = (result: NodeCliSuccessResult): string => {
  if (result.command === "help") return formatHumanHelp(result);
  if (result.command === "state.check") return formatStateCheck(result);
  if (result.command === "version") return `${result.version}\n`;
  return formatRelease(result);
};

export const writeSuccess = (
  result: NodeCliSuccessResult,
  json: boolean,
  io: NodeCliIo,
): void => {
  if (json) {
    io.stdout(`${JSON.stringify({ ok: true, result })}\n`);
    return;
  }
  io.stdout(formatHuman(result));
};

/** The longest message a protocol error holds (`protocolErrorSchema`). */
const MAX_ERROR_MESSAGE = 1024;

/**
 * The error with a message the protocol error schema accepts: the code for
 * an empty one, and a longer one cut to its first characters with `...`,
 * never between the two halves of a surrogate pair. A reader that decodes
 * the line, such as `maia node start` reading `--error-file`, drops an
 * error the schema refuses.
 */
const withValidMessage = (error: ProtocolError): ProtocolError => {
  const message = error.message === "" ? error.code : error.message;
  if (message.length <= MAX_ERROR_MESSAGE) return { ...error, message };
  const kept = message
    .slice(0, MAX_ERROR_MESSAGE - 3)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return { ...error, message: `${kept}...` };
};

export const errorLine = (error: ProtocolError): string =>
  `${JSON.stringify({ error: withValidMessage(error), ok: false })}\n`;

export const writeError = (
  error: ProtocolError,
  json: boolean,
  io: NodeCliIo,
): void => {
  if (json) {
    io.stderr(errorLine(error));
    return;
  }
  io.stderr(`maia-node: ${error.message}\nRun 'maia-node --help' for usage.\n`);
};

type ErrorReport = {
  readonly error: ProtocolError;
  readonly exitCode?: number;
  readonly io: NodeCliIo;
  readonly json: boolean;
};

export const reportError = (report: ErrorReport): number => {
  writeError(report.error, report.json, report.io);
  return report.exitCode ?? EXIT_USAGE;
};

/**
 * Opens the file `--error-file` names before the start, new and readable by
 * its owner alone, so a failure much later writes to the file its caller
 * made the folder for, even once that caller removed it. None without the
 * option or when the file cannot exist: the start goes on and reports on
 * stderr.
 */
export const openErrorFile = (path: string | undefined) =>
  path === undefined
    ? Effect.succeedNone
    : Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        return yield* fileSystem.open(path, {
          flag: "wx",
          mode: 0o600,
          noFollow: true,
        });
      }).pipe(Effect.option);

export const writeErrorFile = (
  file: Option.Option<FileSystem.File>,
  error: ProtocolError,
) =>
  Option.match(file, {
    onNone: () => Effect.void,
    onSome: (open) =>
      open
        .writeAll(new TextEncoder().encode(errorLine(error)))
        .pipe(Effect.ignore),
  });
