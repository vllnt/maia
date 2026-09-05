import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../project-workspace/storage/request-digest.js";
import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { ResolvedProfilePaths } from "../runtime/profile-paths.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/request-digest.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/node-database.js";

import {
  executeVoicePiRelayRequest,
  executeVoiceRequest,
} from "./application.js";
import type { VoicePiRelayDispatch, VoicePiRelayEffect } from "./effect.js";
import { voicePiRelayRequestDigest } from "./request-digest.js";
import {
  claimPreparedVoicePiRelay as claimPreparedVoicePiRelayAt,
  reconcileVoicePiRelay,
} from "./storage.js";

const actorId = "actor_local_user";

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
    profile: "pi-rpc" as const,
    runtime: "pi" as const,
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
    profile: "pi-rpc" as const,
    runtime: "pi" as const,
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
let paths: ResolvedProfilePaths | undefined;

beforeEach(async () => {
  paths = await makePaths();
  database = await Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
});

afterEach(async () => {
  if (database !== undefined) await Effect.runPromise(database.release);
  if (paths !== undefined)
    await rm(paths.stateDirectory, { force: true, recursive: true });
  database = undefined;
  paths = undefined;
});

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
      executeVoiceRequest(database, undefined, {
        method: "voice.pi.relay.preview",
        parameters: previewParameters,
      }),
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
        executeVoiceRequest(database, relay, {
          method: "voice.pi.relay.preview",
          parameters: previewParametersFor(authority),
        }),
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
        executeVoiceRequest(database, undefined, {
          method: "voice.pi.relay.preview",
          parameters: {
            ...previewParametersFor(authority, request.parameters.commandId),
            expectedContextRevision: "2",
          },
        }),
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
});
