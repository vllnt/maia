import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  nodeApiConnectionDescriptorSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Effect, Fiber, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import { NodeApiServer } from "../runtime/node-api-server.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-request-executor.js";
import type { CodexLaunchAuthorization } from "../runtime/process/resource/contract/contract.js";
import {
  hasAuthorizedSpawn,
  hasInvocationAttachmentOwnerVerification,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerVerifyInvocationAttachmentOwner,
} from "../runtime/process/resource/contract/internal-spawn.js";
import {
  codexFixtureTarget,
  collectText,
  managerLayer,
  noSignal,
  request,
  supportsDarwinHost,
} from "../runtime/process/resource/darwin-native-host.integration-support.js";
import { unavailableProcessResourceManagerHealth } from "../runtime/process/resource/health.js";
import {
  invocationAttachmentProcessOwnerId,
  issueInvocationAttachmentLaunchAuthorization,
} from "../runtime/process/resource/launch/invocation-attachment.js";
import { openInvocationAttachmentNativeLease } from "../runtime/process/resource/launch/invocation-attachment-lease.js";
import { ProcessResourceManager } from "../runtime/process/resource/service.js";
import type { ResolvedProfilePaths } from "../runtime/profile-paths.js";
import {
  applyMigrations,
  configureDatabase,
} from "../storage/schema/migrations.js";
import { quietObservationCommits } from "../testing/observation-commits.js";

import { makeInvocationAttachmentContextResolver } from "./application.js";
import { makeInvocationAttachmentStore } from "./attachment-store.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;
const builtCliPath = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);

const makeDatabase = (recordedAt: string): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 18, recordedAt);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_attached_built', 'Attached built', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      'workspace_attached_built', 'project_attached_built', 'main', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      'session_attached_built', 'workspace_attached_built', 1, 'codex', 'codex',
      'running', 1, '${recordedAt}', '${recordedAt}'
    );
  `);
  return database;
};

const profilePaths = (root: string): ResolvedProfilePaths => {
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  return {
    connectionDescriptorPath: location.connectionDescriptorPath,
    credentialPath: location.credentialPath,
    databasePath: join(location.runtimeDirectory, "maia.sqlite"),
    endpointAddress: location.endpointAddress,
    lockPath: location.lockPath,
    observabilityPath: join(location.runtimeDirectory, "events.ndjson"),
    profile: "default",
    runtimeDirectory: location.runtimeDirectory,
    stateDirectory: location.runtimeDirectory,
    transport: location.transport,
  };
};

const status = (startedAt: string) => ({
  instanceId: "instance_attached_built",
  lifecycle: "ready" as const,
  method: "node.status" as const,
  pid: process.pid,
  processResources: unavailableProcessResourceManagerHealth,
  profile: "default",
  startedAt,
  storage: {
    integrity: "ok" as const,
    journalMode: "wal" as const,
    schemaTag: "maia.node-storage/v18",
    schemaVersion: 18,
  },
});

const publishDiscovery = async (input: {
  readonly origin: string;
  readonly paths: ResolvedProfilePaths;
  readonly startedAt: string;
  readonly token: string;
}): Promise<void> => {
  const { origin, paths, startedAt, token } = input;
  await writeFile(paths.credentialPath, `${token}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const descriptor = nodeApiConnectionDescriptorSchema.parse({
    credentialPath: paths.credentialPath,
    descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: {
      observationPath: NODE_API_OBSERVATION_PATH,
      operationPath: NODE_API_OPERATION_PATH,
      origin,
      transport: "http-websocket",
    },
    instanceId: "instance_attached_built",
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt,
  });
  await writeFile(
    paths.connectionDescriptorPath,
    `${JSON.stringify(descriptor)}\n`,
    { flag: "wx", mode: 0o600 },
  );
};

const codexAuthorization = (): CodexLaunchAuthorization => {
  const target = codexFixtureTarget();
  return {
    authorizationRevision: "attached_context_authorization",
    fenceId: "attached_context_fence",
    onLaunchFailed: () => Effect.void,
    onPreparedToStart: () => Effect.void,
    onTreeSettled: () => Effect.void,
    permitId: "attached_context_permit",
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
  };
};

const digestCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

describeDarwin("built SDK/CLI attached Session context", () => {
  it("uses only explicit FD3 authority and projects no private locator", async () => {
    const recordedAt = new Date().toISOString();
    const database = makeDatabase(recordedAt);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const manager = yield* ProcessResourceManager;
          const server = yield* NodeApiServer;
          if (
            !hasAuthorizedSpawn(manager) ||
            !hasInvocationAttachmentOwnerVerification(manager)
          ) {
            return yield* Effect.die(
              "Expected native manager attachment authority support.",
            );
          }
          const semaphore = Semaphore.makeUnsafe(1);
          const issuanceStore = makeInvocationAttachmentStore({
            database,
            semaphore,
            verifyOwner: () => Effect.void,
          });
          const resolverStore = makeInvocationAttachmentStore({
            database,
            semaphore,
            verifyOwner: (ownerId) =>
              manager[processResourceManagerVerifyInvocationAttachmentOwner](
                ownerId,
              ),
          });
          const root = yield* Effect.promise(() =>
            mkdtemp(join(tmpdir(), "m-ctx-a-")),
          );
          const paths = profilePaths(root);
          yield* Effect.promise(() =>
            mkdir(paths.runtimeDirectory, { mode: 0o700, recursive: true }),
          );
          const token = randomBytes(32).toString("base64url");
          const startedAt = recordedAt;
          const processOwner = {
            commandId: "command_attached_built",
            kind: "codex-session",
            sessionId: "session_attached_built",
            workspaceId: "workspace_attached_built",
          } as const;
          const launchRequest = request(
            [
              "attachment-exec",
              process.execPath,
              builtCliPath,
              "context",
              "show",
              "--attached",
              "--json",
            ],
            {
              environment: {
                ["MAIA_CLI_TEST_MODE"]: "1",
                ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
              },
              owner: processOwner,
            },
          );
          const ownerId = invocationAttachmentProcessOwnerId(processOwner);
          const credential = randomBytes(32);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => credential.fill(0)),
          );
          const issued = yield* issuanceStore.issue({
            allowedActions: ["context.show"],
            credentialDigest: digestCredential(credential),
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            processOwnerId: ownerId,
            sessionId: processOwner.sessionId,
            workspaceId: processOwner.workspaceId,
          });
          const lease = yield* openInvocationAttachmentNativeLease(credential);
          const resolver =
            makeInvocationAttachmentContextResolver(resolverStore);
          const statusEffect = () => Effect.succeed(status(startedAt));
          const nodeApi = yield* server.acquire({
            cursorSigningKey: Buffer.alloc(32, 71),
            database: {
              listObservationRecords: () =>
                Effect.die(new Error("Unexpected observation read.")),
              observationCommits: quietObservationCommits,
              readEventJournalSnapshot: () =>
                Effect.die(new Error("Unexpected observation snapshot.")),
            },
            executeRequest: makeLocalNodeRequestExecutor({
              executeControlRequest: (request_, _commandId, authority) =>
                request_.method === "context.show" && authority !== undefined
                  ? resolver(authority)
                  : Effect.fail(
                      makeNodeRuntimeError(
                        "authentication_failed",
                        "The Invocation attachment is invalid or unavailable.",
                      ),
                    ),
              localCredential: token,
              status: statusEffect,
            }),
            instanceId: "instance_attached_built",
            localCredential: token,
            requestForce: Effect.void,
            requestStop: Effect.void,
          });
          yield* Effect.promise(() =>
            publishDiscovery({
              origin: nodeApi.origin,
              paths,
              startedAt,
              token,
            }),
          );
          const process_ = yield* manager[
            processResourceManagerAuthorizedSpawn
          ](launchRequest, {
            codex: codexAuthorization(),
            invocationAttachment: issueInvocationAttachmentLaunchAuthorization({
              attachmentId: issued.attachmentId,
              lease,
              owner: processOwner,
            }),
          });
          const stdout = yield* collectText(process_.standardOutput).pipe(
            Effect.forkChild,
          );
          const stderr = yield* collectText(process_.standardError).pipe(
            Effect.forkChild,
          );
          if (process_.control !== "process") {
            return yield* Effect.die("Expected an ordinary managed process.");
          }
          const exit = yield* process_.exit;
          const cleanup = yield* process_.terminate;
          const afterSettlement = yield* Effect.result(resolver(credential));
          return {
            afterSettlement,
            cleanup,
            exit,
            root,
            stderr: yield* Fiber.join(stderr),
            stdout: yield* Fiber.join(stdout),
          };
        }),
      ).pipe(
        Effect.provide(NodeApiServer.layer),
        Effect.provide(managerLayer()),
      ),
    );
    try {
      expect(result.exit).toEqual({
        code: 0,
        signal: noSignal,
        state: "exited",
      });
      expect(result.cleanup).toEqual({
        proof: "cooperative_known_descendants_absent",
        state: "clean",
      });
      expect(result.stderr).toBe("");
      expect(result.afterSettlement).toMatchObject({
        _tag: "Failure",
        failure: { code: "authentication_failed" },
      });
      const output = JSON.parse(result.stdout) as unknown;
      expect(output).toEqual({
        ok: true,
        result: {
          actorId: "actor_local_user",
          allowedActions: ["context.show"],
          command: "context.show",
          contextRevision: "1",
          expiresAt: expect.any(String),
          principal: { id: "session_attached_built", kind: "session" },
          related: {
            sessionId: "session_attached_built",
            workspaceId: "workspace_attached_built",
          },
        },
      });
      expect(result.stdout).not.toMatch(
        /credential|sha256:|attachment_|process_owner|locator|descriptor|\.sock/u,
      );
    } finally {
      await rm(result.root, { force: true, recursive: true });
      database.close();
    }
  }, 20_000);
});
