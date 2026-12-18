import {
  ADOPTION_REFUSED_ERROR_CODE,
  type LocalNodeRequestPayload,
  type SessionShowResult,
  type TurnShowResult,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { InstalledHarnessInventoryObservation } from "../harness/installed/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../runtime/process/resource/contract/index.js";
import { makeSessionLaunchGate } from "../session/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import type { LiveTerminalRuntimeService } from "../terminal/live/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../testing/executor-registry.js";

import { executeLocalControlRequest } from "./control-request.js";
import { sessionRequestServices } from "./feature-handlers.js";

const inaccessible = (): never => {
  throw new Error("Unavailable live Terminal routing touched a service.");
};

const makeInaccessibleServices = (): Parameters<
  typeof executeLocalControlRequest
>[0] => ({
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
  read: () => routedFailure("terminal.read"),
  releaseController: () => routedFailure("terminal.controller.release"),
  requestController: () => routedFailure("terminal.controller.request"),
  resize: () => routedFailure("terminal.session.resize"),
  screen: () => routedFailure("terminal.screen"),
  showControllerRequest: () =>
    routedFailure("terminal.controller.request.show"),
  signal: () => routedFailure("terminal.session.signal"),
  wait: () => routedFailure("terminal.wait"),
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

const sessionShowResult: SessionShowResult = {
  method: "session.show",
  session: {
    createdAt,
    id: "session_blocked",
    projectId: "project_blocked",
    revision: "1",
    schemaVersion: 4,
    state: "running",
    updatedAt: createdAt,
    workspaceId: "workspace_blocked",
    workspaceRevision: "1",
  },
};

const noPersistedCommand: NodeDatabaseResource["findCommand"] = () =>
  Effect.succeed(Option.getOrUndefined(Option.none()));

const makeTurnServices = (
  runtime: "codex" | "pi",
  managedPiAvailable = true,
  memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>,
): Parameters<typeof executeLocalControlRequest>[0] => {
  const runtimeService = {
    activateSession: () => candidateFailure("session.start"),
    interruptRunningTurn: () => candidateFailure("turn.interrupt"),
    wakeSession: () => candidateFailure("turn.send"),
  };
  return {
    codex: { probe: () => inaccessible() },
    database: {
      findCommand: noPersistedCommand,
      prepareTurnInterrupt: () => candidateFailure("turn.interrupt"),
      readSessionIdentity: () =>
        Effect.succeed(
          runtime === "pi"
            ? ({ profile: "pi-rpc", runtime: "pi" } as const)
            : ({ profile: "codex", runtime: "codex" } as const),
        ),
      readSessionStopRevision: () => Effect.succeed("0"),
      sendTurn: () => candidateFailure("turn.send"),
      showSession: () => Effect.succeed(sessionShowResult),
      showTurn: () => Effect.succeed(turnShowResult),
      toolRules: { check: () => Effect.void },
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
    ...(memoryHeadroom === undefined ? {} : { memoryHeadroom }),
    ...(runtime === "pi" && managedPiAvailable ? { pi: runtimeService } : {}),
    profile: "default",
    runtimeDirectory: "/test-only",
    get terminal(): never {
      return inaccessible();
    },
  };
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

  it.each(requests.filter((request) => request.method !== "turn.show"))(
    "denies legacy Codex $method before persistence",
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
      expect(failure.message).toContain("Legacy Session turns");
    },
  );

  it("keeps legacy Codex turn.show readable without runtime authorization", async () => {
    const result = await Effect.runPromise(
      executeLocalControlRequest(
        makeTurnServices("codex"),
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

  describe("under memory pressure", () => {
    const pressure = Effect.fail(
      makeNodeRuntimeError("saturated", "memory below threshold", true),
    );
    const failureOf = (request: (typeof requests)[number]) =>
      Effect.runPromise(
        executeLocalControlRequest(
          makeTurnServices("pi", true, pressure),
          request,
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );

    it("refuses a new turn.send before the database or the runtime sees it", async () => {
      expect(await failureOf(requests[1])).toMatchObject({
        code: "saturated",
        retryable: true,
      });
    });

    it("leaves turn.interrupt to its own path: a running turn stays stoppable", async () => {
      expect(await failureOf(requests[0])).toMatchObject({
        code: "storage_conflict",
        message: "turn.interrupt",
      });
    });
  });

  it("routes ordinary Pi turn.show after runtime discrimination", async () => {
    const result = await Effect.runPromise(
      executeLocalControlRequest(
        makeTurnServices("pi"),
        requests[2],
        "correlation_test",
      ).pipe(Effect.provideService(RepositoryInspector, inspector)),
    );
    expect(result).toEqual(turnShowResult);
  });

  it.each(requests.filter((request) => request.method !== "turn.show"))(
    "fails closed for ordinary Pi $method when managed Pi is unavailable",
    async (request) => {
      const failure = await Effect.runPromise(
        executeLocalControlRequest(
          makeTurnServices("pi", false),
          request,
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({
        code: "command_not_implemented",
        message: "Managed Pi turns are not enabled by this node.",
      });
    },
  );
});

describe("local control Session runtime routing", () => {
  it("does not inspect the Codex probe boundary for Session start", async () => {
    const services = makeTurnServices("pi", false);
    Object.defineProperty(services, "codex", { get: inaccessible });
    const failure = await Effect.runPromise(
      executeLocalControlRequest(
        services,
        {
          method: "session.start",
          parameters: {
            commandId: "command_fixed_pi_start",
            expectedRevision: "1",
            sessionId: "session_blocked",
          },
        },
        "correlation_test",
      ).pipe(
        Effect.provideService(RepositoryInspector, inspector),
        Effect.flip,
      ),
    );
    expect(failure).toMatchObject({
      code: "configuration_invalid",
      message: "The managed Pi provider selection is unavailable.",
    });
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
          },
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

const lifecycleServices = (
  state: "running" | "stopped",
  calls: string[],
  teardownEnded = true,
): Parameters<typeof executeLocalControlRequest>[0] => {
  const composed: Parameters<typeof executeLocalControlRequest>[0] =
    Object.create(makeInaccessibleServices(), {
      database: {
        value: {
          findCommand: noPersistedCommand,
          inPlaceSwitch: { refuseHeld: () => Effect.void },
          launches: makeSessionLaunchGate(),
          listSessionActivations: () => Effect.succeed([]),
          readSessionWorkingDirectory: () => Effect.succeed("/runtime"),
          resumeSession: () =>
            Effect.sync(() => calls.push("database.resume")).pipe(
              Effect.andThen(
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    `The session is ${state}.`,
                    true,
                  ),
                ),
              ),
            ),
          showSession: () =>
            Effect.succeed({
              ...sessionShowResult,
              session: {
                ...sessionShowResult.session,
                executor: { connectionId: "connection_a", kind: "claude-code" },
                state,
              },
            }),
          toolRules: { check: () => Effect.void },
        },
      },
      executors: {
        value: testExecutorRegistry({
          ["claude-code"]: {
            activateSession: () => Effect.die("A resume never activates."),
            interruptRunningTurn: () =>
              Effect.die("A resume never interrupts."),
            observeSessions: Effect.succeed([]),
            steerRunningTurn: steerUnsupported,
            stopSession: () =>
              Effect.sync(() => {
                calls.push("runtime.stop");
                return teardownEnded;
              }),
            wakeSession: () => Effect.void,
          },
        }),
      },
      maiaVersion: { value: "0.0.0" },
      runtimeDirectory: { value: "/runtime" },
    });
  return composed;
};

describe("local control Session lifecycle routing", () => {
  it("verifies the opened Session model when the binding inherits a model", async () => {
    const verified: (string | undefined)[] = [];
    const composed: Parameters<typeof executeLocalControlRequest>[0] =
      Object.create(makeInaccessibleServices(), {
        connectionUsage: {
          value: {
            verifyModelDefault: (_connection: unknown, model?: string) =>
              Effect.sync(() => {
                verified.push(model);
              }),
          },
        },
        database: {
          value: {
            readConnection: () => Effect.succeed({}),
            readSessionActivation: () => Effect.void,
          },
        },
        executors: {
          value: testExecutorRegistry({
            ["codex-cli"]: {
              activateSession: () => Effect.die("Unexpected activation"),
              interruptRunningTurn: () => Effect.die("Unexpected interrupt"),
              observeSessions: Effect.succeed([]),
              openedModelOf: () => Effect.succeed({ model: "opened-model" }),
              steerRunningTurn: steerUnsupported,
              stopSession: () => Effect.die("Unexpected stop"),
              wakeSession: () => Effect.void,
            },
          }),
        },
        maiaVersion: { value: "0.0.0" },
        runtimeDirectory: { value: "/runtime" },
      });
    const verify = sessionRequestServices(
      composed,
      inspector,
    ).verifyModelDefault;
    if (verify === undefined) throw new Error("Missing model default verifier");
    await Effect.runPromise(verify("connection_a", undefined, "session_a"));
    await Effect.runPromise(
      verify("connection_a", "explicit-model", "session_a"),
    );
    expect(verified).toEqual(["opened-model", "explicit-model"]);
  });

  it.each([
    ["stopped", ["runtime.stop", "database.resume"]],
    ["running", ["database.resume"]],
  ] as const)(
    "drains a stale runtime before resuming a %s Session, never a live one",
    async (state, expected) => {
      const calls: string[] = [];
      const failure = await Effect.runPromise(
        executeLocalControlRequest(
          lifecycleServices(state, calls),
          {
            method: "session.resume",
            parameters: {
              commandId: "command_resume_routing",
              expectedRevision: "1",
              sessionId: "session_blocked",
            },
          },
          "correlation_test",
        ).pipe(
          Effect.provideService(RepositoryInspector, inspector),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({ code: "storage_conflict" });
      expect(calls).toEqual(expected);
    },
  );

  it("refuses a resume while the previous runtime is still stopping", async () => {
    const calls: string[] = [];
    const failure = await Effect.runPromise(
      executeLocalControlRequest(
        lifecycleServices("stopped", calls, false),
        {
          method: "session.resume",
          parameters: {
            commandId: "command_resume_stopping",
            expectedRevision: "1",
            sessionId: "session_blocked",
          },
        },
        "correlation_test",
      ).pipe(
        Effect.provideService(RepositoryInspector, inspector),
        Effect.flip,
      ),
    );
    expect(failure).toMatchObject({ code: "saturated", retryable: true });
    expect(calls).toEqual(["runtime.stop"]);
  });
});

/** Feature dispatch keeps each operation's context, guards and optional services. */
const attachedCredential = Uint8Array.from([7, 7, 7]);

/** A service whose every method records its call and fails with its name. */
const recording = (name: string, calls: string[]): object =>
  new Proxy(
    {},
    {
      get: (_target, key) => () => {
        calls.push(`${name}.${String(key)}`);
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", `${name}.${String(key)}`),
        );
      },
    },
  );

const withServices = (
  base: Parameters<typeof executeLocalControlRequest>[0],
  overrides: Readonly<Record<string, unknown>>,
): Parameters<typeof executeLocalControlRequest>[0] =>
  Object.create(
    base,
    Object.fromEntries(
      Object.entries(overrides).map(([key, value]) => [key, { value }]),
    ),
  ) as Parameters<typeof executeLocalControlRequest>[0];

const executeWith = (
  composed: Parameters<typeof executeLocalControlRequest>[0],
  request: Parameters<typeof executeLocalControlRequest>[1],
  context: Parameters<typeof executeLocalControlRequest>[2],
) =>
  Effect.runPromise(
    executeLocalControlRequest(composed, request, context).pipe(
      Effect.provideService(RepositoryInspector, inspector),
      Effect.flip,
    ),
  );

const operatorRecordRequests = [
  ["approval.list", { limit: 10 }, /^Approvals require/u],
  [
    "approval.respond",
    {
      approvalId: "approval_01",
      commandId: "command_01",
      decision: "approve",
      requestDigest: `sha256:${"a".repeat(64)}`,
    },
    /^Approvals require/u,
  ],
  ["inbox.list", { limit: 10 }, /^The inbox requires/u],
  [
    "inbox.respond",
    {
      commandId: "command_01",
      decision: "approve",
      itemId: `inbox_${"a".repeat(32)}`,
      requestDigest: `sha256:${"a".repeat(64)}`,
    },
    /^The inbox requires/u,
  ],
  ["connection.list", { limit: 10 }, /^Connections require/u],
  [
    "connection.show",
    { connectionId: "connection_01" },
    /^Connections require/u,
  ],
  ["discovery.sessions.list", {}, /operator/u],
  ["session.history.read", { sessionId: "session_01" }, /operator/u],
  [
    "session.history.search",
    { limit: 5, query: "text", sessionId: "session_01" },
    /operator/u,
  ],
  ["interaction.list", { limit: 10 }, /^External interactions require/u],
  ["port.lease.list", { limit: 10 }, /^Port leases require/u],
  [
    "run.ledger.list",
    { limit: 10, workspaceId: "workspace_01" },
    /^The Run ledger requires/u,
  ],
  ["node.remote.list", {}, /operator/u],
  ["presentation.catalog.show", {}, /^Presentation requires/u],
  [
    "connection.state.set",
    {
      commandId: "command_01",
      connectionId: "connection_01",
      expectedRevision: "1",
      state: "disabled",
    },
    /^Connections require/u,
  ],
  [
    "interaction.create",
    {
      commandId: "command_01",
      kind: "question",
      prompt: "Continue?",
      sessionId: "session_01",
    },
    /^External interactions require/u,
  ],
  [
    "node.remote.install.confirm",
    { commandId: "command_01", name: "remote_01" },
    /operator/u,
  ],
] as const;

type AdoptionRecord = {
  readonly executor: string;
  readonly nativeId: string;
};

const adoptedResume = (
  calls: string[],
  options: { readonly adoption?: AdoptionRecord; readonly discovery: boolean },
) => {
  const base = lifecycleServices("stopped", calls);
  return withServices(base, {
    database: {
      ...base.database,
      readSessionAdoption: () =>
        Effect.sync(() => {
          calls.push("database.readSessionAdoption");
          return options.adoption;
        }),
    },
    ...(options.discovery
      ? {
          discovery: {
            claude: recording("claude", calls),
            codex: {
              show: () =>
                Effect.sync(() => {
                  calls.push("codex.show");
                }),
            },
            fileSystem: recording("fileSystem", calls),
          },
        }
      : {}),
  });
};

const adoptedResumeRequest = {
  method: "session.resume",
  parameters: {
    commandId: "command_resume_adopted",
    expectedRevision: "1",
    sessionId: "session_blocked",
  },
} as const;

describe("local control feature dispatch", () => {
  it.each(operatorRecordRequests)(
    "forwards an attached credential to %s, which refuses it before any service",
    async (method, parameters, message) => {
      const calls: string[] = [];
      const composed = withServices(makeInaccessibleServices(), {
        database: recording("database", calls),
        discovery: {
          claude: recording("claude", calls),
          codex: recording("codex", calls),
          fileSystem: recording("fileSystem", calls),
        },
      });
      const failure = await executeWith(
        composed,
        { method, parameters } as Parameters<
          typeof executeLocalControlRequest
        >[1],
        {
          commandId: "command_attached",
          invocationCredential: attachedCredential,
        },
      );
      expect(failure).toMatchObject({ code: "authentication_failed" });
      expect(failure.message).toMatch(message);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["approval.list", { limit: 10 }],
    ["port.lease.list", { limit: 10 }],
    ["discovery.sessions.list", {}],
    ["session.history.read", { sessionId: "session_01" }],
  ] as const)(
    "fails %s closed when its optional service is absent",
    async (method, parameters) => {
      const failure = await executeWith(
        makeInaccessibleServices(),
        { method, parameters } as Parameters<
          typeof executeLocalControlRequest
        >[1],
        "command_unavailable",
      );
      expect(failure).toMatchObject({
        code: "command_not_implemented",
        retryable: false,
      });
    },
  );

  it("routes a legacy terminal.create to storage and an interactive one to the live runtime", async () => {
    const calls: string[] = [];
    const legacy = await executeWith(
      withServices(activatedServices, {
        database: recording("database", calls),
      }),
      {
        method: "terminal.create",
        parameters: {
          commandId: "command_terminal_legacy",
          expectedRevision: "0",
          workspaceId: "workspace_legacy",
        },
      },
      "command_terminal_legacy",
    );
    expect(legacy).toMatchObject({ code: "storage_conflict" });
    expect(legacy.message).toMatch(/^database\./u);
    expect(calls.length).toBeGreaterThan(0);
    calls.splice(0);
    const interactive = await executeWith(
      withServices(activatedServices, {
        database: recording("database", calls),
      }),
      terminalRequests.find(
        ({ method }) => method === "terminal.create",
      ) as Parameters<typeof executeLocalControlRequest>[1],
      "command_terminal_live",
    );
    expect(interactive).toMatchObject({
      code: "storage_conflict",
      message: "terminal.create",
    });
    expect(calls).toEqual([]);
  });

  it("reads terminal output from the live runtime, never from storage", async () => {
    const calls: string[] = [];
    const failure = await executeWith(
      withServices(activatedServices, {
        database: recording("database", calls),
      }),
      {
        method: "terminal.read",
        parameters: {
          afterChunkCursor: "0",
          limit: 1,
          terminalId: "terminal_live",
        },
      },
      "command_terminal_read",
    );
    expect(failure).toMatchObject({
      code: "storage_conflict",
      message: "terminal.read",
    });
    expect(calls).toEqual([]);
  });

  it("refuses an adopted Session it cannot prove idle before stopping or resuming anything", async () => {
    const calls: string[] = [];
    const failure = await executeWith(
      adoptedResume(calls, {
        adoption: { executor: "codex-cli", nativeId: "thread_01" },
        discovery: true,
      }),
      adoptedResumeRequest,
      "command_resume_adopted",
    );
    expect(failure).toMatchObject({ code: ADOPTION_REFUSED_ERROR_CODE });
    expect(calls).toEqual(["database.readSessionAdoption", "codex.show"]);
  });

  it("resumes a Session without an adoption only after the preflight", async () => {
    const calls: string[] = [];
    const failure = await executeWith(
      adoptedResume(calls, { discovery: true }),
      adoptedResumeRequest,
      "command_resume_adopted",
    );
    expect(failure).toMatchObject({ code: "storage_conflict" });
    expect(calls).toEqual([
      "database.readSessionAdoption",
      "runtime.stop",
      "database.resume",
    ]);
  });

  it("skips the adoption preflight on a Node built without discovery", async () => {
    const calls: string[] = [];
    await executeWith(
      adoptedResume(calls, {
        adoption: { executor: "codex-cli", nativeId: "thread_01" },
        discovery: false,
      }),
      adoptedResumeRequest,
      "command_resume_adopted",
    );
    expect(calls).toEqual(["runtime.stop", "database.resume"]);
  });
});
