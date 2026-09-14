import { isAbsolute } from "node:path";

import type { RuntimeProbeResult } from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract.js";

import { makeCodexProbe } from "./probe.js";
import type { CodexCommand } from "./transport.js";

export type CodexRuntimeProbeService = {
  readonly probe: (
    commandId: string,
    maiaVersion: string,
    workingDirectory: string,
  ) => Effect.Effect<RuntimeProbeResult, NodeRuntimeError>;
};

const MAX_TEST_DRIVER_PATH_BYTES = 4096;
const MAX_TEST_MCP_SERVERS = 16;
const TEST_MCP_SERVER_NAME_PATTERN = /^[0-9A-Za-z_-]{1,64}$/u;
const TEST_CODEX_CONTAINMENT_PREFIX_ARGUMENTS = [
  "--disable",
  "shell_snapshot",
] as const;

const testCodexExecutable = (): string | undefined =>
  process.env.MAIA_NODE_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_CODEX_EXECUTABLE
    : undefined;

const testCodexPrefixArguments = (): readonly string[] => {
  const raw = process.env.MAIA_NODE_TEST_CODEX_DISABLED_MCP_SERVERS;
  if (process.env.MAIA_NODE_TEST_MODE !== "1") return [];
  if (raw === undefined) return TEST_CODEX_CONTAINMENT_PREFIX_ARGUMENTS;
  const names = raw.split(",");
  if (
    names.length === 0 ||
    names.length > MAX_TEST_MCP_SERVERS ||
    new Set(names).size !== names.length ||
    names.some((name) => !TEST_MCP_SERVER_NAME_PATTERN.test(name))
  ) {
    throw makeNodeRuntimeError(
      "internal_error",
      "The disabled Codex test MCP server set is invalid.",
    );
  }
  return [
    ...TEST_CODEX_CONTAINMENT_PREFIX_ARGUMENTS,
    ...names.flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]),
  ];
};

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
  testCleanupBarrier: process.env.MAIA_NODE_TEST_CODEX_CLEANUP_BARRIER === "1",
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
      testCodexPrefixArguments(),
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
  ...(command.testCleanupBarrier === undefined
    ? {}
    : { testCleanupBarrier: command.testCleanupBarrier }),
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
