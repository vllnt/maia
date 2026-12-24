import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { it as effectIt } from "@effect/vitest";
import type { ManagedPiWorkerCommand } from "@maiaos/agent/managed-worker/protocol";
import {
  localNodeRequestPayloadSchema,
  type LocalNodeStatusResult,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import type {
  VoiceOrchestratorContextShowResult,
  VoiceOrchestratorToolCallResult,
} from "@maiaos/protocol/voice-orchestrator";
import { createLocalNodeClient } from "@maiaos/sdk";
import { Deferred, Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makePiManagedRuntimeService } from "../harness/pi-managed/index.js";
import { projectWorkspaceRequestDigest } from "../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import type { ProcessResourceManagerService } from "../runtime/process/resource/contract/index.js";
import { inspectManagedPiWorkerArtifact } from "../runtime/process/resource/launch/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/record/index.js";
import { executeTurnRequest } from "../session/turn/application/index.js";
import {
  sendTurn,
  turnSendRequestDigest,
} from "../session/turn/storage/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  prepareLegacySessionFixture,
  restoreLegacySessionFixture,
} from "../testing/legacy-session.js";

import {
  executeVoicePiRelayRequest,
  executeVoiceRequest,
} from "./application.js";
import type { VoicePiRelayDispatch, VoicePiRelayEffect } from "./effect.js";
import {
  makeVoiceOrchestratorService,
  type VoiceOrchestratorService,
} from "./orchestrator.js";
import { voicePiRelayRequestDigest } from "./request-digest.js";
import {
  claimPreparedVoicePiRelay as claimPreparedVoicePiRelayAt,
  dispatchManagedVoiceTurn,
  prepareVoicePiRelay,
  previewManagedVoiceTurn,
  previewVoicePiRelay as previewVoicePiRelayAt,
  reconcileVoicePiRelay,
} from "./storage/index.js";
import { voiceTestLeases, voiceTestWorker } from "./testing/managed-worker.js";

const actorId = "actor_local_user";
const nullValue = JSON.parse("null") as null;

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-voice-pi-relay-"));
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

const prepareRunningPiSession = async (database: NodeDatabaseResource) => {
  const projectParameters = {
    commandId: "command_voice_project",
    expectedRevision: "0" as const,
    name: "Voice relay",
    rootPath: "/repositories/voice-relay",
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/voice-relay/.git",
        gitCommonDirectoryIdentity: { device: 70n, inode: 71n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 70n, inode: 70n },
        rootPath: projectParameters.rootPath,
      },
      parameters: projectParameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters: projectParameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  const createParameters = {
    commandId: "command_voice_session_create",
    expectedRevision: "0" as const,
    workspaceId: registered.workspace.id,
  };
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: "command_voice_session_start",
    expectedRevision: "1",
    sessionId: created.session.id,
  };
  await Effect.runPromise(
    database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    }),
  );
  await Effect.runPromise(
    database.claimQueuedSessionActivation(created.session.id),
  );
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.73.1",
      runtimeSessionId: "runtime_voice_session",
      runtimeThreadId: "runtime_voice_thread",
      sessionId: created.session.id,
    }),
  );
  return {
    contextRevision: "1",
    piSessionId: "runtime_voice_session",
    projectId: registered.project.id,
    repositoryId: registered.repository.id,
    sessionId: created.session.id,
    workspaceId: registered.workspace.id,
    workspaceRevision: registered.workspace.revision,
  };
};

const registerSecondaryVoiceProject = (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_voice_project_secondary",
    expectedRevision: "0" as const,
    name: "Voice relay secondary",
    rootPath: "/repositories/voice-relay-secondary",
  };
  return Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: `${parameters.rootPath}/.git`,
        gitCommonDirectoryIdentity: { device: 80n, inode: 81n },
        headRevision: "b".repeat(40),
        rootIdentity: { device: 80n, inode: 80n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
};

const advanceVoiceWorkspaceContext = async (
  database: NodeDatabaseResource,
  authority: Awaited<ReturnType<typeof prepareRunningPiSession>>,
) => {
  const secondary = await registerSecondaryVoiceProject(database);
  const parameters = {
    commandId: "command_voice_membership_secondary",
    expectedContextRevision: authority.contextRevision,
    expectedWorkspaceRevision: authority.workspaceRevision,
    projectId: secondary.project.id,
    repositoryId: secondary.repository.id,
    workspaceId: authority.workspaceId,
  };
  return Effect.runPromise(
    database.attachWorkspaceMembership({
      actorId,
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "workspace.membership.attach",
        parameters,
      }),
    }),
  );
};

const addSecondRunningPiSession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
): Promise<void> => {
  const createParameters = {
    commandId: "command_voice_session_create_second",
    expectedRevision: "0" as const,
    workspaceId,
  };
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: "command_voice_session_start_second",
    expectedRevision: "1",
    sessionId: created.session.id,
  };
  await Effect.runPromise(
    database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    }),
  );
  await Effect.runPromise(
    database.claimQueuedSessionActivation(created.session.id),
  );
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.73.1",
      runtimeSessionId: "runtime_voice_session_second",
      runtimeThreadId: "runtime_voice_thread_second",
      sessionId: created.session.id,
    }),
  );
};

let database: NodeDatabaseResource | undefined;
let orchestrator: undefined | VoiceOrchestratorService;
let paths: ResolvedProfilePaths | undefined;

beforeEach(async () => {
  paths = await makePaths();
  database = await Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
  orchestrator = await Effect.runPromise(
    makeVoiceOrchestratorService({
      database,
      pi: { wakeSession: () => Effect.void },
      status: Effect.succeed(readyStatus),
    }),
  );
});

afterEach(async () => {
  if (database !== undefined) await Effect.runPromise(database.release);
  if (paths !== undefined)
    await rm(paths.stateDirectory, { force: true, recursive: true });
  database = undefined;
  orchestrator = undefined;
  paths = undefined;
});

effectIt.effect(
  "confirms managed turns and wakes durable replay after lost wakeup",
  () =>
    Effect.gen(function* () {
      if (database === undefined) throw new Error("Missing database");
      const db = database;
      const authority = yield* Effect.promise(() =>
        prepareRunningPiSession(db),
      );
      const wakeups = yield* Ref.make(0);
      const service = yield* makeVoiceOrchestratorService({
        database: db,
        pi: {
          wakeSession: () =>
            Effect.gen(function* () {
              const count = yield* Ref.updateAndGet(
                wakeups,
                (value) => value + 1,
              );
              if (count === 1)
                return yield* Effect.fail(
                  makeNodeRuntimeError(
                    "outcome_unknown",
                    "Simulated lost wakeup",
                  ),
                );
            }),
        },
        status: Effect.succeed(readyStatus),
      });
      const context = yield* service.showContext;
      const session = yield* db.showSession(authority.sessionId);
      const parameters = {
        expectedSessionRevision: session.session.revision,
        projectId: authority.projectId,
        scopeId: context.scope.id,
        sessionId: authority.sessionId,
        systemPromptSha256: context.systemPromptSha256,
        toolCallId: "managed_confirm_test",
        utterance: "Explain the project",
      };
      const testContext = yield* Effect.context();
      const client = createLocalNodeClient({
        request: (envelope) =>
          Effect.runPromiseWith(testContext)(
            Effect.gen(function* () {
              const payload = localNodeRequestPayloadSchema.parse(
                envelope.payload,
              );
              if (
                payload.method !== "voice.managed-turn.preview" &&
                payload.method !== "voice.managed-turn.confirm"
              )
                throw new Error("Unexpected operation");
              const result = yield* executeVoiceRequest(
                { database: db, orchestrator: service },
                payload,
              );
              return {
                correlationId: envelope.messageId,
                kind: "response" as const,
                messageId: "response_managed",
                payload: { ok: true as const, result },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              };
            }),
          ),
      });
      const preview = yield* Effect.tryPromise(() =>
        client.previewVoiceManagedTurn(parameters, {
          messageId: "request_managed_preview",
        }),
      );
      const confirmed = {
        ...parameters,
        confirmation: {
          action: "turn.send" as const,
          commandId: preview.commandId,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          sessionId: preview.sessionId,
        },
      };
      const unavailable = yield* executeVoiceRequest(
        { database: db },
        { method: "voice.managed-turn.confirm", parameters: confirmed },
      ).pipe(Effect.flip);
      expect(unavailable.code).toBe("command_not_implemented");
      const invalid = yield* executeVoiceRequest(
        { database: db, orchestrator: service },
        {
          method: "voice.managed-turn.confirm",
          parameters: {
            ...confirmed,
            confirmation: { ...confirmed.confirmation, proof: "x".repeat(43) },
          },
        },
      ).pipe(Effect.flip);
      expect(invalid.code).toBe("storage_conflict");
      const first = yield* Effect.tryPromise(() =>
        client.confirmVoiceManagedTurn(confirmed, {
          messageId: "request_managed_confirm",
        }),
      );
      const duplicate = yield* Effect.tryPromise(() =>
        client.confirmVoiceManagedTurn(confirmed, {
          messageId: "request_managed_replay",
        }),
      );
      expect(first.method).toBe("turn.send");
      expect(first.receipt.method).toBe("turn.send");
      expect(first.turn.state).toBe("queued");
      expect(duplicate.delivery).toBe("duplicate");
      expect(duplicate.receipt).toEqual(first.receipt);
      expect(duplicate.turn.id).toBe(first.turn.id);
      expect(yield* Ref.get(wakeups)).toBe(2);
      const claimed = yield* db.claimNextQueuedTurn(authority.sessionId);
      expect(claimed?.id).toBe(first.turn.id);
      expect(
        yield* db.claimNextQueuedTurn(authority.sessionId),
      ).toBeUndefined();
    }),
);

effectIt.effect(
  "executes a confirmed voice turn through the managed scheduler and real journal",
  () =>
    Effect.gen(function* () {
      if (database === undefined || paths === undefined)
        throw new Error("Missing fixture");
      const db = database;
      const stateDirectory = paths.stateDirectory;
      const root = yield* Effect.promise(() => realpath(stateDirectory));
      const authority = yield* Effect.promise(() =>
        prepareRunningPiSession(db),
      );
      const commands: ManagedPiWorkerCommand[] = [];
      const completed = yield* Deferred.make<true, string>();
      const pi = yield* makePiManagedRuntimeService(
        {
          artifact: inspectManagedPiWorkerArtifact({
            entryPath: fileURLToPath(
              import.meta.resolve("@maiaos/agent/managed-worker"),
            ),
          }),
          database: db,
          manager: {} as ProcessResourceManagerService,
          providerLeases: yield* voiceTestLeases,
        },
        { openWorkerForTest: () => Effect.succeed(voiceTestWorker(commands)) },
      );
      yield* pi.activateSession({
        activationAttemptId: "launching:voice_fixture",
        commandId: "command_voice_session_start",
        nodePrivateRoot: root,
        onFailed: (reason) =>
          Deferred.fail(completed, reason).pipe(Effect.asVoid),
        onStarted: () => Effect.void,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        request: { kind: "start" },
        sessionId: authority.sessionId,
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () => db.claimNextQueuedTurn(authority.sessionId),
          onCompleted: (input) =>
            db
              .completeTurn(input)
              .pipe(
                Effect.andThen(Deferred.succeed(completed, true)),
                Effect.asVoid,
              ),
          onFailed: (input) =>
            db
              .failTurn(input)
              .pipe(Effect.andThen(Effect.die(new Error(input.reason)))),
          onInterrupted: (turnId) =>
            db.settleRuntimeTurnInterrupt(turnId).pipe(Effect.asVoid),
          onStarted: (input) => db.markTurnRunning(input).pipe(Effect.asVoid),
        },
        workingDirectory: root,
        workspaceId: authority.workspaceId,
      });
      const service = yield* makeVoiceOrchestratorService({
        database: db,
        pi,
        status: Effect.succeed(readyStatus),
      });
      const services = { database: db, orchestrator: service };
      const context = yield* executeVoiceRequest(services, {
        method: "voice.orchestrator.context.show",
        parameters: {},
      });
      if (context.method !== "voice.orchestrator.context.show")
        throw new Error("Unexpected context");
      const parameters = {
        expectedSessionRevision: (yield* db.showSession(authority.sessionId))
          .session.revision,
        projectId: authority.projectId,
        scopeId: context.scope.id,
        sessionId: authority.sessionId,
        systemPromptSha256: context.systemPromptSha256,
        toolCallId: "voice_scheduler_fixture",
        utterance: "Explain the project",
      };
      yield* TestClock.adjust("31 seconds");
      const preview = yield* executeVoiceRequest(services, {
        method: "voice.managed-turn.preview",
        parameters,
      });
      if (preview.method !== "voice.managed-turn.preview")
        throw new Error("Unexpected preview");
      const request = {
        method: "voice.managed-turn.confirm" as const,
        parameters: {
          ...parameters,
          confirmation: {
            action: "turn.send" as const,
            commandId: preview.commandId,
            inputDigest: preview.inputDigest,
            proof: preview.proof,
            sessionId: preview.sessionId,
          },
        },
      };
      yield* TestClock.adjust("5 seconds");
      // Ignore the first response as a caller with a lost receipt response would.
      const first = yield* executeVoiceRequest(services, request);
      const replay = yield* executeVoiceRequest(services, request);
      if (first.method !== "turn.send" || replay.method !== "turn.send")
        throw new Error("Unexpected confirmation");
      expect(replay.delivery).toBe("duplicate");
      expect(replay.receipt).toEqual(first.receipt);
      expect(replay.turn.id).toBe(first.turn.id);
      yield* Deferred.await(completed);
      const shown = yield* executeTurnRequest(
        { database: db, pi },
        { method: "turn.show", parameters: { turnId: first.turn.id } },
      );
      expect(shown).toMatchObject({
        turn: {
          id: first.turn.id,
          responseText: "Managed voice completed.",
          sessionId: authority.sessionId,
          state: "completed",
        },
      });
      expect(commands.filter((command) => command.type === "prompt")).toEqual([
        expect.objectContaining({ turnId: first.turn.id }),
      ]);
      const events = yield* db.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: authority.sessionId,
      });
      expect(
        events.items.every((event) => event.sessionId === authority.sessionId),
      ).toBe(true);
      expect(
        commands.filter((command) => command.type === "initialize"),
      ).toHaveLength(1);
      expect(
        events.items
          .filter(({ eventType }) => eventType.startsWith("turn."))
          .map(({ eventType }) => eventType),
      ).toEqual([
        "turn.queued",
        "turn.dispatching",
        "turn.started",
        "turn.completed",
      ]);
      yield* TestClock.adjust("10 minutes");
      const expired = yield* executeVoiceRequest(services, request).pipe(
        Effect.flip,
      );
      expect(expired.code).toBe("storage_conflict");
      expect(expired.message).toContain("preview has expired");
      const recovered = yield* db.getReceipt(preview.commandId);
      expect(recovered).toMatchObject({ receipt: first.receipt });
      expect(
        commands.filter((command) => command.type === "prompt"),
      ).toHaveLength(1);
    }).pipe(Effect.scoped),
);

const proofFor = (commandId: string): string =>
  Buffer.from(
    voicePiRelayRequestDigest({
      body: commandId,
      commandId,
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      proof: "a".repeat(43),
      sessionId: "session_proof",
      workspaceId: "workspace_proof",
    }),
    "hex",
  ).toString("base64url");

const previewParametersFor = (
  authority: Awaited<ReturnType<typeof prepareRunningPiSession>>,
  commandId = "command_voice_relay",
) => ({
  body: "Inspect the active Workspace and report status.",
  commandId,
  expectedContextRevision: authority.contextRevision,
  expectedWorkspaceRevision: authority.workspaceRevision,
  workspaceId: authority.workspaceId,
});

const requestFor = (
  authority: Awaited<ReturnType<typeof prepareRunningPiSession>>,
  commandId = "command_voice_relay",
  proof = proofFor(commandId),
) => ({
  method: "voice.pi.relay" as const,
  parameters: {
    ...previewParametersFor(authority, commandId),
    proof,
    sessionId: authority.sessionId,
  },
});

const holdProject = (databasePath: string, projectId: string): string => {
  const holdId = `hold_${"f".repeat(32)}`;
  const writer = new DatabaseSync(databasePath);
  try {
    writer.exec(`
      INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
      VALUES ('${holdId}', 'Drill', 'keep', 'active', 1,
        '2026-08-10T08:00:00.000Z', '2026-08-10T08:00:00.000Z');
      INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
      VALUES ('${holdId}', 'project', '${projectId}', 0);
    `);
  } finally {
    writer.close();
  }
  return holdId;
};

const storePreview = (
  target: NodeDatabaseResource,
  authority: Awaited<ReturnType<typeof prepareRunningPiSession>>,
  commandId = "command_voice_relay",
) => {
  const proof = proofFor(commandId);
  return Effect.runPromise(
    target.previewVoicePiRelay({
      actorId,
      parameters: previewParametersFor(authority, commandId),
      proof,
    }),
  );
};

type VoiceAuthority = Awaited<ReturnType<typeof prepareRunningPiSession>>;
const pendingPreviewCommandId = (index: number): string =>
  `command_voice_pending_${String(index).padStart(4, "0")}`;
const storeRawPreview = (input: {
  readonly authority: VoiceAuthority;
  readonly body?: string;
  readonly commandId: string;
  readonly recordedAt: string;
  readonly target: DatabaseSync;
}) =>
  previewVoicePiRelayAt(
    input.target,
    {
      actorId,
      parameters: {
        ...previewParametersFor(input.authority, input.commandId),
        body:
          input.body ??
          previewParametersFor(input.authority, input.commandId).body,
      },
      proof: proofFor(input.commandId),
    },
    input.recordedAt,
  );
const pendingPreviewCount = (target: DatabaseSync): number => {
  const row = target
    .prepare(
      `SELECT count(*) AS value FROM voice_pi_relay_previews
       WHERE consumed_at_ms IS NULL`,
    )
    .get() as { readonly value: number };
  return row.value;
};
const fillPendingPreviewCapacity = (
  target: DatabaseSync,
  authority: VoiceAuthority,
  recordedAt: string,
): void => {
  Array.from({ length: 1024 }, (_, index) => index).forEach((index) => {
    storeRawPreview({
      authority,
      commandId: pendingPreviewCommandId(index),
      recordedAt,
      target,
    });
  });
};

describe("managed voice preview storage", () => {
  effectIt.effect(
    "atomically confirms one queued turn and recovers only exact intent",
    () =>
      Effect.gen(function* () {
        if (database === undefined || paths === undefined)
          throw new Error("Missing database");
        const db = database;
        const databasePath = paths.databasePath;
        const authority = yield* Effect.promise(() =>
          prepareRunningPiSession(db),
        );
        const stored = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(databasePath)),
          (connection) =>
            Effect.sync(() => {
              connection.close();
            }),
        );
        yield* Effect.sync(() => {
          const now = "2026-09-01T12:00:00.000Z";
          const revision = stored
            .prepare("SELECT revision FROM sessions WHERE session_id = ?")
            .get(authority.sessionId) as { revision: number };
          const input = {
            actorId,
            commandId: "managed_voice_dispatch",
            expectedSessionRevision: String(revision.revision),
            projectId: authority.projectId,
            proof: proofFor("managed_voice_dispatch"),
            sessionId: authority.sessionId,
            utterance: "Explain this project",
            voice: {
              actorId,
              contextRevision: authority.contextRevision,
              expiresAt: "2026-09-01T12:01:00.000Z",
              id: "voice_dispatch",
              workspaceId: authority.workspaceId,
              workspaceRevision: authority.workspaceRevision,
            },
          };
          const preview = previewManagedVoiceTurn(stored, input, now);
          const confirmed = {
            ...input,
            confirmation: {
              action: "turn.send" as const,
              commandId: input.commandId,
              inputDigest: preview.inputDigest,
              proof: input.proof,
              sessionId: input.sessionId,
            },
          };
          const pending = () => {
            expect(
              stored
                .prepare(
                  "SELECT consumed_at IS NULL AS pending FROM voice_pi_relay_previews WHERE command_id = ?",
                )
                .get(input.commandId),
            ).toEqual({ pending: 1 });
          };
          [
            { action: "wrong" },
            { commandId: "wrong" },
            { sessionId: "wrong" },
            { inputDigest: "a".repeat(64) },
            { proof: proofFor("wrong") },
          ].forEach((change) => {
            expect(() =>
              dispatchManagedVoiceTurn(
                stored,
                {
                  ...confirmed,
                  confirmation: {
                    ...confirmed.confirmation,
                    ...change,
                  } as typeof confirmed.confirmation,
                },
                now,
              ),
            ).toThrow();
            pending();
          });
          expect(() =>
            dispatchManagedVoiceTurn(
              stored,
              confirmed,
              "2026-09-01T12:00:30.000Z",
            ),
          ).toThrow();
          pending();
          const turnParameters = {
            commandId: input.commandId,
            expectedRevision: input.expectedSessionRevision,
            input: { text: input.utterance, type: "text" as const },
            sessionId: input.sessionId,
          };
          expect(() =>
            sendTurn(
              stored,
              {
                actorId,
                parameters: turnParameters,
                requestDigest: turnSendRequestDigest(turnParameters),
              },
              now,
            ),
          ).toThrow("reserved");
          pending();
          const metadata = stored
            .prepare(
              "SELECT managed_metadata_json AS value FROM voice_pi_relay_previews WHERE command_id = ?",
            )
            .get(input.commandId) as { value: string };
          stored
            .prepare(
              "UPDATE voice_pi_relay_previews SET managed_metadata_json = ? WHERE command_id = ?",
            )
            .run("{", input.commandId);
          expect(() =>
            dispatchManagedVoiceTurn(stored, confirmed, now),
          ).toThrow("metadata");
          pending();
          stored
            .prepare(
              "UPDATE voice_pi_relay_previews SET managed_metadata_json = ? WHERE command_id = ?",
            )
            .run(metadata.value, input.commandId);
          const runtime = stored
            .prepare(
              "SELECT runtime_session_id AS value FROM session_runtime_activations WHERE session_id = ?",
            )
            .get(input.sessionId) as { value: string };
          stored
            .prepare(
              "UPDATE session_runtime_activations SET runtime_session_id = ? WHERE session_id = ?",
            )
            .run("runtime_changed", input.sessionId);
          expect(() =>
            dispatchManagedVoiceTurn(stored, confirmed, now),
          ).toThrow("runtime changed");
          pending();
          stored
            .prepare(
              "UPDATE session_runtime_activations SET runtime_session_id = ? WHERE session_id = ?",
            )
            .run(runtime.value, input.sessionId);
          stored.exec(`CREATE TRIGGER reject_managed_turn BEFORE INSERT ON session_turns
          BEGIN SELECT RAISE(ABORT, 'injected_turn_failure'); END;`);
          expect(() =>
            dispatchManagedVoiceTurn(stored, confirmed, now),
          ).toThrow("injected_turn_failure");
          pending();
          stored.exec("DROP TRIGGER reject_managed_turn");
          const result = dispatchManagedVoiceTurn(stored, confirmed, now);
          expect(result).toMatchObject({
            delivery: "new",
            method: "turn.send",
            turn: { state: "queued" },
          });
          expect(
            dispatchManagedVoiceTurn(
              stored,
              confirmed,
              "2026-09-01T13:00:00.000Z",
            ),
          ).toEqual({ ...result, delivery: "duplicate" });
          expect(() =>
            dispatchManagedVoiceTurn(
              stored,
              { ...confirmed, actorId: "wrong" },
              now,
            ),
          ).toThrow();
          expect(() =>
            dispatchManagedVoiceTurn(
              stored,
              { ...confirmed, voice: { ...input.voice, id: "wrong" } },
              now,
            ),
          ).toThrow();
          expect(() =>
            dispatchManagedVoiceTurn(
              stored,
              { ...confirmed, utterance: "Different" },
              now,
            ),
          ).toThrow();
          expect(
            stored
              .prepare(
                "SELECT count(*) AS count FROM session_turns WHERE command_id = ?",
              )
              .get(input.commandId),
          ).toEqual({ count: 1 });
        });
      }).pipe(Effect.scoped),
  );
  effectIt.effect("rejects a preserved ready Codex runtime", () =>
    Effect.gen(function* () {
      const fixturePaths = yield* Effect.acquireRelease(
        Effect.promise(makePaths),
        (owned) =>
          Effect.promise(() =>
            rm(owned.stateDirectory, { force: true, recursive: true }),
          ),
      );
      const fixture = yield* Effect.acquireRelease(
        nodeDatabaseInternals.acquireAtVersion(fixturePaths, 28),
        (owned) => owned.release.pipe(Effect.orDie),
      );
      const stored = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(fixturePaths.databasePath)),
        (owned) =>
          Effect.sync(() => {
            owned.close();
          }),
      );
      yield* prepareLegacySessionFixture(fixturePaths.databasePath);
      const authority = yield* Effect.promise(() =>
        prepareRunningPiSession(fixture),
      );
      yield* Effect.sync(() => {
        stored.exec(`
          PRAGMA foreign_keys = ON;
          BEGIN;
          PRAGMA defer_foreign_keys = ON;
          UPDATE sessions SET runtime = 'codex', profile = 'codex';
          UPDATE session_runtime_activations
            SET runtime = 'codex', profile = 'codex', provider_pool_id = NULL,
              provider_id = NULL, model = NULL;
          COMMIT;
        `);
      });
      yield* restoreLegacySessionFixture(fixturePaths.databasePath);
      yield* Effect.sync(() => {
        applyMigrations(
          stored,
          LATEST_SCHEMA_VERSION,
          "2026-09-01T12:00:00.000Z",
        );
        expect(stored.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        const row = stored
          .prepare("SELECT revision FROM sessions WHERE session_id = ?")
          .get(authority.sessionId) as { revision: number };
        expect(() =>
          previewManagedVoiceTurn(
            stored,
            {
              actorId,
              commandId: "managed_voice_legacy",
              expectedSessionRevision: String(row.revision),
              projectId: authority.projectId,
              proof: proofFor("managed_voice_legacy"),
              sessionId: authority.sessionId,
              utterance: "Explain this project",
              voice: {
                actorId,
                contextRevision: authority.contextRevision,
                expiresAt: "2026-09-01T12:01:00.000Z",
                id: "voice_scope_legacy",
                workspaceId: authority.workspaceId,
                workspaceRevision: authority.workspaceRevision,
              },
            },
            "2026-09-01T12:00:00.000Z",
          ),
        ).toThrow("exact managed Session");
      });
    }).pipe(Effect.scoped),
  );
  effectIt.effect("binds exact authority without granting relay dispatch", () =>
    Effect.gen(function* () {
      if (database === undefined || paths === undefined)
        throw new Error("Missing database");
      const db = database;
      const databasePath = paths.databasePath;
      const authority = yield* Effect.promise(() =>
        prepareRunningPiSession(db),
      );
      const stored = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(databasePath)),
        (connection) =>
          Effect.sync(() => {
            connection.close();
          }),
      );
      yield* Effect.sync(() => {
        const now = "2026-09-01T12:00:00.000Z";
        const revision = stored
          .prepare("SELECT revision FROM sessions WHERE session_id = ?")
          .get(authority.sessionId) as { revision: number };
        const input = {
          actorId,
          commandId: "managed_voice_test",
          expectedSessionRevision: String(revision.revision),
          projectId: authority.projectId,
          proof: proofFor("managed_voice_test"),
          sessionId: authority.sessionId,
          utterance: "  Explain this project  ",
          voice: {
            actorId,
            contextRevision: authority.contextRevision,
            expiresAt: "2026-09-01T12:01:00.000Z",
            id: "voice_scope_managed",
            workspaceId: authority.workspaceId,
            workspaceRevision: authority.workspaceRevision,
          },
        };
        const preview = previewManagedVoiceTurn(stored, input, now);
        expect(preview).toMatchObject({
          expiresAt: "2026-09-01T12:00:30.000Z",
          sessionId: authority.sessionId,
          target: "pi-managed",
          turnInput: "Explain this project",
          turnSendSupported: false,
        });
        expect(
          previewManagedVoiceTurn(
            stored,
            { ...input, utterance: "Explain this project" },
            now,
          ).inputDigest,
        ).toBe(preview.inputDigest);
        [
          { sessionId: "session_wrong" },
          { expectedSessionRevision: "999" },
          { projectId: "project_wrong" },
          { actorId: "actor_wrong" },
          { voice: { ...input.voice, workspaceRevision: "999" } },
          { voice: { ...input.voice, contextRevision: "999" } },
          { voice: { ...input.voice, expiresAt: now } },
          { voice: { ...input.voice, id: "voice_different" } },
          { utterance: "Different intent" },
        ].forEach((change) => {
          expect(() =>
            previewManagedVoiceTurn(stored, { ...input, ...change }, now),
          ).toThrow();
        });
        stored
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(authority.sessionId);
        expect(() => previewManagedVoiceTurn(stored, input, now)).toThrow();
        stored
          .prepare("UPDATE sessions SET state = 'running' WHERE session_id = ?")
          .run(authority.sessionId);
        stored
          .prepare(
            `UPDATE session_runtime_activations SET status = 'failed',
              runtime_thread_id = NULL, runtime_session_id = NULL,
              executable_version = NULL, failure_reason = 'activation_failed'
              WHERE session_id = ?`,
          )
          .run(authority.sessionId);
        expect(() => previewManagedVoiceTurn(stored, input, now)).toThrow();
        expect(() =>
          prepareVoicePiRelay(
            stored,
            {
              actorId,
              parameters: {
                body: preview.turnInput,
                commandId: input.commandId,
                expectedContextRevision: authority.contextRevision,
                expectedWorkspaceRevision: authority.workspaceRevision,
                proof: preview.proof,
                sessionId: input.sessionId,
                workspaceId: authority.workspaceId,
              },
              requestDigest: "a".repeat(64),
            },
            now,
          ),
        ).toThrow("cannot dispatch");
        expect(
          stored.prepare("SELECT count(*) AS count FROM voice_pi_relays").get(),
        ).toMatchObject({ count: 0 });
      });
    }).pipe(Effect.scoped),
  );
});

describe("voice Pi relay application", () => {
  it("dispatches one exact bounded message and replays its receipt without redispatch", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const dispatches: VoicePiRelayDispatch[] = [];
    const relay: VoicePiRelayEffect["Service"] = {
      dispatch: (input) =>
        Effect.sync(() => {
          dispatches.push(input);
          return { acknowledged: true as const };
        }),
    };
    const preview = await storePreview(database, authority);
    const request = requestFor(authority, preview.commandId, preview.proof);
    const first = await Effect.runPromise(
      executeVoicePiRelayRequest(database, relay, request),
    );
    const replay = await Effect.runPromise(
      executeVoicePiRelayRequest(database, relay, request),
    );

    expect(dispatches).toEqual([
      {
        body: request.parameters.body,
        commandId: request.parameters.commandId,
        sessionId: authority.piSessionId,
        workspaceId: authority.workspaceId,
      },
    ]);
    expect(first.delivery).toBe("new");
    expect(replay).toEqual({ ...first, delivery: "duplicate" });
    expect(first.receipt.target).toEqual({
      id: authority.sessionId,
      type: "session",
    });
    expect(first.workspaceRevision).toBe(authority.workspaceRevision);
    const stored = await Effect.runPromise(
      database.readVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.phase).toBe("acknowledged");
  });

  it("refuses to relay to a Session on a held Project", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    await storePreview(database, authority, "command_voice_relay_held");
    const holdId = holdProject(paths.databasePath, authority.projectId);
    const request = requestFor(authority, "command_voice_relay_held");
    await expect(
      Effect.runPromise(
        database.prepareVoicePiRelay({
          actorId,
          parameters: request.parameters,
          requestDigest: voicePiRelayRequestDigest(request.parameters),
        }),
      ),
    ).rejects.toMatchObject({
      code: "held",
      message: expect.stringContaining(holdId),
    });
  });

  it("refuses to dispatch a relay prepared before its Project was held", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    await storePreview(database, authority, "command_voice_relay_late");
    const request = requestFor(authority, "command_voice_relay_late");
    await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    const holdId = holdProject(paths.databasePath, authority.projectId);
    await expect(
      Effect.runPromise(database.claimPreparedVoicePiRelay(request.parameters)),
    ).rejects.toMatchObject({
      code: "held",
      message: expect.stringContaining(holdId),
    });
    expect(
      await Effect.runPromise(
        database.readVoicePiRelay(request.parameters.commandId),
      ),
    ).toMatchObject({ phase: "prepared" });
  });

  it("rejects a running Pi Session bound to an older Workspace revision", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const advanced = await advanceVoiceWorkspaceContext(database, authority);
    await expect(
      storePreview(database, {
        ...authority,
        contextRevision: advanced.context.contextRevision,
        workspaceRevision: advanced.workspace.revision,
      }),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("issues only a proof digest and reconciles preview and prepared states", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const previewParameters = previewParametersFor(
      authority,
      "command_voice_relay_preview",
    );
    const preview = await Effect.runPromise(
      executeVoiceRequest(
        { database },
        {
          method: "voice.pi.relay.preview",
          parameters: previewParameters,
        },
      ),
    );
    if (preview.method !== "voice.pi.relay.preview") throw new Error("preview");
    expect(preview.proof).toHaveLength(43);
    expect(
      await Effect.runPromise(
        database.reconcileVoicePiRelay(preview.commandId),
      ),
    ).toMatchObject({ state: "previewed" });

    const stored = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      const row = stored
        .prepare(
          `SELECT body_intent_digest AS bodyIntentDigest,
            proof_digest AS proofDigest
           FROM voice_pi_relay_previews WHERE command_id = ?`,
        )
        .get(preview.commandId) as {
        readonly bodyIntentDigest: string;
        readonly proofDigest: string;
      };
      expect(row.bodyIntentDigest).toHaveLength(64);
      expect(row.proofDigest).toHaveLength(64);
      expect(JSON.stringify(row)).not.toContain(preview.proof);
      expect(JSON.stringify(row)).not.toContain(previewParameters.body);
    } finally {
      stored.close();
    }

    const request = {
      method: "voice.pi.relay" as const,
      parameters: {
        ...previewParameters,
        proof: preview.proof,
        sessionId: preview.sessionId,
      },
    };
    await expect(
      Effect.runPromise(
        database.prepareVoicePiRelay({
          actorId,
          parameters: { ...request.parameters, proof: "z".repeat(43) },
          requestDigest: voicePiRelayRequestDigest({
            ...request.parameters,
            proof: "z".repeat(43),
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const prepared = await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    expect(prepared).toMatchObject({ delivery: "new", phase: "prepared" });
    expect(
      await Effect.runPromise(
        database.reconcileVoicePiRelay(preview.commandId),
      ),
    ).toMatchObject({ state: "prepared" });
    expect(
      await Effect.runPromise(
        database.prepareVoicePiRelay({
          actorId,
          parameters: request.parameters,
          requestDigest: voicePiRelayRequestDigest(request.parameters),
        }),
      ),
    ).toMatchObject({ delivery: "duplicate", phase: "prepared" });
  });

  it("rejects every tampered confirmation binding without consuming the proof", async () => {
    if (database === undefined) throw new Error("setup");
    const activeDatabase = database;
    const authority = await prepareRunningPiSession(activeDatabase);
    const cases = [
      {
        actorId,
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) => ({
          ...parameters,
          body: "A different body.",
        }),
        name: "body",
      },
      {
        actorId: "actor_other",
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) =>
          parameters,
        name: "actor",
      },
      {
        actorId,
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) => ({
          ...parameters,
          expectedWorkspaceRevision: "2",
        }),
        name: "Workspace revision",
      },
      {
        actorId,
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) => ({
          ...parameters,
          expectedContextRevision: "2",
        }),
        name: "context revision",
      },
      {
        actorId,
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) => ({
          ...parameters,
          sessionId: "session_other",
        }),
        name: "Session",
      },
      {
        actorId,
        mutate: (parameters: ReturnType<typeof requestFor>["parameters"]) => ({
          ...parameters,
          workspaceId: "workspace_other",
        }),
        name: "Workspace",
      },
    ] as const;

    await Promise.all(
      cases.map(async (testCase, index) => {
        const commandId = `command_voice_tamper_${String(index)}`;
        const preview = await storePreview(
          activeDatabase,
          authority,
          commandId,
        );
        const parameters = testCase.mutate(
          requestFor(authority, commandId, preview.proof).parameters,
        );
        await expect(
          Effect.runPromise(
            activeDatabase.prepareVoicePiRelay({
              actorId: testCase.actorId,
              parameters,
              requestDigest: voicePiRelayRequestDigest(parameters),
            }),
          ),
          testCase.name,
        ).rejects.toMatchObject({ code: "storage_conflict" });
        await expect(
          Effect.runPromise(activeDatabase.reconcileVoicePiRelay(commandId)),
        ).resolves.toMatchObject({ state: "previewed" });
      }),
    );
  });

  it("invalidates an older proof when an exact preview is reissued", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const commandId = "command_voice_rotated_proof";
    const first = await storePreview(database, authority, commandId);
    const secondProof = "z".repeat(43);
    await Effect.runPromise(
      database.previewVoicePiRelay({
        actorId,
        parameters: previewParametersFor(authority, commandId),
        proof: secondProof,
      }),
    );
    const stale = requestFor(authority, commandId, first.proof).parameters;
    await expect(
      Effect.runPromise(
        database.prepareVoicePiRelay({
          actorId,
          parameters: stale,
          requestDigest: voicePiRelayRequestDigest(stale),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const current = requestFor(authority, commandId, secondProof).parameters;
    await expect(
      Effect.runPromise(
        database.prepareVoicePiRelay({
          actorId,
          parameters: current,
          requestDigest: voicePiRelayRequestDigest(current),
        }),
      ),
    ).resolves.toMatchObject({ phase: "prepared" });
  });

  // Fills all 1,024 pending previews: about 0.5 s on a laptop, over 6 s on a
  // loaded CI runner.
  it("bounds pending previews and preserves acknowledged relay history", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const acknowledgedId = "command_voice_capacity_acknowledged";
    const acknowledgedPreview = await storePreview(
      database,
      authority,
      acknowledgedId,
    );
    await Effect.runPromise(
      executeVoicePiRelayRequest(
        database,
        { dispatch: () => Effect.succeed({ acknowledged: true }) },
        requestFor(authority, acknowledgedId, acknowledgedPreview.proof),
      ),
    );
    await Effect.runPromise(database.release);
    database = undefined;
    const stored = new DatabaseSync(paths.databasePath);
    const issuedAt = "2030-01-01T00:00:00.000Z";
    try {
      fillPendingPreviewCapacity(stored, authority, issuedAt);
      expect(pendingPreviewCount(stored)).toBe(1024);
      expect(() =>
        storeRawPreview({
          authority,
          commandId: "command_voice_pending_overflow",
          recordedAt: issuedAt,
          target: stored,
        }),
      ).toThrow(
        expect.objectContaining({ code: "saturated", retryable: true }),
      );
      expect(pendingPreviewCount(stored)).toBe(1024);

      const existingId = pendingPreviewCommandId(1023);
      expect(
        storeRawPreview({
          authority,
          commandId: existingId,
          recordedAt: issuedAt,
          target: stored,
        }).commandId,
      ).toBe(existingId);
      expect(() =>
        storeRawPreview({
          authority,
          body: "A conflicting body.",
          commandId: pendingPreviewCommandId(0),
          recordedAt: "2030-01-01T00:01:00.000Z",
          target: stored,
        }),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
      expect(pendingPreviewCount(stored)).toBe(1024);

      const replacementId = "command_voice_pending_replacement";
      expect(
        storeRawPreview({
          authority,
          commandId: replacementId,
          recordedAt: "2030-01-01T00:01:00.000Z",
          target: stored,
        }).commandId,
      ).toBe(replacementId);
      expect(pendingPreviewCount(stored)).toBe(1024);
      expect(
        stored
          .prepare(
            "SELECT command_id FROM voice_pi_relay_previews WHERE command_id = ?",
          )
          .get(pendingPreviewCommandId(0)),
      ).toBeUndefined();
      expect(
        reconcileVoicePiRelay(
          stored,
          acknowledgedId,
          "2030-01-01T00:01:00.000Z",
        ),
      ).toMatchObject({ state: "acknowledged" });
    } finally {
      stored.close();
    }
  }, 30_000);

  it("projects an unconsumed proof as expired without exposing private data", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const preview = await storePreview(
      database,
      authority,
      "command_voice_relay_expired",
    );
    await Effect.runPromise(database.release);
    database = undefined;
    const stored = new DatabaseSync(paths.databasePath);
    try {
      const reconciled = reconcileVoicePiRelay(
        stored,
        preview.commandId,
        "2100-01-01T00:00:00.000Z",
      );
      expect(reconciled).toMatchObject({
        commandId: preview.commandId,
        state: "expired",
      });
      expect(JSON.stringify(reconciled)).not.toContain(preview.proof);
      expect(JSON.stringify(reconciled)).not.toContain(authority.piSessionId);
    } finally {
      stored.close();
    }
  });

  it("fails closed when a second running Pi Session makes routing ambiguous", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    await addSecondRunningPiSession(database, authority.workspaceId);
    let dispatched = false;
    const relay: VoicePiRelayEffect["Service"] = {
      dispatch: () =>
        Effect.sync(() => {
          dispatched = true;
          return { acknowledged: true as const };
        }),
    };

    await expect(
      Effect.runPromise(
        executeVoiceRequest(
          { database, relay },
          {
            method: "voice.pi.relay.preview",
            parameters: previewParametersFor(authority),
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(dispatched).toBe(false);
  });

  it("fails closed on stale authority before dispatch", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_stale");
    await expect(
      Effect.runPromise(
        executeVoiceRequest(
          { database },
          {
            method: "voice.pi.relay.preview",
            parameters: {
              ...previewParametersFor(authority, request.parameters.commandId),
              expectedContextRevision: "2",
            },
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      Effect.runPromise(
        database.readVoicePiRelay(request.parameters.commandId),
      ),
    ).rejects.toMatchObject({ code: "resource_not_found" });
  });

  it("reserves the command id globally before external dispatch", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_reserved");
    await storePreview(database, authority, request.parameters.commandId);

    await expect(
      Effect.runPromise(
        database.commit({
          actorId,
          aggregateId: request.parameters.commandId,
          aggregateType: "conflicting-command",
          commandId: request.parameters.commandId,
          eventPayloadJson: "{}",
          eventType: "conflicting.command",
          expectedRevision: 0n,
          method: "turn.send",
          requestDigest: "c".repeat(64),
          resultJson: "{}",
          targetId: authority.sessionId,
          targetType: "session",
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_failed" });
    const stored = await Effect.runPromise(
      database.reconcileVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.state).toBe("previewed");
  });

  it("revalidates Workspace authority atomically before dispatch claim", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_revalidate");
    await storePreview(database, authority, request.parameters.commandId);
    await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    const otherParameters = {
      commandId: "command_voice_project_other",
      expectedRevision: "0" as const,
      name: "Other voice relay",
      rootPath: "/repositories/voice-relay-other",
    };
    const other = await Effect.runPromise(
      database.registerProject({
        actorId,
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/repositories/voice-relay-other/.git",
          gitCommonDirectoryIdentity: { device: 80n, inode: 81n },
          headRevision: "b".repeat(40),
          rootIdentity: { device: 80n, inode: 80n },
          rootPath: otherParameters.rootPath,
        },
        parameters: otherParameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "project.register",
          parameters: otherParameters,
        }),
        verifyRepositoryIdentity: Effect.void,
      }),
    );
    const attachParameters = {
      commandId: "command_voice_membership_attach",
      expectedContextRevision: authority.contextRevision,
      expectedWorkspaceRevision: authority.workspaceRevision,
      projectId: other.project.id,
      repositoryId: other.repository.id,
      workspaceId: authority.workspaceId,
    };
    await Effect.runPromise(
      database.attachWorkspaceMembership({
        actorId,
        parameters: attachParameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "workspace.membership.attach",
          parameters: attachParameters,
        }),
      }),
    );

    await expect(
      Effect.runPromise(database.claimPreparedVoicePiRelay(request.parameters)),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const stored = await Effect.runPromise(
      database.readVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.phase).toBe("prepared");
  });

  it("rejects a prepared dispatch after its original confirmation expires", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(
      authority,
      "command_voice_relay_prepared_expired",
    );
    await storePreview(database, authority, request.parameters.commandId);
    await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    await Effect.runPromise(database.release);
    database = undefined;
    const stored = new DatabaseSync(paths.databasePath);
    try {
      expect(() =>
        claimPreparedVoicePiRelayAt(
          stored,
          request.parameters,
          "2100-01-01T00:00:00.000Z",
        ),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
      expect(
        reconcileVoicePiRelay(
          stored,
          request.parameters.commandId,
          "2100-01-01T00:00:00.000Z",
        ),
      ).toMatchObject({ state: "expired" });
    } finally {
      stored.close();
    }
  });

  it("keeps an unexpired, provably undispatched preparation retryable after restart", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(
      authority,
      "command_voice_relay_prepared_restart",
    );
    await storePreview(database, authority, request.parameters.commandId);
    await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    await Effect.runPromise(database.release);
    database = undefined;
    database = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(
        paths,
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    );

    const stored = await Effect.runPromise(
      database.readVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.phase).toBe("prepared");
    await expect(
      Effect.runPromise(database.claimPreparedVoicePiRelay(request.parameters)),
    ).resolves.toMatchObject({ kind: "claimed" });
  });

  it("fences an in-flight delivery during restart recovery", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_restart");
    await storePreview(database, authority, request.parameters.commandId);
    await Effect.runPromise(
      database.prepareVoicePiRelay({
        actorId,
        parameters: request.parameters,
        requestDigest: voicePiRelayRequestDigest(request.parameters),
      }),
    );
    await Effect.runPromise(
      database.claimPreparedVoicePiRelay(request.parameters),
    );
    await Effect.runPromise(database.release);
    database = undefined;
    database = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(
        paths,
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    );

    const stored = await Effect.runPromise(
      database.readVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.phase).toBe("outcome-unknown");
  });

  it("fences an attempted delivery as outcome unknown", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_unknown");
    await storePreview(database, authority, request.parameters.commandId);
    await expect(
      Effect.runPromise(
        executeVoicePiRelayRequest(
          database,
          {
            dispatch: () =>
              Effect.fail(
                makeNodeRuntimeError("transport_failed", "Relay failed."),
              ),
          },
          request,
        ),
      ),
    ).rejects.toMatchObject({ code: "outcome_unknown" });
    const stored = await Effect.runPromise(
      database.readVoicePiRelay(request.parameters.commandId),
    );
    expect(stored.phase).toBe("outcome-unknown");
    await expect(
      Effect.runPromise(database.getReceipt(request.parameters.commandId)),
    ).rejects.toMatchObject({ code: "resource_not_found" });
  });

  it("surfaces a durability failure when the unknown fence cannot persist", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const request = requestFor(authority, "command_voice_relay_fence_fail");
    await storePreview(database, authority, request.parameters.commandId);
    await expect(
      Effect.runPromise(
        executeVoicePiRelayRequest(
          {
            ...database,
            fenceVoicePiRelayOutcomeUnknown: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "The voice relay could not be fenced.",
                ),
              ),
          },
          {
            dispatch: () =>
              Effect.fail(
                makeNodeRuntimeError("transport_failed", "Relay failed."),
              ),
          },
          request,
        ),
      ),
    ).rejects.toMatchObject({
      code: "storage_failed",
      message: "The voice relay could not be fenced.",
    });
  });
});

const readyStatus = {
  instanceId: "instance_voice_orchestrator",
  lifecycle: "ready",
  method: "node.status",
  pid: 42,
  processResources: {
    activeTrees: 1,
    admission: {
      availableTrees: 7,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 1,
    },
    cleanupUnknownTrees: 0,
    nextStep: "none",
    pressure: "healthy",
  },
  profile: "test",
  startedAt: "2026-09-03T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v28",
    schemaVersion: 28,
  },
} as unknown as LocalNodeStatusResult;

const showOrchestratorContext = (
  resource: NodeDatabaseResource,
): Promise<VoiceOrchestratorContextShowResult> => {
  if (orchestrator === undefined) throw new Error("setup");
  return Effect.runPromise(
    executeVoiceRequest(
      { database: resource, orchestrator },
      {
        method: "voice.orchestrator.context.show",
        parameters: {},
      },
    ),
  ) as Promise<VoiceOrchestratorContextShowResult>;
};

const callOrchestrator = (
  resource: NodeDatabaseResource,
  scopeId: string,
  call: unknown,
): Promise<VoiceOrchestratorToolCallResult> => {
  if (orchestrator === undefined) throw new Error("setup");
  return Effect.runPromise(
    executeVoiceRequest(
      { database: resource, orchestrator },
      {
        method: "voice.orchestrator.tool.call",
        parameters: { call, scopeId },
      },
    ),
  ) as Promise<VoiceOrchestratorToolCallResult>;
};

describe("Node-authoritative voice orchestrator", () => {
  it("projects the active Workspace prompt and canonical tool definition", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const result = await showOrchestratorContext(database);

    expect(result).toMatchObject({
      method: "voice.orchestrator.context.show",
      releaseQualified: false,
      scope: {
        contextRevision: authority.contextRevision,
        workspaceId: authority.workspaceId,
        workspaceRevision: authority.workspaceRevision,
      },
      systemPromptVersion: 1,
      tools: [{ name: "maia" }],
    });
    expect(result.systemPrompt).toContain(
      `"workspaceId":"${authority.workspaceId}"`,
    );
    expect(result.systemPromptSha256).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(JSON.stringify(result)).not.toContain("runtime_voice_session");
  });

  it("executes bounded status reads and omits host identifiers", async () => {
    if (database === undefined) throw new Error("setup");
    await prepareRunningPiSession(database);
    const context = await showOrchestratorContext(database);
    const result = await callOrchestrator(database, context.scope.id, {
      args: { action: "status" },
      toolCallId: "call_voice_status_01",
      toolName: "maia",
    });

    expect(result).toMatchObject({
      interaction: nullValue,
      method: "voice.orchestrator.tool.call",
      modelResult: {
        action: "status",
        data: {
          lifecycle: "ready",
          method: "node.status",
          storageIntegrity: "ok",
        },
        status: "ok",
      },
      scopeId: context.scope.id,
    });
    expect(JSON.stringify(result.modelResult)).not.toContain("instance_voice");
    expect(JSON.stringify(result.modelResult)).not.toContain('"pid"');
  });

  it("turns ask into an exact server-owned preview and no execution", async () => {
    if (database === undefined) throw new Error("setup");
    await prepareRunningPiSession(database);
    const context = await showOrchestratorContext(database);
    const call = {
      args: { action: "ask", utterance: "Inspect the failing test only." },
      toolCallId: "call_voice_ask_01",
      toolName: "maia",
    } as const;
    const result = await callOrchestrator(database, context.scope.id, call);

    expect(result).toMatchObject({
      interaction: {
        body: call.args.utterance,
        confirmation: {
          contextRevision: context.scope.contextRevision,
          method: "voice.pi.relay.preview",
          workspaceId: context.scope.workspaceId,
          workspaceRevision: context.scope.workspaceRevision,
        },
        kind: "confirmation-required",
      },
      modelResult: {
        action: "ask",
        interaction: {
          applyMethod: "voice.pi.relay",
          kind: "confirmation-required",
          requiresTrustedGesture: true,
        },
        status: "confirmation-required",
      },
    });
    expect(JSON.stringify(result.modelResult)).not.toContain(
      call.args.utterance,
    );
    expect(JSON.stringify(result.modelResult)).not.toContain(
      result.interaction?.confirmation.proof,
    );
  });

  it("keeps one command identity for retries and rejects conflicting call input", async () => {
    if (database === undefined) throw new Error("setup");
    await prepareRunningPiSession(database);
    const context = await showOrchestratorContext(database);
    const first = await callOrchestrator(database, context.scope.id, {
      args: { action: "ask", utterance: "Check status." },
      toolCallId: "call_voice_replay_01",
      toolName: "maia",
    });
    const replay = await callOrchestrator(database, context.scope.id, {
      args: { action: "ask", utterance: "Check status." },
      toolCallId: "call_voice_replay_01",
      toolName: "maia",
    });
    const conflict = await callOrchestrator(database, context.scope.id, {
      args: { action: "ask", utterance: "Do something else." },
      toolCallId: "call_voice_replay_01",
      toolName: "maia",
    });

    expect(replay).toEqual(first);
    expect(conflict).toMatchObject({
      interaction: nullValue,
      modelResult: {
        action: "ask",
        error: { code: "call_conflict" },
        status: "rejected",
      },
    });
  });

  it("rejects malformed and stale-scope calls without a preview", async () => {
    if (database === undefined) throw new Error("setup");
    const authority = await prepareRunningPiSession(database);
    const context = await showOrchestratorContext(database);
    const invalid = await callOrchestrator(database, context.scope.id, {
      args: { action: "ask", utterance: "" },
      toolCallId: "call_voice_invalid_01",
      toolName: "maia",
    });
    await advanceVoiceWorkspaceContext(database, authority);
    const stale = await callOrchestrator(database, context.scope.id, {
      args: { action: "ask", utterance: "Do not preview this." },
      toolCallId: "call_voice_stale_01",
      toolName: "maia",
    });

    expect(invalid).toMatchObject({
      interaction: nullValue,
      modelResult: {
        action: "ask",
        error: { code: "invalid_input" },
        status: "rejected",
      },
    });
    expect(stale).toMatchObject({
      interaction: nullValue,
      modelResult: {
        action: "ask",
        error: { code: "scope_stale" },
        status: "rejected",
      },
    });
  });
});
