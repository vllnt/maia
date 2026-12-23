import { execFile, spawn } from "node:child_process";
import { lstat } from "node:fs/promises";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Effect, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import { openDarwinVouchedTarget } from "../../launch/index.js";
import {
  nativeHostPlatformForTarget,
  type NativeProcessHostArtifactLease,
} from "../artifact/index.js";
import type {
  NativeProcessHostBootstrap,
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "../contract/index.js";
import {
  bootstrapError,
  consumeAttachmentLease,
  helperContainment,
  helperEnvironment,
  type HelperKeep,
  helperLaunch,
  killHelper,
  LANDLOCK_PROBE_MAXIMUM_BYTES,
  LANDLOCK_PROBE_TIMEOUT_MILLISECONDS,
  listenHelper,
  observeHelperInputError,
  type PosixHelper,
  type PosixNativeProcessHostOptions,
  probeFailure,
  removeSpawnListeners,
  requireDarwinSeatbelt,
  resolvedTargets,
  type SpawnHelperInput,
  type VouchedHelperInput,
  writeHelper,
} from "../posix-bootstrap/index.js";

import { joinHelperCgroup } from "./cgroup-delegation.js";
export { type PosixNativeProcessHostOptions } from "../posix-bootstrap/index.js";
export {
  helperEnvironment,
  PROCESS_HOST_FILESYSTEM_VARIABLE,
  PROCESS_HOST_READ_DENIALS_VARIABLE,
  PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE,
  PROCESS_HOST_SEATBELT_PROFILE_VARIABLE,
} from "../posix-bootstrap/index.js";
export { linuxHelperContainment } from "../posix-bootstrap/index.js";
export { resolvedTargets } from "../posix-bootstrap/index.js";
export { requireDarwinSeatbelt } from "../posix-bootstrap/index.js";

/** macOS and Linux helpers share this bootstrap; the table names which apply. */
const requirePosixHost = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  nativeHostPlatformForTarget(artifact.targetTriple, {
    architecture: process.arch,
    platform: process.platform,
  })?.posixHelper === true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          `The ${artifact.targetTriple} native process host is unavailable.`,
        ),
      );

const verifyArtifactBinding = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: () =>
      bootstrapError("The native process-host artifact identity changed."),
    try: async () => {
      const metadata = await lstat(artifact.path, { bigint: true });
      if (
        metadata.ctimeNs !== artifact.changedAtNanoseconds ||
        metadata.dev !== artifact.device ||
        metadata.ino !== artifact.inode ||
        metadata.mtimeNs !== artifact.modifiedAtNanoseconds ||
        metadata.size !== artifact.size
      ) {
        throw bootstrapError(
          "The native process-host artifact identity changed.",
        );
      }
    },
  });

const spawnChild = (input: SpawnHelperInput): PosixHelper =>
  spawn(input.artifact.path, [], {
    detached: input.detached,
    env: helperEnvironment(input.artifact, input.launch),
    shell: false,
    stdio: [
      "pipe",
      "pipe",
      "ignore",
      input.artifact.descriptor,
      input.targetDescriptor,
      input.attachmentDescriptor ?? "ignore",
    ],
  }) as PosixHelper;

const spawnHelper = (
  input: SpawnHelperInput,
): Effect.Effect<PosixHelper, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawnChild(input);
    child.stdin.on("error", observeHelperInputError);
    const onError = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(
        Effect.fail(bootstrapError("The native process host failed to start.")),
      );
    };
    const onSpawn = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      removeSpawnListeners(child, onError, onSpawn);
      killHelper(child);
    });
  });

const helperExit = (
  child: PosixHelper,
): Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({ code: child.exitCode, signal: child.signalCode }),
      );
      return;
    }
    const onError = (): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.fail(bootstrapError("The native process host failed.")));
    };
    const onExit = (code: null | number, signal: null | string): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.succeed({ code, signal }));
    };
    child.once("error", onError);
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const helperTransport = (
  child: PosixHelper,
  input: VouchedHelperInput,
  keep: HelperKeep,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    killHelper(child);
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  containment: helperContainment(child, input),
  exit: helperExit(child),
  keep: Effect.sync(() => {
    keep.kept = true;
  }),
  listenSerialized: (accept) => listenHelper(child, accept),
  read: NodeStream.fromReadable({
    evaluate: () => child.stdout,
    onError: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The process-host output failed.",
      ),
  }),
  write: (bytes) => writeHelper(child, bytes),
});

const spawnVouchedHelper = (input: VouchedHelperInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const attachment = yield* consumeAttachmentLease(input);
      const target = yield* openDarwinVouchedTarget(
        input.request,
        resolvedTargets(input.authorization, input.options),
      );
      const spawn = spawnHelper({
        artifact: input.artifact,
        ...(attachment === undefined
          ? {}
          : { attachmentDescriptor: attachment.descriptor }),
        detached: input.request.owner.kind === "interactive-terminal",
        launch: { ...helperLaunch(input), target: target.adapter },
        targetDescriptor: target.descriptor,
      });
      return yield* attachment === undefined
        ? spawn
        : spawn.pipe(Effect.ensuring(Effect.ignore(attachment.close)));
    }),
  );

const openHelper = Effect.fnUntraced(function* (
  input: VouchedHelperInput,
): Effect.fn.Return<NativeProcessHostTransport, NodeRuntimeError, Scope.Scope> {
  yield* requirePosixHost(input.artifact);
  yield* requireDarwinSeatbelt(input.artifact, input.request);
  const keep: HelperKeep = { kept: false };
  const child = yield* Effect.acquireRelease(
    spawnVouchedHelper(input),
    (helper) =>
      Effect.sync(() => {
        helper.stdin.destroy();
        helper.stdout.destroy();
        if (keep.kept) helper.unref();
        else killHelper(helper);
      }),
  );
  yield* verifyArtifactBinding(input.artifact);
  if (input.placement !== undefined) {
    yield* joinHelperCgroup(child.pid, input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  }
  return helperTransport(child, input, keep);
});

export const makePosixNativeProcessHostBootstrap = (
  options: PosixNativeProcessHostOptions,
): NativeProcessHostBootstrap => ({
  open: (artifact, request, launch) =>
    openHelper({
      artifact,
      authorization: launch?.authorization,
      options,
      placement: launch?.placement,
      request,
    }),
});

const runLandlockProbe =
  (path: string, timeoutMilliseconds: number) =>
  (resume: (effect: Effect.Effect<string, NodeRuntimeError>) => void) => {
    const child = execFile(
      path,
      ["--landlock-abi"],
      {
        encoding: "utf8",
        env: {},
        killSignal: "SIGKILL",
        maxBuffer: LANDLOCK_PROBE_MAXIMUM_BYTES,
        shell: false,
        timeout: timeoutMilliseconds,
      },
      (error, stdout) => {
        resume(
          error === null
            ? Effect.succeed(stdout)
            : Effect.fail(
                bootstrapError(
                  `The Landlock ABI probe failed: ${probeFailure(error)}.`,
                ),
              ),
        );
      },
    );
    return Effect.sync(() => child.kill("SIGKILL"));
  };

/**
 * What the verified Linux helper prints for `--landlock-abi`: the kernel's
 * Landlock ABI. The helper answers before any host setup, so nothing launches.
 */
export const probeHelperLandlockAbi = (
  artifact: NativeProcessHostArtifactLease,
  timeoutMilliseconds = LANDLOCK_PROBE_TIMEOUT_MILLISECONDS,
): Effect.Effect<string, NodeRuntimeError> =>
  verifyArtifactBinding(artifact).pipe(
    Effect.andThen(
      Effect.callback<string, NodeRuntimeError>(
        runLandlockProbe(artifact.path, timeoutMilliseconds),
      ),
    ),
    Effect.tap(() => verifyArtifactBinding(artifact)),
  );
