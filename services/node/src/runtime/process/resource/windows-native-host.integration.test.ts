import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { Effect, Fiber, Option, type Scope, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buildWindowsCommandLineFixture,
  buildWindowsProcessHost,
  buildWindowsProcessHostFixture,
} from "../../../../scripts/build-windows-process-host.mjs";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors.js";

import type { RegisteredProcessResourceLaunchRequest } from "./contract.js";
import { processHostCapabilityBit } from "./host-protocol-contract.js";
import {
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
} from "./native-host-adapter.js";
import type { NativeProcessHostArtifactExpectation } from "./native-host-artifact.js";
import type {
  NativeProcessHostBootstrap,
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "./native-host-bootstrap.js";
import type { NativeProcessHostAdapterService } from "./native-host-contract.js";

const describeWindows =
  process.platform === "win32" && process.arch === "x64"
    ? describe
    : describe.skip;
const noSignal: null = JSON.parse("null");
const expectedCapabilities =
  processHostCapabilityBit.targetCpuTimeLimit |
  processHostCapabilityBit.targetMemoryLimit |
  processHostCapabilityBit.targetProcessCountLimit |
  processHostCapabilityBit.targetWallTimeLimit |
  processHostCapabilityBit.targetCpuTimeMetric |
  processHostCapabilityBit.targetMemoryMetric |
  processHostCapabilityBit.targetProcessCountMetric |
  processHostCapabilityBit.targetIoReadMetric |
  processHostCapabilityBit.targetIoWriteMetric |
  processHostCapabilityBit.targetWallTimeMetric |
  processHostCapabilityBit.survivorCleanup |
  processHostCapabilityBit.hostCpuTimeMetric |
  processHostCapabilityBit.hostMemoryMetric |
  processHostCapabilityBit.hostRssMetric |
  processHostCapabilityBit.hostObservedPeakRssMetric |
  processHostCapabilityBit.hostProcessCountMetric |
  processHostCapabilityBit.hostFileDescriptorMetric |
  processHostCapabilityBit.hostIoReadMetric |
  processHostCapabilityBit.hostIoWriteMetric |
  processHostCapabilityBit.hostWallTimeMetric;
const packageRoot = fileURLToPath(new URL("../../../../", import.meta.url));

const transportError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

const observeInputError = (): void => {
  // The write callback owns the typed EPIPE result during shutdown races.
};

const helperExit = (
  child: ChildProcessWithoutNullStreams,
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
      resume(Effect.fail(transportError("Windows helper failed.")));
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

const writeHelper = (
  child: ChildProcessWithoutNullStreams,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    child.stdin.write(Buffer.from(bytes), (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(transportError("Windows helper write failed.")),
      );
    });
  });

const helperTransport = (
  child: ChildProcessWithoutNullStreams,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  exit: helperExit(child),
  read: Stream.fromAsyncIterable(child.stdout, (error) =>
    asNodeRuntimeError(
      error,
      "transport_failed",
      "The Windows process-host output failed.",
    ),
  ),
  write: (bytes) => writeHelper(child, bytes),
});

const spawnHelper = (
  path: string,
): Effect.Effect<ChildProcessWithoutNullStreams, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawn(path, [], {
      env: {},
      shell: false,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin.on("error", observeInputError);
    const onError = (): void => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      resume(Effect.fail(transportError("Windows helper failed to spawn.")));
    };
    const onSpawn = (): void => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      child.kill("SIGKILL");
    });
  });

const windowsBootstrap = (
  observe?: (child: ChildProcessWithoutNullStreams) => void,
): NativeProcessHostBootstrap => ({
  open: (artifact) =>
    Effect.acquireRelease(
      spawnHelper(artifact.path).pipe(
        Effect.tap((child) => Effect.sync(() => observe?.(child))),
      ),
      (child) =>
        Effect.sync(() => {
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        }),
    ).pipe(Effect.map(helperTransport)),
});

const collectText = (stream: Stream.Stream<Uint8Array, NodeRuntimeError>) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) => Buffer.concat([...chunks]).toString("utf8")),
  );

let root = "";
let hostPath = "";
let targetPath = "";
let artifact: NativeProcessHostArtifactExpectation;

const request = (
  mode: string,
  arguments_: readonly string[] = [],
  overrides: Partial<RegisteredProcessResourceLaunchRequest> = {},
): RegisteredProcessResourceLaunchRequest => ({
  arguments_: [mode, ...arguments_],
  environment: Object.fromEntries(
    ["ComSpec", "SystemRoot", "TEMP", "TMP"].flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  executable: targetPath,
  limits: {
    maximumCpuTimeMilliseconds: 10_000,
    maximumMemoryBytes: 128 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: { commandId: `windows_${mode}`, kind: "git-inspection" },
  selectedTier: "hard_containment",
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: root,
  ...overrides,
});

const useAdapter = <TValue, TError>(
  bootstrap: NativeProcessHostBootstrap,
  effect: (
    adapter: NativeProcessHostAdapterService,
  ) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.scoped(NativeProcessHostAdapter.use(effect)).pipe(
    Effect.provide(nativeProcessHostAdapterLayer({ artifact, bootstrap })),
  );

const launch = (
  adapter: NativeProcessHostAdapterService,
  input: RegisteredProcessResourceLaunchRequest,
) =>
  adapter.launch({
    registerPrepared: (prepared) =>
      Effect.sync(() => {
        expect(prepared.capabilityBitmap).toBe(expectedCapabilities);
        return { treeId: `win32_${input.owner.commandId ?? "unknown"}` };
      }),
    request: input,
    targetTriple: "win32-x64",
  });

describeWindows("win32-x64 native process host", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-win32-native-host-"));
    const builtHost = join(
      packageRoot,
      "dist",
      "bin",
      "maia-process-host-win32-x64.exe",
    );
    hostPath = await access(builtHost).then(
      () => builtHost,
      async () => {
        const temporaryHost = join(root, "maia-process-host-win32-x64.exe");
        await buildWindowsProcessHost(temporaryHost);
        return temporaryHost;
      },
    );
    targetPath = join(root, "maia-process-host-target.exe");
    const commandFixturePath = join(root, "windows-command-line-test.exe");
    await buildWindowsProcessHostFixture(targetPath);
    await buildWindowsCommandLineFixture(commandFixturePath);
    artifact = {
      basename: "maia-process-host-win32-x64.exe",
      nodeExecutablePath: join(dirname(hostPath), "maia-node.exe"),
      protocolVersion: 3,
      sha256: createHash("sha256")
        .update(await readFile(hostPath))
        .digest("hex"),
      targetTriple: "win32-x64",
    };
  }, 60_000);

  afterAll(async () => {
    if (root !== "") await rm(root, { force: true, recursive: true });
  });

  it("round-trips bounded streams and publishes Job Object accounting", async () => {
    const result = await Effect.runPromise(
      useAdapter(windowsBootstrap(), (adapter) =>
        Effect.gen(function* () {
          const process_ = yield* launch(
            adapter,
            request("echo", [], { standardInput: "pipe" }),
          );
          const stdout = yield* collectText(process_.standardOutput).pipe(
            Effect.forkChild,
          );
          const stderr = yield* collectText(process_.standardError).pipe(
            Effect.forkChild,
          );
          const input = process_.standardInput;
          if (input === undefined) {
            return yield* Effect.fail(transportError("stdin unavailable"));
          }
          yield* input.write(Buffer.from("hello"));
          yield* input.close;
          return {
            cleanup: yield* process_.cleanup,
            exit: yield* process_.exit,
            snapshot: yield* process_.latestSnapshot,
            stderr: yield* Fiber.join(stderr),
            stdout: yield* Fiber.join(stdout),
          };
        }),
      ),
    );

    expect(result).toMatchObject({
      cleanup: { proof: "windows_job_empty", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stderr: "windows-target-stderr\n",
      stdout: "hello",
    });
    expect(result.snapshot?.capabilityBitmap).toBe(expectedCapabilities);
    expect(result.snapshot?.target.rssBytes).toMatchObject({
      reason: "not_exposed",
      state: "unavailable",
    });
  }, 20_000);

  it("denies ambient handle inheritance and explicit breakaway", async () => {
    const results = await Effect.runPromise(
      Effect.forEach(
        [
          request("handles"),
          request("breakaway", [join(root, "breakaway-sentinel")]),
        ],
        (input) =>
          useAdapter(windowsBootstrap(), (adapter) =>
            Effect.gen(function* () {
              const process_ = yield* launch(adapter, input);
              return {
                cleanup: yield* process_.cleanup,
                exit: yield* process_.exit,
              };
            }),
          ),
        { concurrency: 1 },
      ),
    );
    results.forEach((result) => {
      expect(result).toEqual({
        cleanup: { proof: "windows_job_empty", state: "clean" },
        exit: { code: 0, signal: noSignal, state: "exited" },
      });
    });
  }, 20_000);

  it("kills descendants after leader exit before they can escape", async () => {
    const sentinel = join(root, "escaped-after-leader-exit");
    const result = await Effect.runPromise(
      useAdapter(windowsBootstrap(), (adapter) =>
        Effect.gen(function* () {
          const process_ = yield* launch(adapter, request("tree", [sentinel]));
          return {
            cleanup: yield* process_.cleanup,
            exit: yield* process_.exit,
          };
        }),
      ),
    );
    expect(result).toEqual({
      cleanup: { proof: "windows_job_empty", state: "clean" },
      exit: { code: 23, signal: noSignal, state: "exited" },
    });
    await Effect.runPromise(Effect.sleep("1 second"));
    await expect(access(sentinel)).rejects.toThrow();
  }, 20_000);

  it("kills a proven descendant when the helper dies", async () => {
    const sentinel = join(root, "escaped-after-helper-death");
    let child: ChildProcessWithoutNullStreams | undefined;
    const cleanup = await Effect.runPromise(
      useAdapter(
        windowsBootstrap((spawned) => {
          child = spawned;
        }),
        (adapter) =>
          Effect.gen(function* () {
            const process_ = yield* launch(
              adapter,
              request("tree-wait", [sentinel]),
            );
            const ready = yield* Stream.runHead(process_.standardOutput);
            expect(Buffer.from(Option.getOrThrow(ready)).toString("utf8")).toBe(
              "child-started\n",
            );
            yield* Effect.sync(() => {
              if (child === undefined) throw new Error("helper unavailable");
              expect(child.kill("SIGKILL")).toBe(true);
            });
            const outcome = yield* process_.cleanup.pipe(
              Effect.timeout("5 seconds"),
              Effect.result,
            );
            yield* Effect.sleep("1 second");
            return outcome;
          }),
      ),
    );
    expect(cleanup._tag).toBe("Failure");
    await expect(access(sentinel)).rejects.toThrow();
  }, 20_000);

  it("enforces process, memory, and user-mode CPU limits", async () => {
    const cases = [
      request("tree", [join(root, "process-limit-escape")], {
        limits: {
          maximumCpuTimeMilliseconds: 10_000,
          maximumMemoryBytes: 128 * 1024 * 1024,
          maximumProcessCount: 1,
          maximumWallTimeMilliseconds: 10_000,
        },
      }),
      request("memory", [], {
        limits: {
          maximumCpuTimeMilliseconds: 10_000,
          maximumMemoryBytes: 48 * 1024 * 1024,
          maximumProcessCount: 1,
          maximumWallTimeMilliseconds: 10_000,
        },
      }),
      request("cpu", [], {
        limits: {
          maximumCpuTimeMilliseconds: 100,
          maximumMemoryBytes: 128 * 1024 * 1024,
          maximumProcessCount: 1,
          maximumWallTimeMilliseconds: 10_000,
        },
      }),
    ];
    const outcomes = await Effect.runPromise(
      Effect.forEach(
        cases,
        (input) =>
          useAdapter(windowsBootstrap(), (adapter) =>
            Effect.gen(function* () {
              const startedAt = yield* Effect.sync(() =>
                process.hrtime.bigint(),
              );
              const process_ = yield* launch(adapter, input);
              return {
                cleanup: yield* process_.cleanup,
                elapsedMilliseconds: yield* Effect.sync(
                  () => Number(process.hrtime.bigint() - startedAt) / 1_000_000,
                ),
                exit: yield* process_.exit,
              };
            }),
          ),
        { concurrency: 1 },
      ),
    );
    expect(outcomes).toHaveLength(3);
    outcomes.forEach((outcome) => {
      expect(outcome.cleanup).toEqual({
        proof: "windows_job_empty",
        state: "clean",
      });
      expect(outcome.exit.state).toBe("exited");
      expect(outcome.elapsedMilliseconds).toBeLessThan(5000);
    });
    expect(outcomes[0]?.exit).toMatchObject({ code: 41 });
    expect(outcomes[1]?.exit).toMatchObject({ code: 60 });
    expect(outcomes[2]?.exit).not.toMatchObject({ code: 0 });
  }, 30_000);

  it("treats control EOF and malformed control frames as kill boundaries", async () => {
    const outcomes = await Effect.runPromise(
      Effect.forEach([false, true], (malformed) => {
        let child: ChildProcessWithoutNullStreams | undefined;
        return useAdapter(
          windowsBootstrap((spawned) => {
            child = spawned;
          }),
          (adapter) =>
            Effect.gen(function* () {
              const process_ = yield* launch(adapter, request("sleep"));
              yield* Effect.sync(() => {
                if (child === undefined) throw new Error("helper unavailable");
                if (malformed) child.stdin.write(Buffer.alloc(48, 165));
                else child.stdin.end();
              });
              return {
                cleanup: yield* process_.cleanup,
                exit: yield* Effect.result(process_.exit),
                malformed,
              };
            }),
        );
      }),
    );
    outcomes.forEach((outcome) => {
      expect(outcome.cleanup).toEqual({
        proof: "windows_job_empty",
        state: "clean",
      });
      if (outcome.malformed) expect(outcome.exit._tag).toBe("Failure");
      else expect(outcome.exit._tag).toBe("Success");
    });
  }, 30_000);
});
