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
import { Effect, Fiber, type Scope, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { executeLocalControlRequest } from "../../../application/index.js";
import {
  makeInvocationAttachmentResolver,
  makeInvocationAttachmentStore,
  revokeActiveInvocationSessionAttachments,
} from "../../../invocation-context/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import { NodeApiServer } from "../../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../../runtime/node-api/request/index.js";
import {
  type CodexLaunchAuthorization,
  hasAuthorizedSpawn,
  hasInvocationAttachmentOwnerVerification,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerVerifyInvocationAttachmentOwner,
} from "../../../runtime/process/resource/contract/index.js";
import {
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../../runtime/process/resource/index.js";
import {
  invocationAttachmentProcessOwnerId,
  issueInvocationAttachmentLaunchAuthorization,
  openInvocationAttachmentNativeLease,
} from "../../../runtime/process/resource/launch/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { builtNodeHomeEnvironment } from "../../../testing/built-node-environment.js";
import {
  codexFixtureTarget,
  collectText,
  managerLayer,
  request,
  supportsDarwinHost,
} from "../../../testing/darwin-native-host.js";
import { seedSessionTestProject } from "../../../testing/database.js";
import { quietObservationCommits } from "../../../testing/observation-commits.js";

import { createSessionMailbox } from "./mailbox.js";
import { makeSessionMailboxDatabaseOperations } from "./operations.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;
const builtCliPath = fileURLToPath(
  new URL("../../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const recordedAt = "2026-08-21T00:00:00.000Z";
const encoder = new TextEncoder();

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

const seedDatabase = (database: DatabaseSync): void => {
  seedSessionTestProject(database, "project_s1", { name: "S1", recordedAt });
  seedSessionTestProject(database, "project_s2", { name: "S2", recordedAt });
  database.exec(`
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES
      ('workspace_s1', 'project_s1', 'main', 'local-main', 'ready', 1, '${recordedAt}', '${recordedAt}'),
      ('workspace_other', 'project_s2', 'other', 'local-main', 'ready', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES
      ('session_sender', 'workspace_s1', 1, 'pi', 'pi-rpc', 'running', 1, '${recordedAt}', '${recordedAt}'),
      ('session_recipient', 'workspace_s1', 1, 'pi', 'pi-rpc', 'running', 1, '${recordedAt}', '${recordedAt}'),
      ('session_other', 'workspace_other', 1, 'pi', 'pi-rpc', 'running', 1, '${recordedAt}', '${recordedAt}');
  `);
  [
    { sessionId: "session_sender", workspaceId: "workspace_s1" },
    { sessionId: "session_recipient", workspaceId: "workspace_s1" },
    { sessionId: "session_other", workspaceId: "workspace_other" },
  ].forEach((input) => {
    createSessionMailbox(database, { ...input, recordedAt });
  });
};

const nodeStatus = () => ({
  instanceId: "instance_s1_built",
  lifecycle: "ready" as const,
  method: "node.status" as const,
  pid: process.pid,
  processResources: unavailableProcessResourceManagerHealth,
  profile: "default",
  startedAt: recordedAt,
  storage: {
    integrity: "ok" as const,
    journalMode: "wal" as const,
    schemaTag: "maia.node-storage/v19",
    schemaVersion: 19,
  },
});

const publishDiscovery = async (
  paths: ResolvedProfilePaths,
  token: string,
  origin: string,
): Promise<void> => {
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
    instanceId: "instance_s1_built",
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: recordedAt,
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
    authorizationRevision: "s1_authorization",
    fenceId: "s1_fence",
    onLaunchFailed: () => Effect.void,
    onPreparedToStart: () => Effect.void,
    onTreeSettled: () => Effect.void,
    permitId: "s1_permit",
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

type AttachedCommand = {
  readonly action:
    "session.inbox.ack" | "session.inbox.check" | "session.message.send";
  readonly arguments_: readonly string[];
  readonly body?: string;
  readonly commandId: string;
  readonly revokeBeforeLaunch?: boolean;
  readonly sessionId: string;
  readonly workspaceId: string;
};

type AttachedCommandResult = {
  readonly activeAfter: number;
  readonly credentialMarker: string;
  readonly exitCode?: number;
  readonly stderr: string;
  readonly stdout: string;
};

const controlServices = (
  database: NodeDatabaseResource,
  resolve: ReturnType<typeof makeInvocationAttachmentResolver>,
): Parameters<typeof executeLocalControlRequest>[0] =>
  ({
    database,
    invocationAttachment: resolve,
    profile: "default",
  }) as Parameters<typeof executeLocalControlRequest>[0];

const launchAttachedCli = Effect.fn("S1Test.launchAttachedCli")(
  function* (input: {
    readonly command: AttachedCommand;
    readonly database: DatabaseSync;
    readonly paths: ResolvedProfilePaths;
    readonly root: string;
    readonly store: ReturnType<typeof makeInvocationAttachmentStore>;
  }): Effect.fn.Return<
    AttachedCommandResult,
    unknown,
    ProcessResourceManager | Scope.Scope
  > {
    const manager = yield* ProcessResourceManager;
    if (
      !hasAuthorizedSpawn(manager) ||
      !hasInvocationAttachmentOwnerVerification(manager)
    )
      return yield* Effect.die("Expected private native attachment support.");
    const owner = {
      commandId: input.command.commandId,
      kind: "codex-session" as const,
      sessionId: input.command.sessionId,
      workspaceId: input.command.workspaceId,
    };
    const credential = randomBytes(32);
    const credentialMarker = credential.toString("base64url");
    const attachment = yield* input.store.issue({
      allowedActions: [input.command.action],
      credentialDigest: digestCredential(credential),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      processOwnerId: invocationAttachmentProcessOwnerId(owner),
      sessionId: owner.sessionId,
      workspaceId: owner.workspaceId,
    });
    if (input.command.revokeBeforeLaunch === true)
      yield* input.store.revoke(attachment.attachmentId, attachment.revision);
    const lease = yield* openInvocationAttachmentNativeLease(credential);
    credential.fill(0);
    const process_ = yield* manager[processResourceManagerAuthorizedSpawn](
      request(
        [
          "attachment-exec",
          process.execPath,
          builtCliPath,
          ...input.command.arguments_,
          "--json",
        ],
        {
          environment: {
            ...builtNodeHomeEnvironment(
              join(input.root, "cli-home"),
              input.root,
            ),
            ["MAIA_TEST_MODE"]: "1",
          },
          owner,
        },
      ),
      {
        codex: codexAuthorization(),
        invocationAttachment: issueInvocationAttachmentLaunchAuthorization({
          attachmentId: attachment.attachmentId,
          lease,
          owner,
        }),
      },
    );
    const stdout = yield* collectText(process_.standardOutput).pipe(
      Effect.forkChild,
    );
    const stderr = yield* collectText(process_.standardError).pipe(
      Effect.forkChild,
    );
    if (process_.control !== "process")
      return yield* Effect.die("Expected ordinary process.");
    if (process_.standardInput !== undefined) {
      if (input.command.body !== undefined)
        yield* process_.standardInput.write(encoder.encode(input.command.body));
      yield* process_.standardInput.close;
    }
    const exit = yield* process_.exit;
    yield* process_.terminate;
    return {
      activeAfter: yield* manager.activeCount,
      credentialMarker,
      ...(exit.state === "exited" && exit.code !== null
        ? { exitCode: exit.code }
        : {}),
      stderr: yield* Fiber.join(stderr),
      stdout: yield* Fiber.join(stdout),
    };
  },
);

const runAttachedCommand = async (input: {
  readonly command: AttachedCommand;
  readonly paths: ResolvedProfilePaths;
  readonly root: string;
}): Promise<AttachedCommandResult> => {
  const database = new DatabaseSync(input.paths.databasePath);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
  revokeActiveInvocationSessionAttachments(database, recordedAt);
  await Promise.all([
    rm(input.paths.connectionDescriptorPath, { force: true }),
    rm(input.paths.credentialPath, { force: true }),
  ]);
  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const manager = yield* ProcessResourceManager;
          const server = yield* NodeApiServer;
          if (!hasInvocationAttachmentOwnerVerification(manager))
            return yield* Effect.die(
              "Expected native attachment owner verification.",
            );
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
          const mailbox = makeSessionMailboxDatabaseOperations(
            database,
            semaphore,
          );
          const services = controlServices(
            mailbox as NodeDatabaseResource,
            makeInvocationAttachmentResolver(resolverStore),
          );
          const token = randomBytes(32).toString("base64url");
          const status = () => Effect.succeed(nodeStatus());
          const nodeApi = yield* server.acquire({
            cursorSigningKey: Buffer.alloc(32, 72),
            database: {
              listObservationRecords: () =>
                Effect.die(new Error("Unexpected observation read.")),
              observationCommits: quietObservationCommits,
              readEventJournalSnapshot: () =>
                Effect.die(new Error("Unexpected observation snapshot.")),
            },
            executeRequest: makeLocalNodeRequestExecutor({
              executeControlRequest: (request_, commandId, credential) =>
                executeLocalControlRequest(services, request_, {
                  commandId,
                  ...(credential === undefined
                    ? {}
                    : { invocationCredential: credential }),
                }).pipe(
                  Effect.provideService(
                    RepositoryInspector,
                    {} as RepositoryInspector["Service"],
                  ),
                ),
              localCredential: token,
              status,
            }),
            instanceId: "instance_s1_built",
            localCredential: token,
            requestForce: Effect.void,
            requestStop: Effect.void,
          });
          yield* Effect.promise(() =>
            publishDiscovery(input.paths, token, nodeApi.origin),
          );
          return yield* launchAttachedCli({
            command: input.command,
            database,
            paths: input.paths,
            root: input.root,
            store: issuanceStore,
          });
        }),
      ).pipe(
        Effect.provide(NodeApiServer.layer),
        Effect.provide(managerLayer()),
      ),
    );
  } finally {
    database.close();
    await Promise.all([
      rm(input.paths.connectionDescriptorPath, { force: true }),
      rm(input.paths.credentialPath, { force: true }),
    ]);
  }
};

const outputResult = (result: AttachedCommandResult) => {
  const encoded = result.stdout === "" ? result.stderr : result.stdout;
  if (encoded === "")
    throw new Error(
      `The attached CLI returned no JSON: ${JSON.stringify(result)}`,
    );
  return JSON.parse(encoded) as {
    readonly error?: { readonly code: string };
    readonly ok: boolean;
    readonly result?: Record<string, unknown>;
  };
};

describeDarwin("built S1 attached Session mailbox", () => {
  it("sends, restart-redelivers, and acknowledges without authority leakage", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-s1-built-"));
    const paths = profilePaths(root);
    const body = "S1_BODY_MARKER_7b112e";
    await mkdir(paths.runtimeDirectory, { mode: 0o700, recursive: true });
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
    seedDatabase(database);
    database.close();
    try {
      const sent = await runAttachedCommand({
        command: {
          action: "session.message.send",
          arguments_: [
            "session",
            "message",
            "send",
            "--session",
            "session_recipient",
            "--attached",
            "--subject",
            "subject",
            "--body-stdin",
            "--command-id",
            "command_s1_send",
          ],
          body,
          commandId: "process_s1_send",
          sessionId: "session_sender",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      const sendOutput = outputResult(sent);
      expect(sent.exitCode).toBe(0);
      expect(sent.activeAfter).toBe(0);
      expect(sent.stderr).toBe("");
      expect(sent.stdout).not.toContain(body);
      expect(sent.stdout).not.toContain(sent.credentialMarker);
      const deliveryId = (
        sendOutput.result?.result as { readonly deliveryId?: string }
      )?.deliveryId;
      expect(deliveryId).toMatch(/^delivery_/u);

      const duplicateSend = await runAttachedCommand({
        command: {
          action: "session.message.send",
          arguments_: [
            "session",
            "message",
            "send",
            "--session",
            "session_recipient",
            "--attached",
            "--subject",
            "subject",
            "--body-stdin",
            "--command-id",
            "command_s1_send",
          ],
          body,
          commandId: "process_s1_send_duplicate",
          sessionId: "session_sender",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(outputResult(duplicateSend)).toMatchObject({
        ok: true,
        result: {
          result: { delivery: "duplicate", deliveryId },
        },
      });
      expect(duplicateSend.stdout).not.toContain(body);

      const checked = await runAttachedCommand({
        command: {
          action: "session.inbox.check",
          arguments_: ["session", "inbox", "check", "--attached"],
          commandId: "process_s1_check",
          sessionId: "session_recipient",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      const checkOutput = outputResult(checked);
      expect(checked.exitCode).toBe(0);
      expect(checked.stdout).toContain(body);
      expect(checked.stdout).not.toContain(checked.credentialMarker);
      const mailboxRevision = (
        checkOutput.result?.result as { readonly mailboxRevision?: string }
      )?.mailboxRevision;
      expect(mailboxRevision).toBe("2");

      const wrongOwner = await runAttachedCommand({
        command: {
          action: "session.inbox.ack",
          arguments_: [
            "session",
            "inbox",
            "ack",
            deliveryId ?? "delivery_missing",
            "--attached",
            "--expected-mailbox-revision",
            "1",
          ],
          commandId: "process_s1_wrong_owner",
          sessionId: "session_sender",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(wrongOwner.exitCode).not.toBe(0);
      expect(wrongOwner.stdout).not.toContain(body);

      const acknowledged = await runAttachedCommand({
        command: {
          action: "session.inbox.ack",
          arguments_: [
            "session",
            "inbox",
            "ack",
            deliveryId ?? "delivery_missing",
            "--attached",
            "--expected-mailbox-revision",
            mailboxRevision ?? "0",
            "--command-id",
            "command_s1_ack",
          ],
          commandId: "process_s1_ack",
          sessionId: "session_recipient",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(acknowledged.exitCode).toBe(0);
      expect(acknowledged.stdout).not.toContain(body);

      const duplicateAck = await runAttachedCommand({
        command: {
          action: "session.inbox.ack",
          arguments_: [
            "session",
            "inbox",
            "ack",
            deliveryId ?? "delivery_missing",
            "--attached",
            "--expected-mailbox-revision",
            mailboxRevision ?? "0",
            "--command-id",
            "command_s1_ack",
          ],
          commandId: "process_s1_ack_duplicate",
          sessionId: "session_recipient",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(outputResult(duplicateAck)).toMatchObject({
        ok: true,
        result: { result: { delivery: "duplicate" } },
      });

      const finalCheck = await runAttachedCommand({
        command: {
          action: "session.inbox.check",
          arguments_: ["session", "inbox", "check", "--attached"],
          commandId: "process_s1_final_check",
          sessionId: "session_recipient",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(finalCheck.exitCode).toBe(0);
      expect(outputResult(finalCheck)).toMatchObject({
        ok: true,
        result: { result: { count: 0, deliveries: [] } },
      });

      const crossProject = await runAttachedCommand({
        command: {
          action: "session.message.send",
          arguments_: [
            "session",
            "message",
            "send",
            "--session",
            "session_other",
            "--attached",
            "--subject",
            "subject",
            "--body-stdin",
          ],
          body,
          commandId: "process_s1_cross_project",
          sessionId: "session_sender",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(crossProject.exitCode).toBe(77);
      expect(crossProject.stdout).not.toContain(body);
      expect(outputResult(crossProject)).toMatchObject({
        error: { code: "session_message_cross_project" },
        ok: false,
      });

      const revoked = await runAttachedCommand({
        command: {
          action: "session.inbox.check",
          arguments_: ["session", "inbox", "check", "--attached"],
          commandId: "process_s1_revoked",
          revokeBeforeLaunch: true,
          sessionId: "session_recipient",
          workspaceId: "workspace_s1",
        },
        paths,
        root,
      });
      expect(revoked.exitCode).not.toBe(0);
      expect(outputResult(revoked)).toMatchObject({
        error: { code: "authentication_failed" },
        ok: false,
      });
      expect(`${revoked.stdout}${revoked.stderr}`).not.toMatch(
        /credential|sha256:|attachment_|process_owner|locator|descriptor|\.sock/u,
      );
      const verified = new DatabaseSync(paths.databasePath);
      configureDatabase(verified);
      expect(
        verified
          .prepare(
            "SELECT integrity_check AS integrityCheck FROM pragma_integrity_check LIMIT 1",
          )
          .get(),
      ).toEqual({ integrityCheck: "ok" });
      expect(
        verified
          .prepare("SELECT count(*) AS count FROM session_messages")
          .get(),
      ).toEqual({ count: 1 });
      expect(
        JSON.stringify(
          verified
            .prepare(
              `SELECT payload_json AS payload FROM domain_events
               WHERE aggregate_type = 'session-mailbox'
               UNION ALL
               SELECT result_json AS payload FROM command_receipts
               WHERE target_type = 'session-mailbox'`,
            )
            .all(),
        ),
      ).not.toContain(body);
      verified.close();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);
});
