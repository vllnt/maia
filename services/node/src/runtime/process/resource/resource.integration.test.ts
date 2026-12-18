import { Buffer } from "node:buffer";
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Readable, Writable } from "node:stream";

import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { runCodexHandshake } from "../../../harness/codex/transport/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  adapterLayer,
  codexFixtureTarget,
  collectText,
  digest,
  directChildPids,
  exactCodexExecutable,
  exactManagerRequest,
  exactTarget,
  execFilePromise,
  executablePids,
  fileExists,
  fixture,
  g2ReleaseManifestInput,
  launchBody,
  managerLayer,
  managerLayerFor,
  managerRequest,
  nativeCodexDriverSource,
  noSignal,
  pidExists,
  request,
  sha256Hex,
  shellSingleQuote,
  stopFixturePid,
  supportsDarwinHost,
  terminalManagerLayer,
  terminalManagerRequest,
  terminateManaged,
  waitForActiveCount,
  waitForSettledSnapshot,
  waitForTargetProcessCount,
  withinTestDeadline,
} from "../../../testing/darwin-native-host.js";
import {
  fixtureWaitMilliseconds,
  readPids,
  waitFor,
} from "../../../testing/fixture-wait.js";
import { makeNodeRuntimeError } from "../../errors/index.js";

import {
  type CodexLaunchAuthorization,
  hasAuthorizedSpawn,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  type RegisteredProcessResourceLaunchRequest,
} from "./contract/index.js";
import {
  applyCodexIntegrationAuthorization,
  createCodexIntegrationPlan,
  showCodexIntegrationAuthorization,
} from "./integration-authorization/index.js";
import { withCodexIntegrationAuthorization } from "./integration-authorization-manager.js";
import type { DarwinVouchedTargetExpectation } from "./launch/index.js";
import { openNativeProcessHostArtifact } from "./native-host/artifact/index.js";
import {
  makePosixNativeProcessHostBootstrap,
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
} from "./native-host/index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_PROTOCOL_MAGIC,
  PROCESS_HOST_PROTOCOL_VERSION,
  type ProcessHostCleanupProof,
  ProcessHostFrameParser,
  processHostMessageType,
} from "./native-host/protocol/index.js";
import { ProcessResourceManager } from "./service.js";

const g2ReleaseOnly = g2ReleaseManifestInput === undefined ? it.skip : it;
const describeDarwin = supportsDarwinHost ? describe : describe.skip;

const codexAuthorizationForTarget = (
  target: DarwinVouchedTargetExpectation,
): CodexLaunchAuthorization => ({
  authorizationRevision: "integration_test_authorization",
  fenceId: "integration_test_fence",
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "integration_test_permit",
  policy: {
    adapterVersion: target.adapterVersion,
    sandboxPolicyRevision: target.sandboxPolicyRevision,
    vouchPolicyRevision: target.vouchPolicyRevision,
  },
  vouchTarget: {
    adapter: "codex",
    adapterVersion: target.adapterVersion,
    executablePath: target.executablePath,
    ownerKinds: ["codex-probe", "codex-session"],
    sandboxPolicyRevision: target.sandboxPolicyRevision,
    sha256: target.sha256,
    vouchPolicyRevision: target.vouchPolicyRevision,
  },
});

const withCodexAuthorizedSpawn = (
  manager: ProcessResourceManagerService,
  target: DarwinVouchedTargetExpectation,
): ProcessResourceManagerService => {
  if (!hasAuthorizedSpawn(manager)) {
    throw new Error("Expected native manager authorized spawn support.");
  }
  const authorization = { codex: codexAuthorizationForTarget(target) } as const;
  return {
    ...manager,
    spawn: (request: ProcessResourceLaunchRequest) =>
      request.owner.kind === "codex-probe" ||
      request.owner.kind === "codex-session"
        ? manager[processResourceManagerAuthorizedSpawn](request, authorization)
        : manager.spawn(request),
  };
};

const seedDurableCodexAuthorization = async (
  databasePath: string,
  target: DarwinVouchedTargetExpectation,
): Promise<void> => {
  const metadata = await stat(target.executablePath, { bigint: true });
  const database = new DatabaseSync(databasePath);
  try {
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, new Date().toISOString());
    createCodexIntegrationPlan(database, {
      commandId: "native_consumer_plan",
      planId: "native_consumer_plan",
      recordedAt: new Date().toISOString(),
      requestDigest: "native_consumer_plan_digest",
      target: {
        adapterVersion: target.adapterVersion,
        executableIdentity: {
          device: metadata.dev.toString(),
          inode: metadata.ino.toString(),
          sizeBytes: metadata.size.toString(),
        },
        executablePath: target.executablePath,
        executableSha256: target.sha256,
        ownerKinds: ["codex-probe", "codex-session"],
        sandboxPolicyRevision: target.sandboxPolicyRevision,
        vouchPolicyRevision: target.vouchPolicyRevision,
      },
    });
    applyCodexIntegrationAuthorization(database, {
      commandId: "native_consumer_apply",
      planId: "native_consumer_plan",
      policy: {
        adapterVersion: target.adapterVersion,
        sandboxPolicyRevision: target.sandboxPolicyRevision,
        vouchPolicyRevision: target.vouchPolicyRevision,
      },
      recordedAt: new Date().toISOString(),
      requestDigest: "native_consumer_apply_digest",
    });
  } finally {
    database.close();
  }
};

const readCodexAuthorization = (databasePath: string) => {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return showCodexIntegrationAuthorization(database);
  } finally {
    database.close();
  }
};

describeDarwin("darwin-arm64 native process host", () => {
  it("runs the Git fixture and a durably authorized Codex probe through the native manager", async () => {
    const root = await realpath(
      await mkdtemp(join(fixture.root, "consumer-repository-")),
    );
    const driverPath = join(root, "codex-driver.mjs");
    await execFilePromise("/usr/bin/git", ["-C", root, "init", "--quiet"]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "config",
      "user.email",
      "maia@example.invalid",
    ]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "config",
      "user.name",
      "Maia Test",
    ]);
    await writeFile(join(root, "README.md"), "# consumer proof\n", "utf8");
    await execFilePromise("/usr/bin/git", ["-C", root, "add", "README.md"]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "commit",
      "--quiet",
      "--message",
      "consumer proof",
    ]);
    await writeFile(driverPath, nativeCodexDriverSource, {
      encoding: "utf8",
      mode: 0o600,
    });
    const git = await exactTarget("git", "/usr/bin/git");
    const codex = await exactTarget("codex", process.execPath);
    const authorizationDatabasePath = join(root, "maia.sqlite");
    await seedDurableCodexAuthorization(authorizationDatabasePath, codex);
    const consumerLayer = Layer.mergeAll(
      ProcessResourceManager.configuredNativeLayer({
        artifact: fixture.artifact,
        bootstrap: makePosixNativeProcessHostBootstrap({
          targets: [git, codex],
        }),
      }),
    );
    const repositoryLayer = RepositoryInspector.layer.pipe(
      Layer.provide(consumerLayer),
    );

    const inspected = await Effect.runPromise(
      RepositoryInspector.use((inspector) =>
        inspector.inspect({
          owner: {
            commandId: "command_native_consumer_git",
            kind: "git-inspection",
          },
          rootPath: root,
        }),
      ).pipe(Effect.provide(repositoryLayer)),
    );
    const handshake = await Effect.runPromise(
      ProcessResourceManager.use((manager) =>
        Effect.scoped(
          withCodexIntegrationAuthorization({
            databasePath: authorizationDatabasePath,
            enabled: true,
            manager,
          }).pipe(
            Effect.flatMap((authorizedManager) =>
              runCodexHandshake(
                authorizedManager,
                {
                  executable: process.execPath,
                  prefixArguments: [driverPath],
                  workingDirectory: root,
                },
                {
                  maiaVersion: "0.0.0-test",
                  owner: {
                    commandId: "command_native_consumer_codex",
                    kind: "codex-probe",
                  },
                },
              ),
            ),
          ),
        ),
      ).pipe(Effect.provide(consumerLayer)),
    );
    expect(inspected).toMatchObject({ dirty: true, rootPath: root });
    expect(handshake).toMatchObject({
      executableVersion: "0.147.0",
      platformFamily: "unix",
      platformOs: "macos",
    });
    expect(readCodexAuthorization(authorizationDatabasePath)).toMatchObject({
      activeUnsettledPermits: 0,
      authorization: { state: "active" },
      revokingUnsettledPermits: 0,
    });
    const permits = new DatabaseSync(authorizationDatabasePath);
    const recorded = permits
      .prepare(
        "SELECT containment_json AS json FROM integration_authorization_permits",
      )
      .get()?.json;
    permits.close();
    expect(JSON.parse(String(recorded))).toMatchObject({
      kind: "darwin_process_group",
    });
  }, 20_000);

  it("uses the dynamic Codex authorization target ahead of conflicting static targets", async () => {
    const authorizedTarget = codexFixtureTarget();
    const conflictingStaticTarget: DarwinVouchedTargetExpectation = {
      ...authorizedTarget,
      sha256: "0".repeat(64),
    };
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const process_ = yield* withCodexAuthorizedSpawn(
              manager,
              authorizedTarget,
            ).spawn({
              ...managerRequest(["descriptors"]),
              executable: authorizedTarget.executablePath,
              owner: {
                commandId: "command_dynamic_target_priority",
                kind: "codex-probe",
              },
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const exit = yield* process_.exit;
            yield* waitForActiveCount(manager, 0);
            return {
              activeAfter: yield* manager.activeCount,
              exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(
        Effect.provide(managerLayerFor([conflictingStaticTarget])),
        Effect.timeout("10 seconds"),
      ),
    );

    expect(result.activeAfter).toBe(0);
    expect(result.exit).toEqual({ code: 0, signal: noSignal, state: "exited" });
    expect(result.stdout).toBe("0,1,2\n");
  });

  it("keeps the exact target stopped until durable PREPARED registration", async () => {
    const marker = join(fixture.root, "started.marker");
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.tryPromise({
                  catch: () =>
                    makeNodeRuntimeError(
                      "internal_error",
                      "The target ran before durable registration.",
                    ),
                  try: async () => {
                    await expect(access(marker)).rejects.toMatchObject({
                      code: "ENOENT",
                    });
                    return { treeId: "darwin_native_marker" };
                  },
                }),
              request: request(["marker", marker]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const stderr = yield* collectText(process_.standardError).pipe(
              Effect.forkChild,
            );
            return {
              cleanup: yield* process_.cleanup,
              exit: yield* process_.exit,
              stderr: yield* Fiber.join(stderr),
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    await expect(access(marker)).resolves.toBeUndefined();
    // The marker target can exit before the host takes its first resource
    // sample, so this case asserts no snapshot; a live tree proves one.
    expect(result).toMatchObject({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stderr: "stderr\n",
      stdout: "stdout\n",
    });
  });

  it("gives the vouched target exactly descriptors 0, 1, and 2", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_descriptors" }),
              request: request(["descriptors"]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            return {
              cleanup: yield* process_.cleanup,
              exit: yield* process_.exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: "0,1,2\n",
    });
  });

  it("fails closed before registration when an admitted executable is absent at launch", async () => {
    const executablePath = join(fixture.root, "maia-vouched-target-absent");
    await copyFile(fixture.target.executablePath, executablePath);
    await chmod(executablePath, 0o700);
    const target: DarwinVouchedTargetExpectation = {
      ...fixture.target,
      executablePath,
      sha256: await digest(executablePath),
    };
    await rm(executablePath);
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.result(
              manager.spawn({
                ...managerRequest(["descriptors"]),
                executable: executablePath,
              }),
            );
            return {
              active: yield* manager.activeCount,
              outcome,
            };
          }),
        ),
      ).pipe(
        Effect.provide(managerLayerFor([target])),
        Effect.timeout("5 seconds"),
      ),
    );
    const survivors = await executablePids([executablePath, fixture.hostPath]);

    expect(result.outcome).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message: expect.stringContaining("not admitted"),
      },
    });
    expect(result.active).toBe(0);
    expect(survivors).toEqual([]);
    await expect(access(executablePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  g2ReleaseOnly(
    "runs the exact installed Git and Codex version artifacts through the release helper",
    async () => {
      const git = await exactTarget("git", "/usr/bin/git");
      const codex = await exactTarget("codex", await exactCodexExecutable());
      const result = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const versions = yield* Effect.forEach(
                [git, codex],
                (target) =>
                  Effect.gen(function* () {
                    const process_ = yield* manager.spawn(
                      exactManagerRequest(target, ["--version"]),
                    );
                    const stdout = yield* collectText(
                      process_.standardOutput,
                    ).pipe(Effect.forkChild);
                    const stderr = yield* collectText(
                      process_.standardError,
                    ).pipe(Effect.forkChild);
                    const exit = yield* process_.exit;
                    return {
                      adapter: target.adapter,
                      executablePath: target.executablePath,
                      exit,
                      sha256: target.sha256,
                      stderr: yield* Fiber.join(stderr),
                      stdout: yield* Fiber.join(stdout),
                    };
                  }),
                { concurrency: 1 },
              );
              yield* waitForActiveCount(manager, 0);
              return { active: yield* manager.activeCount, versions };
            }),
          ),
        ).pipe(
          Effect.provide(managerLayerFor([fixture.target, git, codex])),
          Effect.timeout("20 seconds"),
        ),
      );

      expect(fixture.releaseArtifact).toBe(true);
      expect(result.active).toBe(0);
      expect(result.versions).toHaveLength(2);
      expect(result.versions[0]).toMatchObject({
        adapter: "git",
        executablePath: "/usr/bin/git",
        exit: { code: 0, signal: noSignal, state: "exited" },
        stderr: "",
        stdout: expect.stringMatching(/^git version [^\n]+\n$/u),
      });
      expect(result.versions[1]).toMatchObject({
        adapter: "codex",
        exit: { code: 0, signal: noSignal, state: "exited" },
        stderr: "",
        stdout: expect.stringMatching(/^codex-cli \S+\n$/u),
      });
      expect(result.versions.every((entry) => entry.sha256.length === 64)).toBe(
        true,
      );
    },
  );

  it("round-trips bounded stdin and closes it explicitly", async () => {
    const input = Buffer.from("maia-native-input\n".repeat(128));
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_input" }),
              request: request(["echo"]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            if (process_.standardInput === undefined) {
              return yield* Effect.die("The stdin pipe was not created.");
            }
            yield* process_.standardInput.write(input);
            yield* process_.standardInput.close;
            return {
              cleanup: yield* process_.cleanup,
              exit: yield* process_.exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: input.toString("utf8"),
    });
  });

  it("drops input sent after the target closed stdin without failing the run", async () => {
    const chunk = Buffer.from("x".repeat(1024));
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_closed_input" }),
              request: request(["close-input"]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const input = process_.standardInput;
            if (input === undefined) {
              return yield* Effect.die("The stdin pipe was not created.");
            }
            // The first writes fill the pipe; later ones meet the closed end.
            yield* Effect.forEach(
              Array.from({ length: 8 }, () => chunk),
              (data) =>
                input
                  .write(data)
                  .pipe(Effect.andThen(Effect.sleep("25 millis"))),
              { discard: true },
            );
            const cleanup = yield* process_.terminate;
            return {
              cleanup,
              exit: yield* process_.exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: "input-closed\n",
    });
  });

  it("terminates a cooperative leader, child, and grandchild with no survivors", async () => {
    const pidFile = join(fixture.root, "cooperative-tree.pids");
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_tree" }),
              request: request(["tree", pidFile]),
              targetTriple: "darwin-arm64",
            });
            const pids = yield* readPids(pidFile);
            const cleanup = yield* process_.terminate;
            const exit = yield* process_.exit;
            yield* waitFor(() => pids.every((pid) => !pidExists(pid)));
            return { cleanup, exit, pids };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result.pids).toHaveLength(3);
    expect(result.cleanup).toEqual({
      proof: "cooperative_group_complete",
      state: "clean",
    });
    expect(result.exit).toMatchObject({ code: 0, state: "exited" });
    expect(result.pids.every((pid) => !pidExists(pid))).toBe(true);
  });

  it("owns and accounts for a real tree through ProcessResourceManager", async () => {
    const pidFile = join(fixture.root, "manager-tree.pids");
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(
              managerRequest(["tree", pidFile]),
            );
            const pids = yield* readPids(pidFile);
            const activeBefore = yield* manager.activeCount;
            const snapshot = yield* process_.latestSnapshot;
            const cleanup = yield* terminateManaged(process_);
            const exit = yield* process_.exit;
            yield* waitFor(() => pids.every((pid) => !pidExists(pid)));
            return {
              activeAfter: yield* manager.activeCount,
              activeBefore,
              cleanup,
              exit,
              pids,
              snapshot,
            };
          }),
        ),
      ).pipe(Effect.provide(managerLayer()), Effect.timeout("10 seconds")),
    );

    expect(result.activeBefore).toBe(1);
    expect(result.activeAfter).toBe(0);
    expect(result.pids).toHaveLength(3);
    expect(result.cleanup).toEqual({
      proof: "cooperative_group_complete",
      state: "clean",
    });
    expect(result.exit).toMatchObject({ code: 0, state: "exited" });
    expect(result.snapshot).toMatchObject({
      capability: {
        limits: {
          cpuTime: { state: "unavailable" },
          memory: { state: "unavailable" },
          processCount: { state: "unavailable" },
          wallTime: { enforcement: "cooperative", state: "available" },
        },
        survivorCleanup: { state: "unavailable" },
        tier: "vouched_runtime",
      },
      host: {
        processCount: { source: "process_host", state: "available" },
      },
      target: {
        processCount: {
          source: "darwin_process_group",
          state: "available",
        },
      },
    });
    expect(result.pids.every((pid) => !pidExists(pid))).toBe(true);
  });

  it("owns acknowledged PTY control through ProcessResourceManager", async () => {
    const terminalId = "terminal_native_manager";
    const identityPath = join(fixture.root, "terminal-native-manager.ps");
    const readyPath = join(fixture.root, "terminal-native-manager.ready");
    const marker = Buffer.from(
      `${shellSingleQuote(fixture.target.executablePath)} terminal-identity $$ $PPID > ${shellSingleQuote(identityPath)} & identity_observer=$!; wait $identity_observer && printf 'MAIA_TERMINAL_RESULT_7349\\n' && stty raw -echo && : > ${shellSingleQuote(readyPath)} && cat >/dev/null\n`,
    );
    const maximum = Buffer.alloc(32 * 1024, 0x20);
    const oversized = Buffer.alloc(32 * 1024 + 1, 0x20);
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(
              terminalManagerRequest(terminalId),
            );
            if (process_.control !== "interactive-terminal") {
              return yield* Effect.die(
                "The interactive Terminal control was not exposed.",
              );
            }
            const output = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const errorOutput = yield* collectText(process_.standardError).pipe(
              Effect.forkChild,
            );
            const resize = yield* process_.terminalControl.resize({
              columns: 100,
              generation: 1,
              nativeOperationSequence: 2,
              rows: 40,
              terminalId,
            });
            const write = yield* process_.terminalControl.write({
              bytes: marker,
              generation: 1,
              inputId: "input_terminal_marker",
              inputSequence: 1,
              nativeOperationSequence: 3,
              sha256: sha256Hex(marker),
              terminalId,
            });
            yield* waitFor(() => fileExists(readyPath));
            const jobControl = yield* Effect.promise(() =>
              readFile(identityPath, "utf8"),
            );
            const oversize = yield* Effect.result(
              process_.terminalControl.write({
                bytes: oversized,
                generation: 1,
                inputId: "input_terminal_oversized",
                inputSequence: 2,
                nativeOperationSequence: 4,
                sha256: sha256Hex(oversized),
                terminalId,
              }),
            );
            const maximumWrite = yield* process_.terminalControl.write({
              bytes: maximum,
              generation: 1,
              inputId: "input_terminal_maximum",
              inputSequence: 2,
              nativeOperationSequence: 4,
              sha256: sha256Hex(maximum),
              terminalId,
            });
            yield* Effect.sleep("100 millis");
            const close = yield* process_.terminalControl.close({
              generation: 1,
              nativeOperationSequence: 5,
              terminalId,
            });
            const exit = yield* process_.exit;
            const outputText = yield* Fiber.join(output);
            yield* waitForActiveCount(manager, 0);
            return {
              active: yield* manager.activeCount,
              close,
              errorOutput: yield* Fiber.join(errorOutput),
              exit,
              hasStandardInput: "standardInput" in process_,
              hasTerminate: "terminate" in process_,
              jobControl,
              maximumWrite,
              output: outputText,
              oversize,
              resize,
              write,
            };
          }),
        ),
      ).pipe(
        Effect.provide(terminalManagerLayer()),
        Effect.timeout("15 seconds"),
      ),
    );

    expect(result.resize).toEqual({
      columns: 100,
      generation: 1,
      nativeOperationSequence: 2,
      operation: "resize",
      rows: 40,
      terminalId,
    });
    expect(result.write).toMatchObject({
      acceptedBytes: marker.byteLength,
      byteLength: marker.byteLength,
      generation: 1,
      inputId: "input_terminal_marker",
      inputSequence: 1,
      nativeOperationSequence: 3,
      operation: "write",
      sha256: sha256Hex(marker),
      terminalId,
    });
    expect(result.oversize).toMatchObject({
      _tag: "Failure",
      failure: { code: "frame_invalid" },
    });
    expect(result.maximumWrite).toMatchObject({
      acceptedBytes: maximum.byteLength,
      byteLength: maximum.byteLength,
      generation: 1,
      inputId: "input_terminal_maximum",
      inputSequence: 2,
      nativeOperationSequence: 4,
      operation: "write",
      sha256: sha256Hex(maximum),
      terminalId,
    });
    expect(result.close).toEqual({
      cleanup: {
        proof: "cooperative_known_descendants_absent",
        state: "clean",
      },
      generation: 1,
      nativeOperationSequence: 5,
      operation: "close",
      terminalId,
    });
    expect(result.output).toContain("MAIA_TERMINAL_RESULT_7349");
    expect(result.errorOutput).toBe("");
    const [
      targetPid,
      helperPid,
      processGroupId,
      sessionId,
      foregroundId,
      standardInputIsTty,
      tty,
    ] = result.jobControl.trim().split(/\s+/u);
    expect([
      targetPid,
      helperPid,
      processGroupId,
      sessionId,
      foregroundId,
      standardInputIsTty,
      tty,
    ]).toHaveLength(7);
    expect(Number(targetPid)).toBeGreaterThan(0);
    expect(Number(helperPid)).toBeGreaterThan(0);
    expect(Number(targetPid)).not.toBe(Number(helperPid));
    expect(Number(processGroupId)).toBe(Number(targetPid));
    expect(Number(foregroundId)).toBe(Number(targetPid));
    expect(Number(sessionId)).toBe(Number(helperPid));
    expect(standardInputIsTty).toBe("1");
    expect(tty).toMatch(/^\/dev\/tty/u);
    await Effect.runPromise(
      waitFor(
        () => !pidExists(Number(targetPid)) && !pidExists(Number(helperPid)),
      ),
    );
    expect(pidExists(Number(targetPid))).toBe(false);
    expect(pidExists(Number(helperPid))).toBe(false);
    expect(result.exit.state).toBe("exited");
    expect(result.hasStandardInput).toBe(false);
    expect(result.hasTerminate).toBe(false);
    expect(result.active).toBe(0);
  }, 20_000);

  it("delivers HUP through the PTY after resetting inherited child signals", async () => {
    const terminalId = "terminal_native_hangup";
    // A started zsh catches SIGHUP and exits with status 1, so the hangup
    // waits until zsh has replaced itself with a target that keeps the
    // default disposition: the target writes its pid once it runs.
    const gate = join(fixture.root, "terminal-native-hangup");
    const command = Buffer.from(
      `exec ${shellSingleQuote(fixture.target.executablePath)} gated ${shellSingleQuote(gate)} 1\n`,
    );
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(
              terminalManagerRequest(terminalId),
            );
            if (process_.control !== "interactive-terminal") {
              return yield* Effect.die(
                "The interactive Terminal control was not exposed.",
              );
            }
            yield* process_.terminalControl.write({
              bytes: command,
              generation: 1,
              inputId: "input_terminal_hangup",
              inputSequence: 1,
              nativeOperationSequence: 2,
              sha256: sha256Hex(command),
              terminalId,
            });
            yield* waitFor(() => fileExists(`${gate}.pid`));
            const signal = yield* process_.terminalControl.signal({
              generation: 1,
              nativeOperationSequence: 3,
              signal: "hangup",
              terminalId,
            });
            const exit = yield* process_.exit;
            yield* waitForActiveCount(manager, 0);
            return {
              active: yield* manager.activeCount,
              exit,
              signal,
            };
          }),
        ),
      ).pipe(
        Effect.provide(terminalManagerLayer()),
        Effect.timeout("10 seconds"),
      ),
    );
    expect(result.signal).toEqual({
      generation: 1,
      nativeOperationSequence: 3,
      operation: "signal",
      signal: "hangup",
      terminalId,
    });
    expect(result.exit).toMatchObject({ signal: "sighup", state: "exited" });
    expect(result.active).toBe(0);
  }, 15_000);

  it("reports cleanup_unknown when a known descendant escapes its group", async () => {
    const escapedPidFile = join(fixture.root, "escaped-child.pid");
    const sentinel = spawn("/bin/sleep", ["30"], {
      stdio: "ignore",
    });
    if (sentinel.pid === undefined) throw new Error("sentinel spawn failed");
    const sentinelPid = sentinel.pid;
    let escapedPid: number | undefined;
    try {
      const result = await Effect.runPromise(
        Effect.scoped(
          NativeProcessHostAdapter.use((adapter) =>
            Effect.gen(function* () {
              const process_ = yield* adapter.launch({
                registerPrepared: () =>
                  Effect.succeed({ treeId: "darwin_native_escape" }),
                request: request(["escape", escapedPidFile]),
                targetTriple: "darwin-arm64",
              });
              escapedPid = (yield* readPids(escapedPidFile))[0];
              return {
                cleanup: yield* process_.cleanup,
                exit: yield* process_.exit,
              };
            }),
          ),
        ).pipe(Effect.provide(adapterLayer())),
      );
      expect(result).toEqual({
        cleanup: { reason: "cleanup_unknown", state: "unknown" },
        exit: {
          hostFailure: {
            code: "internal",
            diagnostic: "containment_lost",
            phase: "cleanup",
          },
          reason: "host_failed",
          state: "failed",
        },
      });
      expect(escapedPid).toBeDefined();
      if (escapedPid === undefined) throw new Error("escape pid missing");
      expect(pidExists(escapedPid)).toBe(true);
      expect(pidExists(sentinelPid)).toBe(true);
    } finally {
      await Effect.runPromise(
        Effect.all(
          [
            ...(escapedPid === undefined ? [] : [stopFixturePid(escapedPid)]),
            stopFixturePid(sentinelPid),
          ],
          { concurrency: 2, discard: true },
        ),
      );
    }
  });

  it("fences manager authority after a real escaped descendant", async () => {
    const escapedPidFile = join(fixture.root, "manager-escaped-child.pid");
    const sentinel = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    if (sentinel.pid === undefined) throw new Error("sentinel spawn failed");
    const sentinelPid = sentinel.pid;
    let escapedPid: number | undefined;
    try {
      const result = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const process_ = yield* manager.spawn(
                managerRequest(["escape", escapedPidFile]),
              );
              escapedPid = (yield* readPids(escapedPidFile))[0];
              const exit = yield* process_.exit;
              const snapshot = yield* waitForSettledSnapshot(process_);
              return {
                active: yield* manager.activeCount,
                exit,
                snapshot,
              };
            }),
          ),
        ).pipe(Effect.provide(managerLayer()), Effect.timeout("10 seconds")),
      );

      expect(result).toMatchObject({
        active: 1,
        exit: { reason: "host_failed", state: "failed" },
        snapshot: {
          cleanup: {
            reason: "host_failure",
            state: "cleanup_unknown",
          },
        },
      });
      expect(escapedPid).toBeDefined();
      if (escapedPid === undefined) throw new Error("escape pid missing");
      expect(pidExists(escapedPid)).toBe(true);
      expect(pidExists(sentinelPid)).toBe(true);
    } finally {
      await Effect.runPromise(
        Effect.all(
          [
            ...(escapedPid === undefined ? [] : [stopFixturePid(escapedPid)]),
            stopFixturePid(sentinelPid),
          ],
          { concurrency: 2, discard: true },
        ),
      );
    }
  });

  it("terminates identity-bound Codex descendants across process groups without touching an unrelated process", async () => {
    const escapedPidFile = join(
      fixture.root,
      "manager-multi-pgid-escaped-child.pid",
    );
    const sentinel = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    if (sentinel.pid === undefined) throw new Error("sentinel spawn failed");
    const sentinelPid = sentinel.pid;
    let escapedPid: number | undefined;
    try {
      const target = codexFixtureTarget();
      const result = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const process_ = yield* withCodexAuthorizedSpawn(
                manager,
                target,
              ).spawn({
                ...managerRequest(["escape-stubborn", escapedPidFile]),
                executable: target.executablePath,
                owner: {
                  commandId: "command_multi_pgid_codex",
                  kind: "codex-session",
                  sessionId: "session_multi_pgid_codex",
                  workspaceId: "workspace_multi_pgid_codex",
                },
              });
              escapedPid = (yield* readPids(escapedPidFile))[0];
              const snapshot = yield* waitForTargetProcessCount(process_, 2);
              const cleanup = yield* terminateManaged(process_);
              const exit = yield* process_.exit;
              const capturedEscapedPid = escapedPid;
              if (capturedEscapedPid === undefined) {
                return yield* Effect.die("The escaped child PID is missing.");
              }
              yield* waitFor(() => !pidExists(capturedEscapedPid));
              return {
                active: yield* manager.activeCount,
                cleanup,
                exit,
                snapshot,
              };
            }),
          ),
        ).pipe(
          Effect.provide(managerLayerFor([target])),
          Effect.timeout("10 seconds"),
        ),
      );

      expect(result.active).toBe(0);
      expect(result.cleanup).toEqual({
        proof: "cooperative_known_descendants_absent",
        state: "clean",
      });
      expect(result.exit).toMatchObject({ state: "exited" });
      expect(result.snapshot).toMatchObject({
        capability: {
          survivorCleanup: { state: "unavailable" },
          tier: "cooperative_multi_pgid",
        },
        target: {
          processCount: {
            source: "darwin_descendant_snapshot",
            state: "available",
            value: 2,
          },
        },
      });
      expect(escapedPid).toBeDefined();
      if (escapedPid === undefined) throw new Error("escape pid missing");
      expect(pidExists(escapedPid)).toBe(false);
      expect(pidExists(sentinelPid)).toBe(true);
    } finally {
      await Effect.runPromise(
        Effect.all(
          [
            ...(escapedPid === undefined ? [] : [stopFixturePid(escapedPid)]),
            stopFixturePid(sentinelPid),
          ],
          { concurrency: 2, discard: true },
        ),
      );
    }
  }, 15_000);

  it("rejects target replacement after PREPARED and before START", async () => {
    const marker = join(fixture.root, "replacement-must-not-run.marker");
    const original = fixture.target.executablePath;
    const backup = `${original}.prepared-backup`;
    let replaced = false;
    try {
      const result = await Effect.runPromise(
        Effect.result(
          Effect.scoped(
            NativeProcessHostAdapter.use((adapter) =>
              adapter.launch({
                registerPrepared: () =>
                  Effect.tryPromise({
                    catch: () =>
                      makeNodeRuntimeError(
                        "internal_error",
                        "The replacement fixture could not be installed.",
                      ),
                    try: async () => {
                      await rename(original, backup);
                      await copyFile("/usr/bin/false", original);
                      await chmod(original, 0o700);
                      replaced = true;
                      return { treeId: "darwin_native_replacement" };
                    },
                  }),
                request: request(["marker", marker]),
                targetTriple: "darwin-arm64",
              }),
            ),
          ).pipe(Effect.provide(adapterLayer())),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "transport_failed",
          message: expect.stringContaining("target_identity_changed"),
        },
      });
      await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (replaced) await rm(original, { force: true });
      if (await fileExists(backup)) await rename(backup, original);
    }
  });

  it("rejects owner, digest, generic-target, and symlink vouch mismatches", async () => {
    const link = join(fixture.root, "linked-target");
    await symlink(fixture.target.executablePath, link);
    const cases: readonly {
      readonly code?: "configuration_invalid";
      readonly request: RegisteredProcessResourceLaunchRequest;
      readonly target: DarwinVouchedTargetExpectation;
    }[] = [
      {
        request: request(["descriptors"], {
          owner: {
            commandId: "command_wrong_owner",
            kind: "codex-probe",
          },
        }),
        target: fixture.target,
      },
      {
        request: request(["descriptors"]),
        target: { ...fixture.target, sha256: "0".repeat(64) },
      },
      {
        request: request(["descriptors"], { executable: "/bin/echo" }),
        target: fixture.target,
      },
      {
        code: "configuration_invalid",
        request: request(["descriptors"], { executable: link }),
        target: { ...fixture.target, executablePath: link },
      },
    ];
    try {
      await Promise.all(
        cases.map(async (testCase, index) => {
          let registered = false;
          const result = await Effect.runPromise(
            Effect.result(
              Effect.scoped(
                NativeProcessHostAdapter.use((adapter) =>
                  adapter.launch({
                    registerPrepared: () =>
                      Effect.sync(() => {
                        registered = true;
                        return {
                          treeId: `vouch_mismatch_${String(index)}`,
                        };
                      }),
                    request: testCase.request,
                    targetTriple: "darwin-arm64",
                  }),
                ),
              ).pipe(
                Effect.provide(
                  nativeProcessHostAdapterLayer({
                    artifact: fixture.artifact,
                    bootstrap: makePosixNativeProcessHostBootstrap({
                      targets: [testCase.target],
                    }),
                  }),
                ),
              ),
            ),
          );
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: { code: testCase.code ?? "transport_failed" },
          });
          expect(registered).toBe(false);
        }),
      );
    } finally {
      await rm(link, { force: true });
    }
  });

  it("kills a stopped target when the control channel closes before START", async () => {
    const marker = join(fixture.root, "control-eof-must-not-run.marker");
    const launchRequest = request(["marker", marker]);
    const helperExit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const artifact = yield* openNativeProcessHostArtifact(
            fixture.artifact,
          );
          const transport = yield* makePosixNativeProcessHostBootstrap({
            targets: [fixture.target],
          }).open(artifact, launchRequest);
          yield* transport.write(
            encodeProcessHostMessage(randomBytes(32), {
              body: launchBody(launchRequest),
              type: processHostMessageType.launch,
            }),
          );
          yield* transport.closeInput;
          return yield* transport.exit;
        }),
      ),
    );
    expect(helperExit).toEqual({ code: 0, signal: noSignal });
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never resumes a stopped Terminal when STARTED cannot flush", async () => {
    const hostPath = join(
      dirname(fixture.artifact.nodeExecutablePath),
      fixture.artifact.basename,
    );
    const hostHandle = await open(hostPath, constants.O_RDONLY);
    const targetHandle = await open("/bin/zsh", constants.O_RDONLY);
    const launchRequest: RegisteredProcessResourceLaunchRequest = {
      ...terminalManagerRequest("terminal_started_flush"),
      selectedTier: "local_user_interactive_terminal",
    };
    const nonce = randomBytes(32);
    const parser = new ProcessHostFrameParser(
      PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
    );
    const observedTypes: number[] = [];
    const child = spawn(hostPath, [], {
      detached: true,
      env: {},
      shell: false,
      stdio: ["pipe", "pipe", "ignore", hostHandle.fd, targetHandle.fd],
    }) as ChildProcessByStdio<Writable, Readable, null>;
    const exit = new Promise<{
      readonly code: null | number;
      readonly signal: null | string;
    }>((resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("exit", (code, signal) => {
        resolveExit({ code, signal });
      });
    });
    try {
      await new Promise<void>((resolvePrepared, rejectPrepared) => {
        child.stdout.on("data", (chunk: Buffer) => {
          try {
            parser.push(chunk).forEach((frame) => {
              const decoded = decodeProcessHostMessage(frame);
              observedTypes.push(decoded.message.type);
              if (decoded.message.type === processHostMessageType.prepared) {
                resolvePrepared();
              }
            });
          } catch (error) {
            rejectPrepared(
              new Error("The PREPARED frame was invalid.", { cause: error }),
            );
          }
        });
        child.stdout.once("error", rejectPrepared);
        child.stdin.write(
          encodeProcessHostMessage(nonce, {
            body: launchBody(launchRequest),
            type: processHostMessageType.launch,
          }),
          (error) => {
            if (error !== null && error !== undefined) {
              rejectPrepared(
                new Error("The LAUNCH write failed.", { cause: error }),
              );
            }
          },
        );
      });
      const helperPid = child.pid;
      if (helperPid === undefined) throw new Error("Missing helper PID.");
      const [targetPid] = await directChildPids(helperPid);
      if (targetPid === undefined) throw new Error("Missing stopped target.");
      await new Promise<void>((resolveClosed) => {
        child.stdout.once("close", resolveClosed);
        child.stdout.destroy();
      });
      await new Promise<void>((resolveWrite, rejectWrite) => {
        child.stdin.write(
          encodeProcessHostMessage(nonce, {
            type: processHostMessageType.start,
          }),
          (error) => {
            if (error === null || error === undefined) resolveWrite();
            else
              rejectWrite(
                new Error("The START write failed.", { cause: error }),
              );
          },
        );
      });
      const helperExit = await Promise.race([
        exit,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => {
            reject(new Error("The native host missed its exit deadline."));
          }, fixtureWaitMilliseconds);
        }),
      ]);
      await Effect.runPromise(waitFor(() => !pidExists(targetPid)));
      expect(helperExit).toEqual({ code: 0, signal: noSignal });
      expect(observedTypes).toEqual([processHostMessageType.prepared]);
      expect(pidExists(targetPid)).toBe(false);
    } finally {
      child.stdin.destroy();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      await Promise.all([hostHandle.close(), targetHandle.close()]);
    }
  }, 10_000);

  it("never resumes a stopped Terminal after control EOF precedes STARTED flush", async () => {
    const marker = join(fixture.root, "terminal-control-eof.marker");
    const terminalId = "terminal_control_eof_starting";
    const hostPath = join(
      dirname(fixture.artifact.nodeExecutablePath),
      fixture.artifact.basename,
    );
    const hostHandle = await open(hostPath, constants.O_RDONLY);
    const targetHandle = await open("/bin/zsh", constants.O_RDONLY);
    const launchRequest: RegisteredProcessResourceLaunchRequest = {
      ...terminalManagerRequest(terminalId),
      arguments_: [
        "-c",
        'printf resumed > "$1"',
        "maia-terminal-control-eof",
        marker,
      ],
      selectedTier: "local_user_interactive_terminal",
    };
    const nonce = randomBytes(32);
    const parser = new ProcessHostFrameParser(
      PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
    );
    const observedTypes: number[] = [];
    const child = spawn(hostPath, [], {
      detached: true,
      env: {},
      shell: false,
      stdio: ["pipe", "pipe", "ignore", hostHandle.fd, targetHandle.fd],
    }) as ChildProcessByStdio<Writable, Readable, null>;
    let targetPid: number | undefined;
    const exit = new Promise<{
      readonly code: null | number;
      readonly signal: null | string;
    }>((resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("exit", (code, signal) => {
        resolveExit({ code, signal });
      });
    });
    const outputEnded = new Promise<void>((resolveOutput, rejectOutput) => {
      child.stdout.once("end", resolveOutput);
      child.stdout.once("error", rejectOutput);
    });
    let deadline: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolvePrepared, rejectPrepared) => {
        child.stdout.on("data", (chunk: Buffer) => {
          try {
            parser.push(chunk).forEach((frame) => {
              const decoded = decodeProcessHostMessage(frame);
              observedTypes.push(decoded.message.type);
              if (decoded.message.type === processHostMessageType.prepared) {
                resolvePrepared();
              }
            });
          } catch (error) {
            rejectPrepared(
              new Error("The native-host output frame was invalid.", {
                cause: error,
              }),
            );
          }
        });
        child.stdin.write(
          encodeProcessHostMessage(nonce, {
            body: launchBody(launchRequest),
            type: processHostMessageType.launch,
          }),
          (error) => {
            if (error !== null && error !== undefined) {
              rejectPrepared(
                new Error("The LAUNCH write failed.", { cause: error }),
              );
            }
          },
        );
      });
      const helperPid = child.pid;
      if (helperPid === undefined) throw new Error("Missing helper PID.");
      [targetPid] = await directChildPids(helperPid);
      if (targetPid === undefined) throw new Error("Missing stopped target.");
      const stoppedTargetPid = targetPid;
      /*
       * Hold the host still while START and the control EOF arrive, so both
       * wait in the pipe at its next poll. Without this the host can flush
       * STARTED before the EOF arrives, a valid order that resumes the
       * Terminal.
       */
      process.kill(helperPid, "SIGSTOP");
      await Effect.runPromise(
        waitFor(async () => {
          const { stdout } = await execFilePromise("/bin/ps", [
            "-o",
            "stat=",
            "-p",
            String(helperPid),
          ]);
          return stdout.trim().startsWith("T");
        }),
      );
      const controlClosed = new Promise<void>((resolveClosed) => {
        child.stdin.once("close", resolveClosed);
      });
      await new Promise<void>((resolveWrite, rejectWrite) => {
        child.stdin.end(
          encodeProcessHostMessage(nonce, {
            type: processHostMessageType.start,
          }),
          (error?: Error | null) => {
            if (error === null || error === undefined) resolveWrite();
            else
              rejectWrite(
                new Error("The START write failed.", { cause: error }),
              );
          },
        );
      });
      await controlClosed;
      process.kill(helperPid, "SIGCONT");
      const boundedCompletion = Promise.all([exit, outputEnded]);
      const completion = await Promise.race([
        boundedCompletion,
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => {
            reject(new Error("The native host missed its exit deadline."));
          }, fixtureWaitMilliseconds);
        }),
      ]);
      await Effect.runPromise(waitFor(() => !pidExists(stoppedTargetPid)));
      expect(completion[0]).toEqual({ code: 0, signal: noSignal });
      expect(observedTypes).toContain(processHostMessageType.prepared);
      expect(observedTypes).not.toContain(processHostMessageType.started);
      expect(pidExists(stoppedTargetPid)).toBe(false);
      await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
      child.stdin.destroy();
      child.stdout.destroy();
      if (targetPid !== undefined && pidExists(targetPid)) {
        await Effect.runPromise(stopFixturePid(targetPid));
      }
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      await Promise.all([hostHandle.close(), targetHandle.close()]);
    }
  }, 10_000);

  it("cleans a running cooperative tree after parent control EOF", async () => {
    const pidFile = join(fixture.root, "parent-eof-tree.pids");
    const launchRequest = request(["tree", pidFile]);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const artifact = yield* openNativeProcessHostArtifact(
            fixture.artifact,
          );
          const transport = yield* makePosixNativeProcessHostBootstrap({
            targets: [fixture.target],
          }).open(artifact, launchRequest);
          const nonce = randomBytes(32);
          const prepared = yield* Deferred.make<true>();
          const started = yield* Deferred.make<true>();
          const exited = yield* Deferred.make<true>();
          const cleanup = yield* Deferred.make<ProcessHostCleanupProof>();
          const parser = new ProcessHostFrameParser(
            PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
          );
          const reader = yield* Stream.runForEach(transport.read, (chunk) =>
            Effect.forEach(
              parser.push(chunk),
              (frame) =>
                Effect.gen(function* () {
                  const decoded = decodeProcessHostMessage(frame);
                  if (!Buffer.from(decoded.nonce).equals(nonce)) {
                    return yield* Effect.fail(
                      makeNodeRuntimeError(
                        "frame_invalid",
                        "The native host returned the wrong launch nonce.",
                      ),
                    );
                  }
                  if (
                    decoded.message.type === processHostMessageType.prepared
                  ) {
                    yield* Deferred.succeed(prepared, true);
                  }
                  if (decoded.message.type === processHostMessageType.started) {
                    yield* Deferred.succeed(started, true);
                  }
                  if (decoded.message.type === processHostMessageType.exit) {
                    yield* Deferred.succeed(exited, true);
                  }
                  if (decoded.message.type === processHostMessageType.cleanup) {
                    yield* Deferred.succeed(cleanup, decoded.message.body);
                  }
                }),
              { discard: true },
            ),
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                parser.finish();
              }),
            ),
            Effect.forkChild,
          );

          yield* transport.write(
            encodeProcessHostMessage(nonce, {
              body: launchBody(launchRequest),
              type: processHostMessageType.launch,
            }),
          );
          yield* withinTestDeadline("PREPARED", Deferred.await(prepared));
          yield* transport.write(
            encodeProcessHostMessage(nonce, {
              type: processHostMessageType.start,
            }),
          );
          yield* withinTestDeadline("STARTED", Deferred.await(started));
          const pids = yield* readPids(pidFile);
          yield* transport.closeInput;
          const proof = yield* withinTestDeadline(
            "CLEANUP after control EOF",
            Effect.raceFirst(
              Deferred.await(cleanup),
              Fiber.join(reader).pipe(
                Effect.andThen(transport.exit),
                Effect.flatMap((helperExit) =>
                  Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      `The native-host reader ended before CLEANUP (${String(helperExit.code)}/${String(helperExit.signal)}).`,
                    ),
                  ),
                ),
              ),
            ),
          );
          yield* withinTestDeadline(
            "EXIT after control EOF",
            Deferred.await(exited),
          );
          const helperExit = yield* withinTestDeadline(
            "helper exit after control EOF",
            transport.exit,
          );
          yield* withinTestDeadline(
            "reader completion after control EOF",
            Fiber.join(reader),
          );
          yield* waitFor(() => pids.every((pid) => !pidExists(pid)));
          return { helperExit, pids, proof };
        }),
      ).pipe(Effect.timeout("10 seconds")),
    );

    expect(result.helperExit).toEqual({ code: 0, signal: noSignal });
    expect(result.pids).toHaveLength(3);
    expect(result.proof).toBe("cooperative_group_complete");
    expect(result.pids.every((pid) => !pidExists(pid))).toBe(true);
  }, 15_000);

  it("fails closed on malformed and oversized native control frames", async () => {
    const malformed = Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES);
    PROCESS_HOST_PROTOCOL_MAGIC.copy(malformed);
    malformed.writeUInt16BE(PROCESS_HOST_PROTOCOL_VERSION, 8);
    malformed.writeUInt16BE(processHostMessageType.launch, 10);
    malformed.writeUInt32BE(0, 12);
    randomBytes(32).copy(malformed, 16);
    malformed[0] = 0;

    const oversized = Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES);
    PROCESS_HOST_PROTOCOL_MAGIC.copy(oversized);
    oversized.writeUInt16BE(PROCESS_HOST_PROTOCOL_VERSION, 8);
    oversized.writeUInt16BE(processHostMessageType.launch, 10);
    oversized.writeUInt32BE(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1, 12);
    randomBytes(32).copy(oversized, 16);

    await Promise.all(
      [malformed, oversized].map(async (frame) => {
        const helperExit = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const artifact = yield* openNativeProcessHostArtifact(
                fixture.artifact,
              );
              const transport = yield* makePosixNativeProcessHostBootstrap({
                targets: [fixture.target],
              }).open(artifact, request(["descriptors"]));
              yield* transport.write(frame);
              yield* transport.closeInput;
              return yield* transport.exit;
            }),
          ),
        );
        expect(helperExit.code).not.toBe(0);
        expect(helperExit.signal).toBe(noSignal);
      }),
    );
  });

  // The target writes its bytes and ends at once; the host reads one chunk a
  // round, and observes the exit with most of that output still in the pipe.
  // A 1 byte chunk needs more reads than the outbound queue holds chunks.
  it.each([
    { chunkBytes: 1024, written: 48 * 1024 },
    { chunkBytes: 1, written: 1024 },
  ])(
    "delivers every byte a target wrote before it exited ahead of its exit ($written bytes in $chunkBytes byte chunks)",
    async ({ chunkBytes, written }) => {
      const result = await Effect.runPromise(
        Effect.scoped(
          NativeProcessHostAdapter.use((adapter) =>
            Effect.gen(function* () {
              const process_ = yield* adapter.launch({
                registerPrepared: () =>
                  Effect.succeed({ treeId: "darwin_native_burst" }),
                request: request(["burst", String(written)], {
                  streamLimits: {
                    maximumDataChunkBytes: chunkBytes,
                    maximumPendingInputBytes: 64 * 1024,
                    maximumPendingOutputBytes: 256 * 1024,
                  },
                }),
                targetTriple: "darwin-arm64",
              });
              const stdout = yield* collectText(process_.standardOutput).pipe(
                Effect.forkChild,
              );
              return {
                cleanup: yield* process_.cleanup,
                exit: yield* process_.exit,
                stdoutBytes: (yield* Fiber.join(stdout)).length,
              };
            }),
          ),
        ).pipe(Effect.provide(adapterLayer()), Effect.timeout("5 seconds")),
      );
      expect(result).toEqual({
        cleanup: { proof: "cooperative_group_complete", state: "clean" },
        exit: { code: 0, signal: noSignal, state: "exited" },
        stdoutBytes: written,
      });
    },
  );

  it("bounds output pressure and terminates the producer", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_flood" }),
              request: request(["flood"], {
                streamLimits: {
                  maximumDataChunkBytes: 16 * 1024,
                  maximumPendingInputBytes: 64 * 1024,
                  maximumPendingOutputBytes: 32 * 1024,
                },
              }),
              targetTriple: "darwin-arm64",
            });
            const cleanup = yield* process_.cleanup;
            const exit = yield* process_.exit;
            const output = yield* Effect.result(
              collectText(process_.standardOutput),
            );
            return { cleanup, exit, output };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer()), Effect.timeout("5 seconds")),
    );
    expect(result.cleanup).toEqual({
      proof: "cooperative_group_complete",
      state: "clean",
    });
    expect(
      result.exit.state === "exited" || result.exit.state === "failed",
    ).toBe(true);
    expect(result.output._tag).toBe("Failure");
    if (result.output._tag === "Failure") {
      expect(["saturated", "transport_failed"]).toContain(
        result.output.failure.code,
      );
    }
  });
});
