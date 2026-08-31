import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { isAbsolute } from "node:path";

import {
  type RuntimeProbeResult,
  runtimeProbeResultSchema,
} from "@maiaos/protocol";
import { Duration, Effect } from "effect";
import { type ActorRefFrom, createActor } from "xstate";

import { NodeRuntimeError } from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract.js";

import {
  type CodexProbeLifecycleEvent,
  codexProbeLifecycleMachine,
} from "./lifecycle.js";
import { recordProbeFailure, recordProbeResult } from "./observability.js";
import { codexProbePolicy, isCodexProbePlatformSupported } from "./policy.js";
import {
  type CleanupFailureHandler,
  type CodexCommand,
  type CodexHandshakeResult,
  type CodexProbeFailure,
  runCodexHandshake,
} from "./transport.js";

type ProbeActor = ActorRefFrom<typeof codexProbeLifecycleMachine>;

type CodexProbeOptions = {
  readonly commandId: string;
  readonly executable?: string;
  readonly handleCleanupFailure?: CleanupFailureHandler;
  readonly prefixArguments?: readonly string[];
  /** Private real-boundary override for the Windows test fixture. */
  readonly testAllowUnsupportedPlatform?: boolean;
  readonly testCleanupBarrier?: boolean;
  readonly version?: string;
  readonly workingDirectory: string;
};

type IncompatibleReason = Extract<
  RuntimeProbeResult,
  { readonly status: "incompatible" }
>["reason"];

const transition = (actor: ProbeActor, event: CodexProbeLifecycleEvent) =>
  Effect.sync(() => {
    actor.send(event);
  });

const unavailableResult = (): RuntimeProbeResult =>
  runtimeProbeResultSchema.parse({
    adapter: "codex-app-server",
    method: "runtime.probe",
    reason: "executable_not_found",
    runtime: "codex",
    schemaVersion: 1,
    status: "unavailable",
    transport: "stdio-jsonl",
  });

const incompatibleResult = (
  reason: IncompatibleReason,
  executableVersion?: string,
): RuntimeProbeResult =>
  runtimeProbeResultSchema.parse({
    adapter: "codex-app-server",
    ...(executableVersion === undefined ? {} : { executableVersion }),
    method: "runtime.probe",
    reason,
    runtime: "codex",
    schemaVersion: 1,
    status: "incompatible",
    transport: "stdio-jsonl",
  });

const readyResult = (input: {
  readonly duration: Duration.Duration;
  readonly executableVersion: string;
  readonly platformFamily: string;
  readonly platformOs: string;
}): RuntimeProbeResult =>
  runtimeProbeResultSchema.parse({
    adapter: "codex-app-server",
    executableVersion: input.executableVersion,
    handshakeMilliseconds: Math.ceil(Duration.toMillis(input.duration)),
    method: "runtime.probe",
    platform: { family: input.platformFamily, os: input.platformOs },
    runtime: "codex",
    schemaVersion: 1,
    status: "ready",
    transport: "stdio-jsonl",
  });

const classifyFailure = (
  failure: CodexProbeFailure | NodeRuntimeError,
  executableVersion?: string,
): Effect.Effect<RuntimeProbeResult, NodeRuntimeError> => {
  if (failure instanceof NodeRuntimeError) return Effect.fail(failure);
  return Effect.succeed(
    failure.reason === "executable_not_found"
      ? unavailableResult()
      : incompatibleResult(failure.reason, executableVersion),
  );
};

const failProbe = Effect.fn("CodexRuntime.failProbe")(function* (
  actor: ProbeActor,
  failure: CodexProbeFailure | NodeRuntimeError,
  executableVersion?: string,
) {
  yield* transition(actor, { type: "fail" });
  return yield* classifyFailure(failure, executableVersion);
});

const finishHandshake = Effect.fn("CodexRuntime.finishHandshake")(function* (
  actor: ProbeActor,
  duration: Duration.Duration,
  handshake: CodexHandshakeResult,
) {
  if (
    handshake.executableVersion !== codexProbePolicy.supportedExecutableVersion
  ) {
    yield* transition(actor, { type: "fail" });
    return incompatibleResult(
      "unsupported_version",
      handshake.executableVersion,
    );
  }
  yield* transition(actor, { type: "handshakeReady" });
  yield* transition(actor, { type: "stop" });
  yield* transition(actor, { type: "stopped" });
  return readyResult({
    duration,
    executableVersion: handshake.executableVersion,
    platformFamily: handshake.platformFamily,
    platformOs: handshake.platformOs,
  });
});

const probeHandshake = Effect.fn("CodexRuntime.probeHandshake")(
  function* (input: {
    readonly actor: ProbeActor;
    readonly command: CodexCommand;
    readonly commandId: string;
    readonly maiaVersion: string;
    readonly manager: ProcessResourceManagerService;
  }) {
    yield* transition(input.actor, { type: "handshakeStart" });
    const outcome = yield* Effect.timed(
      runCodexHandshake(input.manager, input.command, {
        maiaVersion: input.maiaVersion,
        owner: { commandId: input.commandId, kind: "codex-probe" },
      }),
    ).pipe(Effect.result);
    if (outcome._tag === "Failure") {
      return yield* failProbe(input.actor, outcome.failure);
    }
    return yield* finishHandshake(input.actor, ...outcome.success);
  },
);

const probeWithActor = Effect.fn("CodexRuntime.probeWithActor")(
  function* (input: {
    readonly actor: ProbeActor;
    readonly command: CodexCommand;
    readonly commandId: string;
    readonly maiaVersion: string;
    readonly manager: ProcessResourceManagerService;
  }) {
    yield* transition(input.actor, { type: "start" });
    return yield* probeHandshake({
      ...input,
    });
  },
);

const makeCodexCommand = (options: CodexProbeOptions): CodexCommand =>
  ({
    executable: options.executable ?? "codex",
    ...(options.handleCleanupFailure === undefined
      ? {}
      : { handleCleanupFailure: options.handleCleanupFailure }),
    prefixArguments: options.prefixArguments ?? [],
    ...(options.testCleanupBarrier === undefined
      ? {}
      : { testCleanupBarrier: options.testCleanupBarrier }),
    workingDirectory: options.workingDirectory,
  }) satisfies CodexCommand;

const codexExecutableAvailable = (command: CodexCommand) =>
  Effect.promise(async () => {
    try {
      if (!isAbsolute(command.executable)) return false as const;
      await access(command.executable, constants.X_OK);
      return true as const;
    } catch {
      return false as const;
    }
  });

const runAvailableProbe = (
  manager: ProcessResourceManagerService,
  options: CodexProbeOptions,
  command: CodexCommand,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => createActor(codexProbeLifecycleMachine).start()),
    (actor) =>
      probeWithActor({
        actor,
        command,
        commandId: options.commandId,
        maiaVersion: options.version ?? "0.0.0",
        manager,
      }),
    (actor) => Effect.sync(() => actor.stop()),
  );

const makeProbeProgram = (
  manager: ProcessResourceManagerService,
  options: CodexProbeOptions,
  command: CodexCommand,
) =>
  isCodexProbePlatformSupported(process.platform) ||
  options.testAllowUnsupportedPlatform === true
    ? codexExecutableAvailable(command).pipe(
        Effect.flatMap((available) =>
          available
            ? runAvailableProbe(manager, options, command)
            : Effect.succeed(unavailableResult()),
        ),
      )
    : Effect.succeed(incompatibleResult("platform_unsupported"));

export const makeCodexProbe = (
  manager: ProcessResourceManagerService,
  options: CodexProbeOptions,
) => {
  const program = makeProbeProgram(manager, options, makeCodexCommand(options));
  return Effect.timed(Effect.result(program)).pipe(
    Effect.flatMap(([duration, outcome]) => {
      if (outcome._tag === "Success") {
        return recordProbeResult(outcome.success, duration).pipe(
          Effect.as(outcome.success),
        );
      }
      return recordProbeFailure(outcome.failure, duration).pipe(
        Effect.andThen(Effect.fail(outcome.failure)),
      );
    }),
    Effect.withSpan("maia.node.runtime.codex.probe", {
      attributes: { runtime: "codex" },
    }),
  );
};
