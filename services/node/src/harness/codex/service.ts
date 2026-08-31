import { isAbsolute } from "node:path";

import type { RuntimeProbeResult } from "@maiaos/protocol";
import { Context, Layer } from "effect";
import type * as EffectTypes from "effect/Effect";
import * as Effect from "effect/Effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import { ProcessResourceManager } from "../../runtime/process/resource/service.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/admission.js";

import { isCodexProbePlatformSupported } from "./policy.js";
import { makeCodexProbe } from "./probe.js";
import type { CodexSessionSandboxMode } from "./session-protocol.js";
import {
  type CodexRunningTurnInterruptInput,
  type CodexSessionActivationInput,
  type CodexSessionScheduler,
  makeCodexSessionScheduler,
} from "./session-service.js";
import type { CodexCommand } from "./transport.js";

type ActivateSessionInput = Omit<
  CodexSessionActivationInput,
  "command" | "sandboxMode"
> & {
  readonly processWorkingDirectory: string;
};

type CodexRuntimePrivateOptions = {
  readonly admission?: SessionRuntimeAdmission;
  readonly sandboxMode?: CodexSessionSandboxMode;
};

export type CodexRuntimeInterruptInput = CodexRunningTurnInterruptInput;

export type CodexRuntimeService = {
  readonly activateSession: (
    input: ActivateSessionInput,
  ) => EffectTypes.Effect<void, NodeRuntimeError>;
  readonly probe: (
    commandId: string,
    maiaVersion: string,
    workingDirectory: string,
  ) => Effect.Effect<RuntimeProbeResult, NodeRuntimeError>;
  readonly wakeSession: (
    sessionId: string,
  ) => EffectTypes.Effect<void, NodeRuntimeError>;
};

type CodexRuntimeLiveService = CodexRuntimeService & {
  readonly interruptRunningTurn: (
    input: CodexRuntimeInterruptInput,
  ) => EffectTypes.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
};

const MAX_TEST_DRIVER_PATH_BYTES = 4096;
const MAX_TEST_MCP_SERVERS = 16;
const TEST_MCP_SERVER_NAME_PATTERN = /^[0-9A-Za-z_-]{1,64}$/u;
// Exercise the exact runtime with its avoidable setsid-based snapshot disabled;
// remaining process-group escapes must still fail the native-host gate.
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
  manager: ProcessResourceManager["Service"],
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

const sessionPlatformSupported = (): boolean =>
  isCodexProbePlatformSupported(process.platform) ||
  (process.env.MAIA_NODE_TEST_MODE === "1" &&
    (process.env.MAIA_NODE_TEST_CODEX_DRIVER !== undefined ||
      testCodexExecutable() !== undefined));

const resolveSessionCommand = (input: ActivateSessionInput) =>
  Effect.try({
    catch: (error) =>
      error instanceof NodeRuntimeError
        ? error
        : makeNodeRuntimeError(
            "internal_error",
            "The Codex runtime command is invalid.",
          ),
    try: () => resolveCodexCommand(input.processWorkingDirectory),
  });

const activateSession = (
  scheduler: CodexSessionScheduler,
  input: ActivateSessionInput,
  options: CodexRuntimePrivateOptions,
): EffectTypes.Effect<void, NodeRuntimeError> => {
  if (!sessionPlatformSupported()) {
    return Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "Codex sessions are not supported on this platform.",
      ),
    );
  }
  return resolveSessionCommand(input).pipe(
    Effect.flatMap((command) =>
      scheduler.schedule({
        ...input,
        command,
        ...(options.sandboxMode === undefined
          ? {}
          : { sandboxMode: options.sandboxMode }),
      }),
    ),
  );
};

const interruptRunningTurn = Effect.fn("CodexRuntime.interruptRunningTurn")(
  function* (
    scheduler: CodexSessionScheduler,
    input: CodexRuntimeInterruptInput,
  ): Effect.fn.Return<{ readonly acknowledged: true }, NodeRuntimeError> {
    return yield* scheduler.interruptRunningTurn(input);
  },
);

export const makeCodexRuntimeServiceForManager = Effect.fnUntraced(function* (
  manager: ProcessResourceManager["Service"],
  options: CodexRuntimePrivateOptions = {},
) {
  const scheduler = yield* makeCodexSessionScheduler({
    manager,
    ...(options.admission === undefined
      ? {}
      : { admission: options.admission }),
  });
  return {
    activateSession: (input: ActivateSessionInput) =>
      activateSession(scheduler, input, options),
    interruptRunningTurn: (input: CodexRuntimeInterruptInput) =>
      interruptRunningTurn(scheduler, input),
    probe: (commandId: string, maiaVersion: string, workingDirectory: string) =>
      probe(manager, { commandId, maiaVersion, workingDirectory }),
    wakeSession: scheduler.wake,
  };
});

const makeCodexRuntimeService = Effect.gen(function* () {
  const manager = yield* ProcessResourceManager;
  const service = yield* makeCodexRuntimeServiceForManager(manager);
  return CodexRuntime.of(service);
});

export class CodexRuntime extends Context.Service<
  CodexRuntime,
  CodexRuntimeLiveService
>()("@maiaos/node/harness/CodexRuntime") {
  static readonly layer = Layer.effect(CodexRuntime, makeCodexRuntimeService);
}
