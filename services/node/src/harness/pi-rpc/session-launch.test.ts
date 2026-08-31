import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyPiRpcIntegration,
  planPiRpcIntegration,
} from "../../integration-authorization/pi-rpc-application.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import type {
  ManagedProcess,
  PiRpcLaunchAuthorization,
  ProcessLaunchAuthorization,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract.js";
import {
  managerLayer,
  supportsDarwinHost,
  waitForActiveCount,
} from "../../runtime/process/resource/darwin-native-host.integration-support.js";
import {
  hasAuthorizedSpawn,
  type ProcessResourceManagerAuthorizedSpawn,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerRevokePiRpcAuthorization,
} from "../../runtime/process/resource/internal-spawn.js";
import { ProcessResourceManager } from "../../runtime/process/resource/service.js";
import type { ResolvedProfilePaths } from "../../runtime/profile-paths.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/node-database.js";
import type { InstalledHarnessScannerService } from "../installed/scan.js";

import { buildPiRpcLaunchPlan } from "./contract.js";
import type { PiRpcConversation } from "./conversation.js";
import {
  PI_RPC_MAX_SESSION_FILE_BYTES,
  piRpcSessionLaunchInternals,
} from "./session-launch.js";

const roots: string[] = [];
const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");
const installedPiEntry =
  "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
const exactNode = "/opt/homebrew/opt/node@24/bin/node";
const installedPiAvailable =
  supportsDarwinHost &&
  process.version === "v24.19.0" &&
  existsSync(exactNode) &&
  existsSync(installedPiEntry);
const installedPiEvidenceRequested =
  process.env.MAIA_REAL_PI_RPC_EVIDENCE === "1";

const awaitCleanupUnknownAuthorization = Effect.fn(
  "PiRpcSessionTest.awaitCleanupUnknownAuthorization",
)(function* (database: NodeDatabaseResource) {
  const initial = yield* database.showPiRpcIntegrationAuthorization();
  if (initial?.authorization.state === "cleanup_unknown") return initial;
  const poll = Effect.sleep("10 millis").pipe(
    Effect.andThen(database.showPiRpcIntegrationAuthorization()),
  );
  return yield* poll.pipe(
    Effect.repeat({
      times: 49,
      until: (shown) => shown?.authorization.state === "cleanup_unknown",
    }),
  );
});

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-pi-session-launch-")),
  );
  roots.push(root);
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: root,
    transport: "unix",
  };
};

const makePiPackage = async (
  root: string,
  version = "0.84.2",
): Promise<string> => {
  const packageRoot = join(root, "pi-package");
  const entryPath = join(packageRoot, "dist", "cli.js");
  await mkdir(join(packageRoot, "dist"), { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      bin: { pi: "dist/cli.js" },
      name: "@earendil-works/pi-coding-agent",
      version,
    }),
  );
  await writeFile(entryPath, "export {};\n");
  return entryPath;
};

const scannerFor = async (
  entryPath: string,
): Promise<InstalledHarnessScannerService> => {
  const metadata = await stat(entryPath);
  return {
    resolvePiForAuthorization: () =>
      Effect.succeed({
        executable: {
          device: metadata.dev.toString(),
          executableName: "pi",
          inode: metadata.ino.toString(),
          path: entryPath,
          sizeBytes: metadata.size.toString(),
        },
        state: "resolved",
      }),
    scan: () => Effect.succeed([]),
  };
};

const cleanupUnknownProcess = (
  authorization: PiRpcLaunchAuthorization,
): ManagedProcess => ({
  capability: {} as ManagedProcess["capability"],
  control: "process",
  exit: Effect.never,
  latestSnapshot: Effect.never,
  recentSnapshots: Effect.never,
  samplingDiagnostics: Effect.never,
  standardError: Stream.empty,
  standardInput: {
    close: Effect.void,
    write: () => Effect.void,
  },
  standardOutput: Stream.make(new TextEncoder().encode("{bad-json}\n")),
  terminate: authorization.onTreeSettled("cleanup_unknown").pipe(
    Effect.as({
      reason: "cleanup_unknown" as const,
      state: "unknown" as const,
    }),
  ),
  treeId: "tree_pi_session_cleanup_unknown",
});

const cleanupUnknownManager = (
  onRevoke: (authorizationRevision: string) => void = () => void 0,
): ProcessResourceManagerService => {
  const authorizedSpawn: ProcessResourceManagerAuthorizedSpawn = (
    _request: ProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) => {
    const piRpc = authorization?.piRpc;
    if (piRpc === undefined) {
      return Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The fake manager requires Pi RPC launch authority.",
        ),
      );
    }
    return piRpc
      .onPreparedToStart("tree_pi_session_cleanup_unknown")
      .pipe(Effect.as(cleanupUnknownProcess(piRpc)));
  };
  return {
    activeCount: Effect.succeed(0),
    health: Effect.never,
    [processResourceManagerAuthorizedSpawn]: authorizedSpawn,
    [processResourceManagerRevokePiRpcAuthorization]: (
      authorizationRevision: string,
    ) =>
      Effect.sync(() => {
        onRevoke(authorizationRevision);
        return { matchedTrees: 1, state: "clean" as const };
      }),
    refresh: Effect.void,
    spawn: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The public process spawn path is unavailable in this test.",
        ),
      ),
  } as ProcessResourceManagerService;
};

type LaunchHook = (
  request: ProcessResourceLaunchRequest,
  authorization: PiRpcLaunchAuthorization,
) => Effect.Effect<ManagedProcess, ReturnType<typeof makeNodeRuntimeError>>;

const hookedFailureManager = (
  hook: LaunchHook,
): ProcessResourceManagerService => {
  const authorizedSpawn: ProcessResourceManagerAuthorizedSpawn = (
    request,
    authorization,
  ) => {
    const piRpc = authorization?.piRpc;
    if (piRpc === undefined) {
      return Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The fake manager requires Pi RPC launch authority.",
        ),
      );
    }
    return hook(request, piRpc);
  };
  return {
    activeCount: Effect.succeed(0),
    health: Effect.never,
    [processResourceManagerAuthorizedSpawn]: authorizedSpawn,
    refresh: Effect.void,
    spawn: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The public process spawn path is unavailable in this test.",
        ),
      ),
  } as ProcessResourceManagerService;
};

const noTurns = {
  claimNext: () => Effect.succeed<undefined>(void 0),
  onCompleted: () => Effect.void,
  onFailed: () => Effect.void,
  onInterrupted: () => Effect.void,
  onStarted: () => Effect.void,
} as const;

const startInput = (nodePrivateRoot: string, commandId: string) => ({
  commandId,
  nodePrivateRoot,
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" as const },
  sessionId: `session_${commandId}`,
  turns: noTurns,
  workspaceId: "workspace_pi_session_launch",
});

const authorize = async (
  database: NodeDatabaseResource,
  installedHarnesses: InstalledHarnessScannerService,
  manager: ProcessResourceManagerService,
): Promise<void> => {
  const application = { database, installedHarnesses, manager };
  const plan = await Effect.runPromise(
    planPiRpcIntegration(application, {
      commandId: "command_pi_session_cleanup_plan",
      requestDigest: digest("pi session cleanup plan"),
    }),
  );
  await Effect.runPromise(
    applyPiRpcIntegration(application, {
      commandId: "command_pi_session_cleanup_apply",
      planId: plan.planId,
      requestDigest: digest("pi session cleanup apply"),
    }),
  );
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("Pi RPC session launch permit lifecycle", () => {
  it.runIf(installedPiAvailable && installedPiEvidenceRequested)(
    "starts and resumes the exact installed Pi session without a prompt or model turn",
    async () => {
      const paths = await makePaths();
      expect(await realpath(process.execPath)).toBe(await realpath(exactNode));
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const installedHarnesses = await scannerFor(installedPiEntry);
      const nodePrivateRoot = join(paths.runtimeDirectory, "private");
      await mkdir(nodePrivateRoot, { mode: 0o700 });
      const applicationInput = {
        commandId: "command_pi_installed_session_start",
        nodePrivateRoot,
        onFailed: () => Effect.void,
        onStarted: () => Effect.void,
        request: { kind: "start" as const },
        sessionId: "session_pi_installed_no_model",
        turns: noTurns,
        workspaceId: "workspace_pi_installed_no_model",
      };

      const proof = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              if (!hasAuthorizedSpawn(manager)) {
                return yield* Effect.die("authorized spawn unavailable");
              }
              let launchFailure: unknown;
              const observedManager: ProcessResourceManagerService & {
                readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
              } = {
                activeCount: manager.activeCount,
                health: manager.health,
                [processResourceManagerAuthorizedSpawn]: (
                  request: ProcessResourceLaunchRequest,
                  authorization?: ProcessLaunchAuthorization,
                ) =>
                  manager[processResourceManagerAuthorizedSpawn](
                    request,
                    authorization,
                  ).pipe(
                    Effect.tapError((error) =>
                      Effect.sync(() => {
                        launchFailure = error;
                      }),
                    ),
                  ),
                refresh: manager.refresh,
                spawn: manager.spawn,
              };
              yield* planPiRpcIntegration(
                { database, installedHarnesses, manager: observedManager },
                {
                  commandId: "command_pi_installed_plan",
                  requestDigest: digest("pi installed plan"),
                },
              ).pipe(
                Effect.flatMap((plan) =>
                  applyPiRpcIntegration(
                    { database, installedHarnesses, manager: observedManager },
                    {
                      commandId: "command_pi_installed_apply",
                      planId: plan.planId,
                      requestDigest: digest("pi installed apply"),
                    },
                  ),
                ),
              );
              const firstResult = yield* Effect.result(
                Effect.scoped(
                  piRpcSessionLaunchInternals
                    .openAuthorizedSession(
                      {
                        database,
                        installedHarnesses,
                        manager: observedManager,
                      },
                      applicationInput,
                    )
                    .pipe(
                      Effect.flatMap((opened) =>
                        opened.conversation.getState.pipe(
                          Effect.map((state) => ({
                            activation: opened.conversation.activation,
                            state,
                          })),
                        ),
                      ),
                    ),
                ),
              );
              if (firstResult._tag === "Failure") {
                return yield* Effect.die(
                  new Error(
                    `installed Pi session launch failed: ${
                      launchFailure instanceof Error
                        ? `${launchFailure.name}: ${launchFailure.message}`
                        : JSON.stringify(launchFailure)
                    }`,
                    { cause: firstResult.failure },
                  ),
                );
              }
              const first = firstResult.success;
              yield* waitForActiveCount(manager, 0);
              const second = yield* Effect.scoped(
                piRpcSessionLaunchInternals
                  .openAuthorizedSession(
                    { database, installedHarnesses, manager: observedManager },
                    {
                      ...applicationInput,
                      commandId: "command_pi_installed_session_resume",
                      request: {
                        kind: "resume",
                        runtimeSessionId: first.activation.sessionId,
                        runtimeThreadId: first.activation.sessionFile,
                      },
                    },
                  )
                  .pipe(
                    Effect.flatMap((opened) =>
                      opened.conversation.getState.pipe(
                        Effect.map((state) => ({
                          activation: opened.conversation.activation,
                          state,
                        })),
                      ),
                    ),
                  ),
              );
              yield* waitForActiveCount(manager, 0);
              return { first, second };
            }),
          ),
        ).pipe(Effect.provide(managerLayer())),
      );

      expect(proof.first.activation.promptReplay).toBe("never");
      expect(proof.second.activation).toEqual({
        ...proof.first.activation,
        kind: "resume",
      });
      expect(proof.first.state).toMatchObject({
        isStreaming: false,
        messageCount: 0,
        pendingMessageCount: 0,
        sessionFile: proof.first.activation.sessionFile,
        sessionId: proof.first.activation.sessionId,
      });
      expect(proof.second.state).toMatchObject({
        isStreaming: false,
        messageCount: 0,
        pendingMessageCount: 0,
        sessionFile: proof.first.activation.sessionFile,
        sessionId: proof.first.activation.sessionId,
        sessionName: `Maia session ${proof.first.activation.sessionId}`,
      });
      const sessionText = await readFile(
        proof.first.activation.sessionFile,
        "utf8",
      );
      const lines = sessionText
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { readonly type: string });
      expect(lines.map((line) => line.type)).toEqual([
        "session",
        "thinking_level_change",
        "session_info",
        "thinking_level_change",
      ]);
      const sqlite = new DatabaseSync(paths.databasePath, { readOnly: true });
      expect(
        sqlite
          .prepare(
            `SELECT owner_kind AS ownerKind, state, terminal_reason AS terminalReason
             FROM pi_rpc_authorization_permits
             ORDER BY sequence`,
          )
          .all(),
      ).toEqual([
        {
          ownerKind: "pi-rpc-session",
          state: "terminal",
          terminalReason: "completed",
        },
        {
          ownerKind: "pi-rpc-session",
          state: "terminal",
          terminalReason: "completed",
        },
      ]);
      sqlite.close();
      await Effect.runPromise(database.release);
    },
    30_000,
  );

  it.runIf(process.platform === "darwin")(
    "runs startup recovery on database reopen before exposing Pi authority",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory);
      const installedHarnesses = await scannerFor(entryPath);
      const manager = cleanupUnknownManager();
      await authorize(database, installedHarnesses, manager);
      const shown = await Effect.runPromise(
        database.showPiRpcIntegrationAuthorization(),
      );
      if (shown === undefined) throw new TypeError("authorization missing");
      const authorization = shown.authorization;
      const issued = await Effect.runPromise(
        database.issuePiRpcIntegrationPermit({
          authorizationRevision: authorization.revision,
          closureSha256: authorization.artifact.closureSha256,
          commandId: "command_pi_reopen_issue",
          entrySha256: authorization.artifact.entrySha256,
          fenceId: "fence_pi_reopen",
          interpreterSha256: authorization.artifact.interpreterSha256,
          ownerKind: "pi-rpc-session",
          permitId: "permit_pi_reopen",
          policy: {
            adapterVersion: authorization.adapterVersion,
            conversationPolicyRevision:
              authorization.conversationPolicyRevision,
            vouchPolicyRevision: authorization.vouchPolicyRevision,
          },
          requestDigest: digest("pi reopen issue"),
          runtimeSessionId: "runtime_pi_reopen",
          scopeCommandId: "scope_pi_reopen",
        }),
      );
      await Effect.runPromise(
        database.dispatchPiRpcIntegrationPermit({
          commandId: "command_pi_reopen_dispatch",
          permitId: issued.permit.id,
          requestDigest: digest("pi reopen dispatch"),
        }),
      );
      await Effect.runPromise(database.release);

      const restarted = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      expect(
        await Effect.runPromise(restarted.showPiRpcIntegrationAuthorization()),
      ).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "cleanup_unknown" },
        revokingUnsettledPermits: 0,
      });
      const sqlite = new DatabaseSync(paths.databasePath, { readOnly: true });
      expect(
        sqlite
          .prepare(
            `SELECT state, terminal_reason AS terminalReason
             FROM pi_rpc_authorization_permits
             WHERE permit_id = ?`,
          )
          .get(issued.permit.id),
      ).toEqual({ state: "terminal", terminalReason: "cleanup_unknown" });
      sqlite.close();
      await Effect.runPromise(restarted.release);
    },
  );

  it.runIf(process.platform === "darwin")(
    "prepares a strict v3 file and binds fresh launch to exact --session authority",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory);
      const installedHarnesses = await scannerFor(entryPath);
      let launched:
        | undefined
        | {
            readonly authorization: PiRpcLaunchAuthorization;
            readonly request: ProcessResourceLaunchRequest;
          };
      const manager = hookedFailureManager((request, authorization) => {
        launched = { authorization, request };
        return authorization
          .onLaunchFailed("failed")
          .pipe(
            Effect.andThen(
              Effect.fail(
                makeNodeRuntimeError(
                  "path_invalid",
                  "The capture manager does not start a process.",
                ),
              ),
            ),
          );
      });
      await authorize(database, installedHarnesses, manager);
      const nodePrivateRoot = join(paths.runtimeDirectory, "private");
      await mkdir(nodePrivateRoot, { mode: 0o700 });

      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.result(
            piRpcSessionLaunchInternals.openAuthorizedSession(
              { database, installedHarnesses, manager },
              startInput(nodePrivateRoot, "pi_session_prepared"),
            ),
          ),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (launched === undefined)
        throw new TypeError("launch was not captured");
      const sessionFile =
        launched.authorization.nativeSession.activation.sessionFile;
      if (sessionFile === undefined)
        throw new TypeError("session file was not bound");
      const metadata = await stat(sessionFile);
      const text = await readFile(sessionFile, "utf8");
      expect(metadata.mode & 0o777).toBe(0o600);
      expect(text.endsWith("\n")).toBe(true);
      expect(text.trim().split("\n")).toHaveLength(1);
      expect(JSON.parse(text)).toEqual({
        cwd: join(
          nodePrivateRoot,
          "harness",
          "pi-rpc",
          launched.authorization.nativeSession.id,
        ),
        id: launched.authorization.nativeSession.id,
        timestamp: expect.stringMatching(/Z$/u),
        type: "session",
        version: 3,
      });
      expect(launched.authorization.nativeSession.activation).toEqual({
        kind: "fresh",
        sessionFile,
      });
      expect(launched.request.arguments_).toContain("--session");
      expect(launched.request.arguments_).toContain(sessionFile);
      expect(launched.request.arguments_).not.toContain("--session-id");
      expect(launched.request.owner).toMatchObject({
        kind: "pi-rpc-session",
        sessionId: "session_pi_session_prepared",
        workspaceId: "workspace_pi_session_launch",
      });
      expect(launched.request.repositoryAuthority).toBeUndefined();
      await Effect.runPromise(database.release);
    },
  );

  it.runIf(process.platform === "darwin")(
    "denies PREPARED to START when the bound fresh inode is replaced",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory);
      const installedHarnesses = await scannerFor(entryPath);
      let preparedFailure: unknown;
      const manager = hookedFailureManager((_request, authorization) => {
        const sessionFile = authorization.nativeSession.activation.sessionFile;
        if (sessionFile === undefined) {
          return Effect.fail(
            makeNodeRuntimeError("path_invalid", "missing file"),
          );
        }
        return Effect.gen(function* () {
          const bytes = yield* Effect.promise(() => readFile(sessionFile));
          yield* Effect.promise(() =>
            rename(sessionFile, `${sessionFile}.old`),
          );
          yield* Effect.promise(() =>
            writeFile(sessionFile, bytes, { mode: 0o600 }),
          );
          const prepared = yield* Effect.result(
            authorization.onPreparedToStart("tree_replaced_before_start"),
          );
          if (prepared._tag === "Failure") preparedFailure = prepared.failure;
          yield* authorization.onTreeSettled("cleanup_unknown");
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "path_invalid",
              "The replaced session file was denied before START.",
            ),
          );
        });
      });
      await authorize(database, installedHarnesses, manager);
      const nodePrivateRoot = join(paths.runtimeDirectory, "private");
      await mkdir(nodePrivateRoot, { mode: 0o700 });

      await Effect.runPromise(
        Effect.scoped(
          Effect.result(
            piRpcSessionLaunchInternals.openAuthorizedSession(
              { database, installedHarnesses, manager },
              startInput(nodePrivateRoot, "pi_session_replaced"),
            ),
          ),
        ),
      );
      expect(preparedFailure).toMatchObject({ code: "path_invalid" });
      const sqlite = new DatabaseSync(paths.databasePath, { readOnly: true });
      const permit = sqlite
        .prepare(
          `SELECT state, started_at AS startedAt, terminal_reason AS terminalReason
           FROM pi_rpc_authorization_permits`,
        )
        .get() as {
        readonly startedAt: unknown;
        readonly state: string;
        readonly terminalReason: string;
      };
      expect(permit).toMatchObject({
        state: "terminal",
        terminalReason: "cleanup_unknown",
      });
      expect(permit.startedAt).toBeNull();
      expect(
        await Effect.runPromise(database.showPiRpcIntegrationAuthorization()),
      ).toMatchObject({ authorization: { state: "cleanup_unknown" } });
      sqlite.close();
      await Effect.runPromise(database.release);
    },
  );

  it.runIf(process.platform === "darwin")(
    "rejects an oversized resume before issuing or dispatching a permit",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory);
      const installedHarnesses = await scannerFor(entryPath);
      let launched = false;
      const manager = hookedFailureManager(() => {
        launched = true;
        return Effect.fail(
          makeNodeRuntimeError("path_invalid", "unexpected launch"),
        );
      });
      await authorize(database, installedHarnesses, manager);
      const nodePrivateRoot = join(paths.runtimeDirectory, "private");
      await mkdir(nodePrivateRoot, { mode: 0o700 });
      const runtimeSessionId = "native_session_oversized";
      const runtimeRoot = join(
        nodePrivateRoot,
        "harness",
        "pi-rpc",
        runtimeSessionId,
      );
      const sessionDirectory = join(runtimeRoot, "sessions");
      await mkdir(sessionDirectory, { mode: 0o700, recursive: true });
      const timestamp = "2026-08-17T12:00:00.000Z";
      const runtimeThreadId = join(
        sessionDirectory,
        `${timestamp.replaceAll(/[:.]/gu, "-")}_${runtimeSessionId}.jsonl`,
      );
      await writeFile(
        runtimeThreadId,
        `${JSON.stringify({
          cwd: runtimeRoot,
          id: runtimeSessionId,
          timestamp,
          type: "session",
          version: 3,
        })}\n`,
        { mode: 0o600 },
      );
      await truncate(runtimeThreadId, PI_RPC_MAX_SESSION_FILE_BYTES + 1);

      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.result(
            piRpcSessionLaunchInternals.openAuthorizedSession(
              { database, installedHarnesses, manager },
              {
                ...startInput(nodePrivateRoot, "pi_session_oversized"),
                request: {
                  kind: "resume",
                  runtimeSessionId,
                  runtimeThreadId,
                },
              },
            ),
          ),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { reason: "output_limit_exceeded" },
      });
      expect(launched).toBe(false);
      const sqlite = new DatabaseSync(paths.databasePath, { readOnly: true });
      expect(
        sqlite
          .prepare(`SELECT COUNT(*) AS value FROM pi_rpc_authorization_permits`)
          .get(),
      ).toEqual({ value: 0 });
      sqlite.close();
      await Effect.runPromise(database.release);
    },
  );

  it("fails the guarded conversation when the session file is replaced after a turn", async () => {
    const paths = await makePaths();
    const nodePrivateRoot = join(paths.runtimeDirectory, "private");
    await mkdir(nodePrivateRoot, { mode: 0o700 });
    const sessionId = "native_session_post_turn";
    const timestamp = "2026-08-17T12:00:00.000Z";
    const sessionFile = join(
      nodePrivateRoot,
      "harness",
      "pi-rpc",
      sessionId,
      "sessions",
      `${timestamp.replaceAll(/[:.]/gu, "-")}_${sessionId}.jsonl`,
    );
    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionFile, sessionId },
      artifact: {
        entryPath: "/opt/pi/dist/cli.js",
        entrySha256: "a".repeat(64),
        interpreterPath: "/opt/node/bin/node",
        interpreterSha256: "b".repeat(64),
        interpreterVersion: "24.19.0",
        packageClosureSha256: "c".repeat(64),
        packageName: "@earendil-works/pi-coding-agent",
        packageVersion: "0.84.2",
      },
      nodePrivateRoot,
      workingDirectory: join(nodePrivateRoot, "harness", "pi-rpc", sessionId),
    });
    await mkdir(plan.sessionDirectory, { mode: 0o700, recursive: true });
    const identity = await Effect.runPromise(
      piRpcSessionLaunchInternals.materializeFreshSessionFile(plan, timestamp),
    );
    const conversation = {
      abort: () => Effect.never,
      activation: {
        kind: "fresh",
        promptReplay: "never",
        sessionFile,
        sessionId,
      },
      cleanup: Effect.never,
      failure: Effect.never,
      getState: Effect.never,
      processExit: Effect.never,
      prompt: (input: { readonly requestId: string }) =>
        Effect.succeed({
          acceptance: "accepted" as const,
          messageEnd: Effect.never,
          requestId: input.requestId,
          settled: Effect.promise(async () => {
            const bytes = await readFile(sessionFile);
            await rename(sessionFile, `${sessionFile}.old`);
            await writeFile(sessionFile, bytes, { mode: 0o600 });
            return {
              messageEndCount: 1,
              messages: [],
              state: "agent_settled" as const,
            };
          }),
        }),
    } as PiRpcConversation;
    const guarded = await Effect.runPromise(
      piRpcSessionLaunchInternals.bindPersistentSessionGuard(
        conversation,
        plan,
        identity,
      ),
    );
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const prompt = yield* guarded.prompt({
          message: "never sent",
          requestId: "post_turn_guard",
        });
        const settledFailure = yield* Effect.flip(prompt.settled);
        const conversationFailure = yield* Effect.flip(guarded.failure);
        return { conversationFailure, settledFailure };
      }),
    );
    expect(failure).toEqual({
      conversationFailure: expect.objectContaining({
        reason: "protocol_invalid",
      }),
      settledFailure: expect.objectContaining({ reason: "protocol_invalid" }),
    });
  });

  it.runIf(process.platform === "darwin")(
    "rejects an unsupported Pi package before plan creation",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory, "0.84.1");
      const installedHarnesses = await scannerFor(entryPath);
      const manager = cleanupUnknownManager();
      await expect(
        Effect.runPromise(
          planPiRpcIntegration(
            { database, installedHarnesses, manager },
            {
              commandId: "command_pi_wrong_version_plan",
              requestDigest: digest("pi wrong version plan"),
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "resource_not_found" });
      await Effect.runPromise(database.release);
    },
  );

  it.runIf(process.platform === "darwin")(
    "persists cleanup_unknown when a post-START handshake failure cannot prove cleanup",
    async () => {
      const paths = await makePaths();
      const database = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          paths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      const entryPath = await makePiPackage(paths.runtimeDirectory);
      const installedHarnesses = await scannerFor(entryPath);
      let revokedRevision: string | undefined;
      const manager = cleanupUnknownManager((revision) => {
        revokedRevision = revision;
      });
      await authorize(database, installedHarnesses, manager);
      const nodePrivateRoot = join(paths.runtimeDirectory, "private");
      await mkdir(nodePrivateRoot, { mode: 0o700 });

      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* Effect.result(
              piRpcSessionLaunchInternals.openAuthorizedSession(
                { database, installedHarnesses, manager },
                {
                  commandId: "command_pi_session_cleanup_start",
                  nodePrivateRoot,
                  onFailed: () => Effect.void,
                  onStarted: () => Effect.void,
                  request: { kind: "start" },
                  sessionId: "session_pi_cleanup_unknown",
                  turns: {
                    claimNext: () => Effect.succeed<undefined>(void 0),
                    onCompleted: () => Effect.void,
                    onFailed: () => Effect.void,
                    onInterrupted: () => Effect.void,
                    onStarted: () => Effect.void,
                  },
                  workspaceId: "workspace_pi_cleanup_unknown",
                },
              ),
            );
            const shown = yield* awaitCleanupUnknownAuthorization(database);
            return { opened, shown };
          }),
        ),
      );

      const sqlite = new DatabaseSync(paths.databasePath, { readOnly: true });
      const permit = sqlite
        .prepare(
          `SELECT state, terminal_reason AS terminalReason
           FROM pi_rpc_authorization_permits`,
        )
        .get();
      expect(result.opened).toMatchObject({
        _tag: "Failure",
        failure: { reason: "protocol_invalid" },
      });
      expect(permit).toEqual({
        state: "terminal",
        terminalReason: "cleanup_unknown",
      });
      expect(result.shown).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "cleanup_unknown" },
      });
      expect(revokedRevision).toBe(result.shown?.authorization.revision);
      sqlite.close();
      await Effect.runPromise(database.release);
    },
  );
});
