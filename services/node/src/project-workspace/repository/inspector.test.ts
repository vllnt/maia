import { spawn, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { constVoid } from "effect/Function";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedProcess,
  ManagedProcessExit,
  ProcessResourceCapability,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
  ResourceValue,
} from "../../runtime/process/resource/contract/index.js";
import {
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../runtime/process/resource/index.js";
import { OwnedProcessTreeTermination } from "../../runtime/process/resource/tree/index.js";

import {
  RepositoryInspector,
  repositoryInspectorInternals,
} from "./inspector.js";

const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const PROCESS_TIMEOUT_MS = 5000;
const roots: string[] = [];

const unavailable = <TValue>(semantic: string): ResourceValue<TValue> => ({
  reason: "not_exposed",
  semantic,
  state: "unavailable",
});

const testCapability: ProcessResourceCapability = {
  limits: {
    cpuTime: {
      enforcement: "cooperative",
      semantic: "test process CPU-time limit",
      source: "process_host",
      state: "available",
    },
    memory: {
      reason: "not_exposed",
      semantic: "test process memory limit",
      state: "unavailable",
    },
    processCount: {
      reason: "not_exposed",
      semantic: "test process-count limit",
      state: "unavailable",
    },
    wallTime: {
      enforcement: "cooperative",
      semantic: "test process wall-time limit",
      source: "process_host",
      state: "available",
    },
  },
  metrics: {
    cpuTime: {
      reason: "not_exposed",
      semantic: "test process CPU time",
      state: "unavailable",
    },
    fileDescriptorCount: {
      reason: "not_exposed",
      semantic: "test process file descriptors",
      state: "unavailable",
    },
    ioRead: {
      reason: "not_exposed",
      semantic: "test process I/O reads",
      state: "unavailable",
    },
    ioWrite: {
      reason: "not_exposed",
      semantic: "test process I/O writes",
      state: "unavailable",
    },
    memory: {
      reason: "not_exposed",
      semantic: "test process memory",
      state: "unavailable",
    },
    observedPeakRss: {
      reason: "not_exposed",
      semantic: "test process peak RSS",
      state: "unavailable",
    },
    processCount: {
      reason: "not_exposed",
      semantic: "test process count",
      state: "unavailable",
    },
    rss: {
      reason: "not_exposed",
      semantic: "test process RSS",
      state: "unavailable",
    },
    wallTime: {
      reason: "not_exposed",
      semantic: "test process wall time",
      state: "unavailable",
    },
  },
  survivorCleanup: {
    enforcement: "cooperative",
    semantic: "test process-group cleanup",
    source: "process_host",
    state: "available",
  },
  tier: "vouched_runtime",
};

const processExit = (
  child: ReturnType<typeof spawn>,
): Effect.Effect<ManagedProcessExit> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({
          code: child.exitCode,
          signal: child.signalCode,
          state: "exited",
        }),
      );
      return;
    }
    const onClose = (
      code: null | number,
      signal: NodeJS.Signals | null,
    ): void => {
      child.off("error", onError);
      resume(Effect.succeed({ code, signal, state: "exited" }));
    };
    const onError = (): void => {
      child.off("close", onClose);
      resume(Effect.succeed({ reason: "host_failed", state: "failed" }));
    };
    child.once("close", onClose);
    child.once("error", onError);
    return Effect.sync(() => {
      child.off("close", onClose);
      child.off("error", onError);
    });
  });

/**
 * Node drops the output of a child that exits before anything reads it, unless
 * a `readable` listener holds it. The reader starts after the spawn, and a
 * fast Git can exit first, which leaves its consumer an empty output.
 */
const holdUnreadOutput = (readable: Readable): void => {
  readable.on("readable", constVoid);
};

const spawnTestProcess = Effect.fn("RepositoryInspectorTest.spawn")(function* (
  request: ProcessResourceLaunchRequest,
) {
  const child = spawn(request.executable, request.arguments_, {
    cwd: request.workingDirectory,
    detached: process.platform !== "win32",
    env: request.environment,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  holdUnreadOutput(child.stdout);
  holdUnreadOutput(child.stderr);
  const termination = new OwnedProcessTreeTermination(child);
  const metric = unavailable<number>("test process metric");
  const terminate = termination
    .effect()
    .pipe(
      Effect.map((failure) =>
        failure === undefined
          ? ({ proof: "cooperative_group_complete", state: "clean" } as const)
          : ({ reason: "cleanup_unknown", state: "unknown" } as const),
      ),
    );
  const process_: ManagedProcess = {
    capability: testCapability,
    control: "process",
    exit: processExit(child),
    latestSnapshot: Effect.succeed({
      capability: testCapability,
      cleanup: { state: "active" },
      exit: { state: "running" },
      host: {
        cpuTimeMilliseconds: metric,
        fileDescriptorCount: metric,
        ioReadBytes: metric,
        ioWriteBytes: metric,
        memoryBytes: metric,
        observedPeakRssBytes: metric,
        processCount: metric,
        rssBytes: metric,
        wallTimeMilliseconds: metric,
      },
      observedAt: new Date().toISOString(),
      target: {
        cpuTimeMilliseconds: metric,
        fileDescriptorCount: metric,
        ioReadBytes: metric,
        ioWriteBytes: metric,
        memoryBytes: metric,
        observedPeakRssBytes: metric,
        processCount: metric,
        rssBytes: metric,
        wallTimeMilliseconds: metric,
      },
      treeId: `test-git-${String(child.pid ?? "unavailable")}`,
    }),
    recentSnapshots: Effect.succeed([]),
    samplingDiagnostics: Effect.succeed({
      host: {
        cpuTimeMilliseconds: metric,
        fileDescriptorCount: metric,
        observedPeakRssBytes: metric,
      },
      observedAtMilliseconds: [],
      retainedSampleCount: 0,
      sampleCount: 0,
    }),
    standardError: NodeStream.fromReadable<Uint8Array, NodeRuntimeError>({
      evaluate: () => child.stderr,
      onError: () =>
        makeNodeRuntimeError(
          "transport_failed",
          "The test Git stderr stream failed.",
        ),
    }),
    standardOutput: NodeStream.fromReadable<Uint8Array, NodeRuntimeError>({
      evaluate: () => child.stdout,
      onError: () =>
        makeNodeRuntimeError(
          "transport_failed",
          "The test Git stdout stream failed.",
        ),
    }),
    terminate,
    treeId: `test-git-${String(child.pid ?? "unavailable")}`,
  };
  yield* Effect.addFinalizer(() => terminate.pipe(Effect.ignore));
  return process_;
});

const testManager: ProcessResourceManagerService = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: spawnTestProcess,
};

const testManagerLayer = Layer.succeed(
  ProcessResourceManager,
  ProcessResourceManager.of(testManager),
);

const inspectorLayer = RepositoryInspector.layer.pipe(
  Layer.provide(testManagerLayer),
);

const runGit = (root: string, arguments_: readonly string[]): string => {
  const result = spawnSync("git", ["-C", root, ...arguments_], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};

const makeRepository = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-repository-inspector-"));
  roots.push(root);
  runGit(root, ["init", "--quiet"]);
  runGit(root, ["config", "user.email", "maia@example.invalid"]);
  runGit(root, ["config", "user.name", "Maia Test"]);
  await writeFile(join(root, "README.md"), "# repository\n", "utf8");
  runGit(root, ["add", "README.md"]);
  runGit(root, ["commit", "--quiet", "--message", "initial"]);
  return root;
};

const inspect = (path: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const inspector = yield* RepositoryInspector;
      return yield* inspector.inspect({
        owner: { commandId: "command_inspect", kind: "git-inspection" },
        rootPath: path,
      });
    }).pipe(Effect.provide(inspectorLayer)),
  );

const revalidate = (repository: Awaited<ReturnType<typeof inspect>>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const inspector = yield* RepositoryInspector;
      return yield* inspector.revalidate(repository);
    }).pipe(Effect.provide(inspectorLayer)),
  );

const waitForFileCreation = async (
  directory: string,
  fileName: string,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(2000);
    const watcher = watch(directory, { signal }, (_event, observed) => {
      if (observed !== fileName) return;
      signal.removeEventListener("abort", onAbort);
      watcher.close();
      resolve();
    });
    const onAbort = (): void => {
      watcher.close();
      reject(new Error("The process start barrier was not observed."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("RepositoryInspector", () => {
  it("inspects a real Git root and reports bounded dirty state", async () => {
    const root = await makeRepository();
    const canonicalRoot = await realpath(root);
    const clean = await inspect(root);

    expect(clean).toMatchObject({
      branch: expect.any(String),
      dirty: false,
      gitCommonDirectory: join(canonicalRoot, ".git"),
      rootPath: canonicalRoot,
    });
    expect(clean.headRevision).toMatch(/^[a-f0-9]{40,64}$/u);

    await writeFile(join(root, "untracked.txt"), "dirty\n", "utf8");
    await expect(inspect(root)).resolves.toMatchObject({ dirty: true });
  });

  it("rejects nested directories, unborn repositories, and symbolic roots", async () => {
    const root = await makeRepository();
    const nested = join(root, "nested");
    await mkdir(nested);
    await expect(inspect(nested)).rejects.toMatchObject({
      code: "repository_invalid",
    });

    const unborn = await mkdtemp(join(tmpdir(), "maia-unborn-repository-"));
    roots.push(unborn);
    runGit(unborn, ["init", "--quiet"]);
    await expect(inspect(unborn)).rejects.toMatchObject({
      code: "repository_invalid",
    });

    if (process.platform !== "win32") {
      const parent = await mkdtemp(join(tmpdir(), "maia-repository-link-"));
      roots.push(parent);
      const link = join(parent, "repository-link");
      await symlink(root, link);
      await expect(inspect(link)).rejects.toMatchObject({
        code: "repository_invalid",
      });
    }
  });

  it("rejects a repository root generation replaced after inspection", async () => {
    const root = await makeRepository();
    const inspected = await inspect(root);
    const moved = `${root}-moved`;
    roots.push(moved);
    await rename(root, moved);
    await mkdir(root);

    await expect(revalidate(inspected)).rejects.toMatchObject({
      code: "repository_invalid",
    });
  });

  it("says the Project's folder is missing when it was moved or deleted after inspection", async () => {
    const root = await makeRepository();
    const inspected = await inspect(root);
    const moved = `${root}-moved`;
    roots.push(moved);
    await rename(root, moved);

    await expect(revalidate(inspected)).rejects.toMatchObject({
      code: "repository_invalid",
      message: "The Project's folder is missing: it was moved or deleted.",
    });
  });

  it.runIf(process.platform !== "win32")(
    "does not execute a repository-configured filesystem monitor",
    async () => {
      const root = await makeRepository();
      const canonicalRoot = await realpath(root);
      const sentinel = join(root, "fsmonitor-ran");
      const monitor = join(root, "fsmonitor.sh");
      await writeFile(
        monitor,
        `#!/bin/sh\nprintf invoked > ${JSON.stringify(sentinel)}\n`,
        "utf8",
      );
      await chmod(monitor, 0o700);
      runGit(root, ["config", "core.fsmonitor", monitor]);

      await expect(inspect(root)).resolves.toMatchObject({
        rootPath: canonicalRoot,
      });
      await expect(access(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it.runIf(process.platform !== "win32")(
    "reads the output of a Git that exited before its reader started",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-git-late-reader-"));
      roots.push(root);
      const executable = join(root, "git");
      await writeFile(executable, "#!/bin/sh\nprintf 'held\\n'\n", {
        mode: 0o700,
      });
      const lateReaderManager: ProcessResourceManagerService = {
        ...testManager,
        spawn: (request) =>
          spawnTestProcess(request).pipe(
            Effect.tap(() => Effect.sleep("300 millis")),
          ),
      };

      await expect(
        Effect.runPromise(
          repositoryInspectorInternals.runManagedGitProcess(lateReaderManager, {
            args: [],
            executable,
            owner: {
              commandId: "command_git_late_reader",
              kind: "git-inspection",
            },
            prefixArguments: [],
            rootPath: root,
          }),
        ),
      ).resolves.toBe("held\n");
    },
  );

  it.runIf(process.platform !== "win32")(
    "reaps a Git process after bounded output is exceeded",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-git-overflow-"));
      roots.push(root);
      const executable = join(root, "git");
      const processIdPath = join(root, "git.pid");
      await writeFile(
        executable,
        `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(processIdPath)}, String(process.pid)); process.stdout.write(Buffer.alloc(70 * 1024, "x")); setInterval(() => undefined, 1000);\n`,
        { mode: 0o700 },
      );

      await expect(
        Effect.runPromise(
          repositoryInspectorInternals.runManagedGitProcess(testManager, {
            args: [],
            executable,
            owner: {
              commandId: "command_git_overflow",
              kind: "git-inspection",
            },
            prefixArguments: [],
            rootPath: root,
          }),
        ),
      ).rejects.toMatchObject({ code: "repository_invalid" });
      const processId = Number(await readFile(processIdPath, "utf8"));
      expect(() => process.kill(processId, 0)).toThrow();
    },
  );

  it.runIf(process.platform !== "win32")(
    "returns cleanup_unknown as a typed Git inspection failure without a finalizer defect",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-git-cleanup-unknown-"));
      roots.push(root);
      const cleanupUnknownManager: ProcessResourceManagerService = {
        ...testManager,
        spawn: (request) =>
          spawnTestProcess(request).pipe(
            Effect.map((process_) => ({
              ...process_,
              terminate: Effect.succeed({
                reason: "cleanup_unknown" as const,
                state: "unknown" as const,
              }),
            })),
          ),
      };

      await expect(
        Effect.runPromise(
          repositoryInspectorInternals.runManagedGitProcess(
            cleanupUnknownManager,
            {
              args: [],
              executable: "/usr/bin/true",
              owner: {
                commandId: "command_git_cleanup_unknown",
                kind: "git-inspection",
              },
              prefixArguments: [],
              rootPath: root,
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "resource_cleanup_failed" });
    },
  );

  it.runIf(process.platform !== "win32")(
    "interrupts and reaps a real Git process before returning",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-git-cancel-"));
      roots.push(root);
      const executable = join(root, "git");
      const processIdPath = join(root, "git.pid");
      const processIdTemporaryPath = join(root, "git.pid.prepared");
      await writeFile(
        executable,
        `#!${process.execPath}\nconst { spawn } = require("node:child_process"); const { renameSync, writeFileSync } = require("node:fs"); const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] }); writeFileSync(${JSON.stringify(processIdTemporaryPath)}, JSON.stringify([process.pid, child.pid]), { encoding: "utf8", flag: "wx", mode: 0o600 }); renameSync(${JSON.stringify(processIdTemporaryPath)}, ${JSON.stringify(processIdPath)}); setInterval(() => undefined, 1000);\n`,
        { mode: 0o700 },
      );
      const started = waitForFileCreation(root, "git.pid");
      const fiber = Effect.runFork(
        repositoryInspectorInternals.runManagedGitProcess(testManager, {
          args: [],
          executable,
          owner: {
            commandId: "command_git_cancel",
            kind: "git-inspection",
          },
          prefixArguments: [],
          rootPath: root,
        }),
      );
      try {
        await started;
      } finally {
        await Effect.runPromise(Fiber.interrupt(fiber));
      }
      const processIds = JSON.parse(await readFile(processIdPath, "utf8")) as [
        number,
        number,
      ];
      processIds.forEach((processId) => {
        expect(Number.isSafeInteger(processId)).toBe(true);
      });
      // Node reaps the direct child. Its supervised stdout cannot close while a
      // live descendant still owns the inherited writer, even if that
      // descendant remains briefly visible as an orphaned Linux zombie.
      expect(() => process.kill(processIds[0], 0)).toThrow();
    },
  );
});

/** An inspector whose Git launches wait for the gate: inspections hold their slots. */
const gatedInspector = (gate: Deferred.Deferred<true>) =>
  RepositoryInspector.pipe(
    Effect.provide(
      RepositoryInspector.layer.pipe(
        Layer.provide(
          Layer.succeed(
            ProcessResourceManager,
            ProcessResourceManager.of({
              ...testManager,
              spawn: (request) =>
                Deferred.await(gate).pipe(
                  Effect.andThen(spawnTestProcess(request)),
                ),
            }),
          ),
        ),
      ),
    ),
  );

const forkInspections = (
  inspector: RepositoryInspector["Service"],
  rootPath: string,
  count: number,
) =>
  Effect.forEach(Array.from({ length: count }), (_, index) =>
    Effect.forkChild(
      inspector.inspect({
        owner: {
          commandId: `command_inspect_${String(index)}`,
          kind: "git-inspection",
        },
        rootPath,
      }),
      { startImmediately: true },
    ),
  );

describe("RepositoryInspector admission", () => {
  effectIt.effect(
    "lets a burst wait for a free slot instead of failing it",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(makeRepository);
        const gate = yield* Deferred.make<true>();
        const inspector = yield* gatedInspector(gate);
        const fibers = yield* forkInspections(inspector, root, 5);
        yield* TestClock.adjust("29 seconds");
        expect(fibers.every((fiber) => fiber.pollUnsafe() === undefined)).toBe(
          true,
        );
        yield* Deferred.succeed(gate, true);
        const inspected = yield* Fiber.joinAll(fibers);
        expect(inspected.map((repository) => repository.dirty)).toEqual(
          Array.from({ length: 5 }, () => false),
        );
      }),
  );

  effectIt.effect(
    "fails a waiting inspection at its deadline, before it starts, as retryable",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(makeRepository);
        const gate = yield* Deferred.make<true>();
        const inspector = yield* gatedInspector(gate);
        const [first, second, third] = yield* forkInspections(
          inspector,
          root,
          3,
        );
        if (first === undefined || second === undefined || third === undefined)
          throw new Error("Three inspections were forked.");
        yield* TestClock.adjust("29 seconds");
        expect(third.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        const expired = yield* Effect.flip(Fiber.join(third));
        expect(expired).toMatchObject({
          code: "repository_unavailable",
          retryable: true,
        });
        yield* Deferred.succeed(gate, true);
        yield* Fiber.joinAll([first, second]);
      }),
  );

  effectIt.effect("refuses at once beyond its bounded line", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(makeRepository);
      const gate = yield* Deferred.make<true>();
      const inspector = yield* gatedInspector(gate);
      const admitted = yield* forkInspections(inspector, root, 64);
      const refused = yield* Effect.flip(
        inspector.inspect({
          owner: { commandId: "command_inspect_over", kind: "git-inspection" },
          rootPath: root,
        }),
      );
      expect(refused).toMatchObject({
        code: "repository_unavailable",
        message: "Repository inspection is at capacity.",
        retryable: true,
      });
      yield* Fiber.interruptAll(admitted);
    }),
  );
});

describe("RepositoryInspector network commands", () => {
  const network = {
    credentialHelper: "!gh auth git-credential",
    deadlineMilliseconds: 120_000,
    environment: {
      ["GH_HOST"]: "github.com",
      ["HOME"]: "/home/example",
      ["PATH"]: "/usr/local/bin:/usr/bin:/bin",
    },
    origin: "https://github.com",
  };
  const command = {
    args: ["push"],
    executable: "/usr/bin/git",
    owner: { kind: "git-inspection" as const },
    prefixArguments: [],
    rootPath: "/work/app",
  };

  it("keeps every protocol and credential helper off unless the command names one origin", () => {
    const local = repositoryInspectorInternals.makeGitArguments("/work/app", [
      "status",
    ]);
    expect(local).toContain("protocol.allow=never");
    expect(local.join(" ")).not.toMatch(/credential\.https|allow=always/u);
    const pushing = repositoryInspectorInternals.makeGitArguments(
      "/work/app",
      ["push"],
      network,
    );
    expect(pushing).toContain("protocol.allow=never");
    expect(pushing).toContain(
      "credential.https://github.com.helper=!gh auth git-credential",
    );
    expect(pushing).toContain("protocol.https.allow=always");
    expect(pushing.indexOf("protocol.allow=never")).toBeLessThan(
      pushing.indexOf("protocol.https.allow=always"),
    );
  });

  it("gives the helper its sign-in variables and keeps Git's hardened ones", () => {
    const local = repositoryInspectorInternals.commandEnvironment(command);
    expect(local.HOME).toBe("/var/empty");
    expect(local).not.toHaveProperty("GH_HOST");
    const pushing = repositoryInspectorInternals.commandEnvironment({
      ...command,
      network,
    });
    expect(pushing).toMatchObject({
      ["GH_HOST"]: "github.com",
      ["GIT_ASKPASS"]: "/usr/bin/false",
      ["GIT_CONFIG_GLOBAL"]: "/dev/null",
      ["GIT_SSH_COMMAND"]: "/usr/bin/false",
      ["GIT_TERMINAL_PROMPT"]: "0",
      ["HOME"]: "/home/example",
      ["PATH"]: "/usr/local/bin:/usr/bin:/bin",
    });
    expect(Object.keys(pushing).filter((key) => key.includes("TOKEN"))).toEqual(
      [],
    );
  });
});
