import type {
  LocalNodeRequestPayload,
  SessionShowResult,
  TurnShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { InstalledHarnessInventoryObservation } from "../harness/installed/scan.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { ProcessResourceManagerService } from "../runtime/process/resource/contract.js";
import { withTurnSourceCandidateTestAuthority } from "../session/turn/application/source-candidate-authority.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";
import type { LiveTerminalRuntimeService } from "../terminal/live-service.js";

import { executeLocalControlRequest } from "./control-request.js";

const inaccessible = (): never => {
  throw new Error("Unavailable live Terminal routing touched a service.");
};

const makeInaccessibleServices = (
  turnSourceCandidateTestAuthority?: unknown,
): Parameters<typeof executeLocalControlRequest>[0] => ({
  get codex(): never {
    return inaccessible();
  },
  get database(): never {
    return inaccessible();
  },
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  profile: "default",
  get runtimeDirectory(): never {
    return inaccessible();
  },
  get terminal(): never {
    return inaccessible();
  },
  ...(turnSourceCandidateTestAuthority === undefined
    ? {}
    : { turnSourceCandidateTestAuthority }),
});

const services = makeInaccessibleServices();

const missingMailboxActionResolver = () =>
  Effect.succeed({
    allowedActions: [],
    attachmentId: "attachment_mailbox_test",
    expiresAt: "2026-08-21T13:15:00.000Z",
    issuedAt: "2026-08-21T13:00:00.000Z",
    processOwnerId: "process_owner_mailbox_test",
    revision: "1",
    schemaVersion: "maia.invocation-context/v1" as const,
    sessionId: "session_attached",
    state: "active" as const,
    workspaceId: "workspace_attached",
  });

const inspector = RepositoryInspector.of({
  inspect: () => inaccessible(),
  revalidate: () => inaccessible(),
});

const controller = {
  epoch: "1",
  expiresAt: "2026-08-12T03:00:00.000Z",
  id: "controller_live",
  revision: "1",
  terminalGeneration: 1,
  terminalId: "terminal_live",
} as const;

const controllerFence = {
  commandId: "command_terminal_live",
  controller,
  expectedTerminalRevision: "1",
  terminalId: "terminal_live",
} as const;

const terminalRequests = [
  {
    method: "terminal.controller.acquire",
    parameters: {
      commandId: "command_terminal_live",
      controllerRequestId: "controller_request_live",
      expectedTerminalRevision: "1",
      terminalGeneration: 1,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.controller.release",
    parameters: controllerFence,
  },
  {
    method: "terminal.controller.renew",
    parameters: { ...controllerFence, requestedLeaseDurationMs: 1000 },
  },
  {
    method: "terminal.controller.request",
    parameters: {
      commandId: "command_terminal_live",
      requestedLeaseDurationMs: 1000,
      terminalGeneration: 1,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.controller.request.show",
    parameters: {
      controllerRequestId: "controller_request_live",
      terminalGeneration: 1,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.create",
    parameters: {
      columns: 80,
      commandId: "command_terminal_live",
      expectedRevision: "0",
      mode: "interactive",
      rows: 24,
      workspaceId: "workspace_live",
    },
  },
  {
    method: "terminal.input.write",
    parameters: {
      ...controllerFence,
      bytesBase64: "YQ==",
      inputId: "input_live",
      inputSequence: 1,
    },
  },
  {
    method: "terminal.mutation.reconcile",
    parameters: {
      commandId: "command_terminal_live",
      mutationSequence: 1,
      operation: "write",
      terminalGeneration: 1,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.observer.attach",
    parameters: {
      afterCursor: "0",
      attachId: "attach_live",
      commandId: "command_terminal_live",
      requestedLeaseDurationMs: 1000,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.observer.check",
    parameters: {
      afterCursor: "0",
      limit: 1,
      observerId: "observer_live",
      terminalId: "terminal_live",
      waitMilliseconds: 0,
    },
  },
  {
    method: "terminal.observer.detach",
    parameters: {
      observerId: "observer_live",
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.observer.resync",
    parameters: { terminalId: "terminal_live" },
  },
  {
    method: "terminal.session.close",
    parameters: controllerFence,
  },
  {
    method: "terminal.session.delete",
    parameters: {
      commandId: "command_terminal_live",
      expectedTerminalRevision: "1",
      terminalGeneration: 1,
      terminalId: "terminal_live",
    },
  },
  {
    method: "terminal.session.resize",
    parameters: { ...controllerFence, columns: 80, rows: 24 },
  },
  {
    method: "terminal.session.restart",
    parameters: controllerFence,
  },
  {
    method: "terminal.session.signal",
    parameters: { ...controllerFence, signal: "interrupt" },
  },
] as const satisfies readonly LocalNodeRequestPayload[];

const activatedMethods = new Set<LocalNodeRequestPayload["method"]>([
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.controller.request",
  "terminal.controller.request.show",
  "terminal.create",
  "terminal.input.write",
  "terminal.session.close",
  "terminal.session.resize",
  "terminal.session.signal",
]);

const unavailableRequests = terminalRequests.filter(
  (request) => !activatedMethods.has(request.method),
);
const activatedRequests = terminalRequests.filter((request) =>
  activatedMethods.has(request.method),
);

const routedFailure = (method: string) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", method));

const terminalRuntime: LiveTerminalRuntimeService = {
  acquireController: () => routedFailure("terminal.controller.acquire"),
  close: () => routedFailure("terminal.session.close"),
  create: () => routedFailure("terminal.create"),
  failure: Effect.never,
  releaseController: () => routedFailure("terminal.controller.release"),
  requestController: () => routedFailure("terminal.controller.request"),
  resize: () => routedFailure("terminal.session.resize"),
  showControllerRequest: () =>
    routedFailure("terminal.controller.request.show"),
  signal: () => routedFailure("terminal.session.signal"),
  write: () => routedFailure("terminal.input.write"),
};

const activatedServices: Parameters<typeof executeLocalControlRequest>[0] = {
  get codex(): never {
    return inaccessible();
  },
  get database(): never {
    return inaccessible();
  },
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  profile: "default",
  get runtimeDirectory(): never {
    return inaccessible();
  },
  terminal: terminalRuntime,
};

const candidateFailure = (method: string) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", method));

const createdAt = "2026-08-17T20:00:00.000Z";
const turnShowResult: TurnShowResult = {
  method: "turn.show",
  turn: {
    createdAt,
    id: "turn_blocked",
    input: { text: "This must remain runtime-gated.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_blocked",
    sessionRevision: "1",
    state: "queued",
    updatedAt: createdAt,
  },
};

const sessionShowResult = (runtime: "codex" | "pi"): SessionShowResult => ({
  method: "session.show",
  session: {
    createdAt,
    id: "session_blocked",
    ...(runtime === "codex"
      ? { profile: "codex" as const, runtime: "codex" as const }
      : { profile: "pi-rpc" as const, runtime: "pi" as const }),
    projectId: "project_blocked",
    revision: "1",
    schemaVersion: 3,
    state: "running",
    updatedAt: createdAt,
    workspaceId: "workspace_blocked",
    workspaceRevision: "1",
  },
});

const makeTurnServices = (
  runtime: "codex" | "pi",
  turnSourceCandidateTestAuthority?: unknown,
  piAuthorizationState: "active" | "cleanup_unknown" = "active",
): Parameters<typeof executeLocalControlRequest>[0] => {
  const runtimeService = {
    interruptRunningTurn: () => candidateFailure("turn.interrupt"),
    wakeSession: () => candidateFailure("turn.send"),
  };
  return {
    codex: runtimeService as unknown as Parameters<
      typeof executeLocalControlRequest
    >[0]["codex"],
    database: {
      findCommand: () => candidateFailure("turn.send"),
      prepareTurnInterrupt: () => candidateFailure("turn.interrupt"),
      sendTurn: () => candidateFailure("turn.send"),
      showPiRpcIntegrationAuthorization: () =>
        Effect.succeed({
          activeUnsettledPermits: 1,
          authorization: {
            adapterVersion: "pi-rpc-v1",
            artifact: { packageVersion: "0.84.2" },
            conversationPolicyRevision: "adr-009-pi-rpc-conversation-v2",
            ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
            state: piAuthorizationState,
            vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
          },
          revokingUnsettledPermits: 0,
        }),
      showSession: () => Effect.succeed(sessionShowResult(runtime)),
      showTurn: () => Effect.succeed(turnShowResult),
    } as unknown as NodeDatabaseResource,
    get execution(): never {
      return inaccessible();
    },
    get installedHarnesses(): never {
      return inaccessible();
    },
    maiaVersion: "0.0.0",
    get monitor(): never {
      return inaccessible();
    },
    ...(runtime === "pi"
      ? {
          piRpc: runtimeService as unknown as Parameters<
            typeof executeLocalControlRequest
          >[0]["piRpc"],
        }
      : {}),
    profile: "default",
    runtimeDirectory: "/test-only",
    get terminal(): never {
      return inaccessible();
    },
    ...(turnSourceCandidateTestAuthority === undefined
      ? {}
      : { turnSourceCandidateTestAuthority }),
  };
};

const candidateServices = withTurnSourceCandidateTestAuthority((authority) =>
  makeTurnServices("codex", authority),
);

const withActiveCodexAuthorization = () => {
  const services = makeTurnServices("codex");
  Object.assign(services.database, {
    showCodexIntegrationAuthorization: () =>
      Effect.succeed({
        activeUnsettledPermits: 1,
        authorization: {
          adapterVersion: "codex-app-server-v1",
          executablePath: "/usr/bin/codex",
          executableSha256: "a".repeat(64),
          ownerKinds: ["codex-probe", "codex-session"],
          planDigest: "b".repeat(64),
          planId: "plan_codex_turn",
          revision: "1",
          sandboxPolicyRevision: "adr-009-codex-sandbox-v1",
          state: "active",
          vouchPolicyRevision: "adr-009-codex-vouch-v1",
        },
        revokingUnsettledPermits: 0,
      }),
  });
  return services;
};

const executeRejectedRequest = (
  request: Parameters<typeof executeLocalControlRequest>[1],
) =>
  Effect.runPromise(
    executeLocalControlRequest(services, request, "correlation_test").pipe(
      Effect.provideService(RepositoryInspector, inspector),
      Effect.flip,
    ),
  );

const executeActivatedRequest = (
  request: Parameters<typeof executeLocalControlRequest>[1],
) =>
  Effect.runPromise(
    executeLocalControlRequest(
      activatedServices,
      request,
      "correlation_test",
    ).pipe(Effect.provideService(RepositoryInspector, inspector), Effect.flip),
  );

const executeCandidateRequest = (
  request: Parameters<typeof executeLocalControlRequest>[1],
) =>
  executeLocalControlRequest(
    candidateServices,
    request,
    "correlation_test",
  ).pipe(Effect.provideService(RepositoryInspector, inspector));

describe("local control Terminal routing", () => {
  it.each(unavailableRequests)(
    "fails closed for $method at the exported boundary",
    async (request) => {
      const failure = await executeRejectedRequest(request);
      expect(failure).toMatchObject({
        code: "command_not_implemented",
        retryable: false,
      });
    },
  );

  it.each(activatedRequests)(
    "routes activated $method through the live Terminal service",
    async (request) => {
      const failure = await executeActivatedRequest(request);
      expect(failure).toMatchObject({
        code: "storage_conflict",
        message: request.method,
      });
    },
  );
});

describe("local control Session mailbox routing", () => {
  const requests = [
    {
      method: "session.inbox.ack",
      parameters: {
        commandId: "command_mailbox_ack",
        deliveryId: "delivery_01",
        expectedMailboxRevision: "1",
      },
    },
    { method: "session.inbox.check", parameters: {} },
    {
      method: "session.message.send",
      parameters: {
        body: "hello",
        commandId: "command_mailbox_send",
        recipientSessionId: "session_recipient",
        subject: "subject",
      },
    },
  ] as const;

  it.each(requests)(
    "fails closed for $method before IC1 binding",
    async (request) => {
      const failure = await executeRejectedRequest(request);
      expect(failure).toMatchObject({
        code: "command_not_implemented",
        retryable: false,
      });
    },
  );

  it("derives every mailbox owner and request digest from the attached Session", async () => {
    const calls: unknown[] = [];
    const attachment = {
      allowedActions: requests.map((request) => request.method),
      attachmentId: "attachment_mailbox_test",
      expiresAt: "2026-08-21T13:15:00.000Z",
      issuedAt: "2026-08-21T13:00:00.000Z",
      processOwnerId: "process_owner_mailbox_test",
      revision: "1",
      schemaVersion: "maia.invocation-context/v1" as const,
      sessionId: "session_attached",
      state: "active" as const,
      workspaceId: "workspace_attached",
    };
    const database = {
      acknowledgeSessionDelivery: (input: unknown) => {
        calls.push(input);
        return candidateFailure("session.inbox.ack");
      },
      checkSessionInbox: (input: unknown) => {
        calls.push(input);
        return candidateFailure("session.inbox.check");
      },
      sendSessionMessage: (input: unknown) => {
        calls.push(input);
        return candidateFailure("session.message.send");
      },
    } as unknown as NodeDatabaseResource;
    const attachedServices: Parameters<typeof executeLocalControlRequest>[0] =
      Object.create(makeInaccessibleServices(), {
        database: { value: database },
        invocationAttachment: { value: () => Effect.succeed(attachment) },
      });

    await Promise.all(
      requests.map(async (request) => {
        const failure = await Effect.runPromise(
          executeLocalControlRequest(attachedServices, request, {
            commandId: "correlation_test",
            invocationCredential: new Uint8Array(32),
          }).pipe(
            Effect.provideService(RepositoryInspector, inspector),
            Effect.flip,
          ),
        );
        expect(failure).toMatchObject({
          code: "storage_conflict",
          message: request.method,
        });
      }),
    );

    expect(calls).toMatchObject([
      {
        actorId: "actor_local_user",
        sessionId: "session_attached",
        workspaceId: "workspace_attached",
      },
      {
        sessionId: "session_attached",
        workspaceId: "workspace_attached",
      },
      {
        actorId: "actor_local_user",
        senderSessionId: "session_attached",
        workspaceId: "workspace_attached",
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain("attachment_mailbox_test");
    expect(JSON.stringify(calls)).not.toContain("process_owner_mailbox_test");
  });

  it("rejects missing or wrong-action auxiliary authority without touching storage", async () => {
    const attachedServices: Parameters<typeof executeLocalControlRequest>[0] =
      Object.create(makeInaccessibleServices(), {
        invocationAttachment: { value: missingMailboxActionResolver },
      });
    await Promise.all(
      [
        { commandId: "correlation_test" },
        {
          commandId: "correlation_test",
          invocationCredential: new Uint8Array(32),
        },
      ].map(async (context) => {
        const failure = await Effect.runPromise(
          executeLocalControlRequest(
            attachedServices,
            requests[0],
            context,
          ).pipe(
            Effect.provideService(RepositoryInspector, inspector),
            Effect.flip,
          ),
        );
        expect(failure).toMatchObject({
          code: "authentication_failed",
          message: "The Invocation attachment is invalid or unavailable.",
        });
      }),
    );
  });
});

describe("local control Turn routing", () => {
  const requests = [
    {
      method: "turn.interrupt",
      parameters: {
        commandId: "command_turn_interrupt_blocked",
        expectedRevision: "1",
        turnId: "turn_blocked",
      },
    },
    {
      method: "turn.send",
      parameters: {
        commandId: "command_turn_blocked",
        expectedRevision: "1",
        input: { text: "This must not be dispatched.", type: "text" },
        sessionId: "session_blocked",
      },
    },
    {
      method: "turn.show",
      parameters: { turnId: "turn_blocked" },
    },
  ] as const satisfies readonly LocalNodeRequestPayload[];

  it.each(requests)(
    "denies ordinary Codex $method after runtime discrimination",
    async (request) => {
      const failure = await Effect.runPromise(
        executeLocalControlRequest(
          makeTurnServices("codex"),
          request,
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({
        code: "command_not_implemented",
        retryable: false,
      });
      expect(failure.message).toContain("not release-enabled");
    },
  );

  it("rejects a forged test authority by exact identity", async () => {
    const failure = await Effect.runPromise(
      executeLocalControlRequest(
        makeTurnServices(
          "codex",
          Symbol("maia.node.turn-source-candidate.test-authority"),
        ),
        requests[0],
        "correlation_test",
      ).pipe(
        Effect.provideService(RepositoryInspector, inspector),
        Effect.flip,
      ),
    );
    expect(failure).toMatchObject({ code: "command_not_implemented" });
  });

  it.each(requests.filter((request) => request.method !== "turn.show"))(
    "routes Codex $method only with the exact internal test authority",
    async (request) => {
      const failure = await Effect.runPromise(
        executeCandidateRequest(request).pipe(Effect.flip),
      );
      expect(failure).toMatchObject({
        code: "storage_conflict",
        message: request.method,
      });
    },
  );

  it("allows Codex turn.show only with the exact internal test authority", async () => {
    const result = await Effect.runPromise(
      executeCandidateRequest(requests[2]),
    );
    expect(result).toEqual(turnShowResult);
  });

  it.each(requests.filter((request) => request.method !== "turn.show"))(
    "routes Codex $method with exact active integration authorization",
    async (request) => {
      const failure = await Effect.runPromise(
        executeLocalControlRequest(
          withActiveCodexAuthorization(),
          request,
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({
        code: "storage_conflict",
        message: request.method,
      });
    },
  );

  it("allows Codex turn.show with exact active integration authorization", async () => {
    const result = await Effect.runPromise(
      executeLocalControlRequest(
        withActiveCodexAuthorization(),
        requests[2],
        "correlation_test",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    expect(result).toEqual(turnShowResult);
  });

  it.each(requests.filter((request) => request.method !== "turn.show"))(
    "routes ordinary Pi $method through the Pi runtime boundary",
    async (request) => {
      const failure = await Effect.runPromise(
        executeLocalControlRequest(
          makeTurnServices("pi"),
          request,
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({
        code: "storage_conflict",
        message: request.method,
      });
    },
  );

  it("routes ordinary Pi turn.show after runtime discrimination", async () => {
    const result = await Effect.runPromise(
      executeLocalControlRequest(
        makeTurnServices("pi", undefined, "cleanup_unknown"),
        requests[2],
        "correlation_test",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    expect(result).toEqual(turnShowResult);
  });
});

describe("local control provider routing", () => {
  it("routes provider.pool.list without touching unrelated services", async () => {
    const providerServices: Parameters<typeof executeLocalControlRequest>[0] =
      Object.create(makeInaccessibleServices(), {
        providerPools: {
          value: {
            list: Effect.succeed({
              method: "provider.pool.list",
              pools: [],
              releaseQualified: false,
              schemaVersion: "maia.provider/v1",
            }),
          },
        },
      });
    const result = await Effect.runPromise(
      executeLocalControlRequest(
        providerServices,
        { method: "provider.pool.list", parameters: {} },
        "command_provider_list",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    expect(result).toEqual({
      method: "provider.pool.list",
      pools: [],
      releaseQualified: false,
      schemaVersion: "maia.provider/v1",
    });
  });
});

describe("local control installed harness routing", () => {
  it.runIf(process.platform === "darwin")(
    "routes one bounded integration status item without filesystem discovery",
    async () => {
      const integrationServices: Parameters<
        typeof executeLocalControlRequest
      >[0] = {
        get codex(): never {
          return inaccessible();
        },
        database: {
          showCodexIntegrationAuthorization: () => Effect.void,
        } as unknown as NodeDatabaseResource,
        get execution(): never {
          return inaccessible();
        },
        installedHarnesses: {
          scan: () => Effect.succeed([]),
        },
        get maiaVersion(): never {
          return inaccessible();
        },
        manager: {} as ProcessResourceManagerService,
        get monitor(): never {
          return inaccessible();
        },
        profile: "default",
        get runtimeDirectory(): never {
          return inaccessible();
        },
        get terminal(): never {
          return inaccessible();
        },
      };

      const result = await Effect.runPromise(
        executeLocalControlRequest(
          integrationServices,
          {
            method: "integration.status.codex",
            parameters: { integration: "codex" },
          },
          "integration_status_correlation",
        ).pipe(Effect.provideService(RepositoryInspector, inspector)),
      );

      expect(result).toEqual({
        integration: "codex",
        items: [
          {
            authorizationAvailable: false,
            nextAction: "plan_and_apply",
            reason: "no_authorization",
          },
        ],
        method: "integration.status.codex",
        releaseQualified: false,
        schemaVersion: 1,
      });
    },
  );

  it("routes the ordinary read before database, runtime probe, configuration, or process services", async () => {
    const inventory: readonly InstalledHarnessInventoryObservation[] = [
      {
        authorized: false,
        detected: false,
        displayName: "Codex",
        harnessId: "codex",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Cursor",
        harnessId: "cursor",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Grok",
        harnessId: "grok",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Mistral Vibe",
        harnessId: "mistral-vibe",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Pi",
        harnessId: "pi",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
    ];
    const inventoryServices: Parameters<typeof executeLocalControlRequest>[0] =
      {
        get codex(): never {
          return inaccessible();
        },
        get database(): never {
          return inaccessible();
        },
        get execution(): never {
          return inaccessible();
        },
        installedHarnesses: {
          scan: () => Effect.succeed(inventory),
        },
        get maiaVersion(): never {
          return inaccessible();
        },
        get monitor(): never {
          return inaccessible();
        },
        profile: "default",
        get runtimeDirectory(): never {
          return inaccessible();
        },
        get terminal(): never {
          return inaccessible();
        },
      };

    const result = await Effect.runPromise(
      executeLocalControlRequest(
        inventoryServices,
        { method: "harness.installed.list", parameters: {} },
        "inventory_control_correlation",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );

    expect(result).toEqual({
      items: inventory,
      method: "harness.installed.list",
      schemaVersion: 2,
    });
  });

  it("routes voice preview and reconcile through storage without composing the external adapter", async () => {
    const calls: unknown[] = [];
    const previewResult = {
      commandId: "command_voice_preview",
      contextRevision: "1",
      expiresAt: "2026-09-03T00:00:30.000Z",
      method: "voice.pi.relay.preview" as const,
      proof: "a".repeat(43),
      releaseQualified: false as const,
      schemaVersion: 2 as const,
      sessionId: "session_voice_preview",
      workspaceId: "workspace_voice_preview",
      workspaceRevision: "1",
    };
    const reconcileWithoutProof = {
      commandId: previewResult.commandId,
      contextRevision: previewResult.contextRevision,
      expiresAt: previewResult.expiresAt,
      method: "voice.pi.relay.reconcile" as const,
      releaseQualified: false as const,
      schemaVersion: 2 as const,
      sessionId: previewResult.sessionId,
      state: "previewed" as const,
      workspaceId: previewResult.workspaceId,
      workspaceRevision: previewResult.workspaceRevision,
    };
    const voiceServices: Parameters<typeof executeLocalControlRequest>[0] =
      Object.create(makeInaccessibleServices(), {
        database: {
          value: {
            previewVoicePiRelay: (input: unknown) => {
              calls.push(input);
              return Effect.succeed(previewResult);
            },
            reconcileVoicePiRelay: (commandId: string) => {
              calls.push(commandId);
              return Effect.succeed(reconcileWithoutProof);
            },
          } as unknown as NodeDatabaseResource,
        },
      });
    const preview = await Effect.runPromise(
      executeLocalControlRequest(
        voiceServices,
        {
          method: "voice.pi.relay.preview",
          parameters: {
            body: "Report status.",
            commandId: previewResult.commandId,
            expectedContextRevision: "1",
            expectedWorkspaceRevision: "1",
            workspaceId: previewResult.workspaceId,
          },
        },
        "voice_preview_correlation",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    const reconciled = await Effect.runPromise(
      executeLocalControlRequest(
        voiceServices,
        {
          method: "voice.pi.relay.reconcile",
          parameters: { commandId: previewResult.commandId },
        },
        "voice_reconcile_correlation",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    expect(preview).toEqual(previewResult);
    expect(reconciled).toEqual(reconcileWithoutProof);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ actorId: "actor_local_user" });
  });

  it("fails closed when the Pi voice relay is not composed", async () => {
    await expect(
      Effect.runPromise(
        executeLocalControlRequest(
          services,
          {
            method: "voice.pi.relay",
            parameters: {
              body: "Report status.",
              commandId: "command_voice_unavailable",
              expectedContextRevision: "1",
              expectedWorkspaceRevision: "1",
              proof: "a".repeat(43),
              sessionId: "session_voice_unavailable",
              workspaceId: "workspace_voice_unavailable",
            },
          },
          "voice_control_correlation",
        ).pipe(Effect.provideService(RepositoryInspector, inspector)),
      ),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
  });
});
