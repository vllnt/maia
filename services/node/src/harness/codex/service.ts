import { isAbsolute } from "node:path";

import type { RuntimeProbeResult } from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";

import { makeCodexProbe } from "./probe.js";
import type { CodexCommand } from "./transport/index.js";

export type CodexRuntimeProbeService = {
  readonly probe: (
    commandId: string,
    maiaVersion: string,
    workingDirectory: string,
  ) => Effect.Effect<RuntimeProbeResult, NodeRuntimeError>;
};

const MAX_TEST_DRIVER_PATH_BYTES = 4096;
const TEST_CODEX_CONTAINMENT_PREFIX_ARGUMENTS = [
  "--disable",
  "shell_snapshot",
] as const;

const testCodexExecutable = (): string | undefined =>
  process.env.MAIA_NODE_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_CODEX_EXECUTABLE
    : undefined;

type RuntimeProbeInput = {
  readonly commandId: string;
  readonly maiaVersion: string;
  readonly workingDirectory: string;
};

const defaultCodexCommand = (workingDirectory: string): CodexCommand => ({
  executable: "codex",
  prefixArguments: [],
  workingDirectory,
});

const requireTestPath = (path: string, label: string): void => {
  if (
    isAbsolute(path) &&
    Buffer.byteLength(path, "utf8") <= MAX_TEST_DRIVER_PATH_BYTES
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "internal_error",
    `The Codex runtime test ${label} is invalid.`,
  );
};

const testCodexCommand = (
  executable: string,
  prefixArguments: readonly string[],
  workingDirectory: string,
): CodexCommand => ({
  executable,
  prefixArguments,
  workingDirectory,
});

const resolveCodexCommand = (workingDirectory: string): CodexCommand => {
  const driver = process.env.MAIA_NODE_TEST_CODEX_DRIVER;
  const executable = testCodexExecutable();
  if (process.env.MAIA_NODE_TEST_MODE !== "1") {
    return defaultCodexCommand(workingDirectory);
  }
  if (driver !== undefined && executable !== undefined) {
    throw makeNodeRuntimeError(
      "internal_error",
      "The Codex runtime test target is ambiguous.",
    );
  }
  if (executable !== undefined) {
    requireTestPath(executable, "executable");
    return testCodexCommand(
      executable,
      TEST_CODEX_CONTAINMENT_PREFIX_ARGUMENTS,
      workingDirectory,
    );
  }
  if (driver === undefined) {
    return defaultCodexCommand(workingDirectory);
  }
  requireTestPath(driver, "driver");
  return testCodexCommand(process.execPath, [driver], workingDirectory);
};

const codexProbeOptions = (
  input: RuntimeProbeInput,
  command: CodexCommand,
) => ({
  commandId: input.commandId,
  executable: command.executable,
  prefixArguments: command.prefixArguments,
  testAllowUnsupportedPlatform:
    process.env.MAIA_NODE_TEST_MODE === "1" &&
    process.env.MAIA_NODE_TEST_CODEX_DRIVER !== undefined,
  version: input.maiaVersion,
  workingDirectory: input.workingDirectory,
});

const probe = (
  manager: ProcessResourceManagerService,
  input: RuntimeProbeInput,
): Effect.Effect<RuntimeProbeResult, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      error instanceof NodeRuntimeError
        ? error
        : makeNodeRuntimeError(
            "internal_error",
            "The Codex runtime command is invalid.",
          ),
    try: () => resolveCodexCommand(input.workingDirectory),
  }).pipe(
    Effect.flatMap((command) =>
      makeCodexProbe(manager, codexProbeOptions(input, command)),
    ),
  );

export const makeCodexRuntimeProbeServiceForManager = (
  manager: ProcessResourceManagerService,
): CodexRuntimeProbeService => ({
  probe: (commandId, maiaVersion, workingDirectory) =>
    probe(manager, { commandId, maiaVersion, workingDirectory }),
});
