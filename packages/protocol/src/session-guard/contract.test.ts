import { describe, expect, it } from "vitest";

import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../command-receipt/index.js";
import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { invocationContextShowResultSchema } from "../invocation-context/index.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  LOCAL_NODE_REQUEST_METHODS,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";
import { sessionCreateParametersSchema } from "../session/index.js";

import {
  DEFAULT_SESSION_GUARD_LIMITS,
  projectGuardSchema,
  projectGuardSetParametersSchema,
  projectGuardSetResultSchema,
  projectGuardShowResultSchema,
  SESSION_GUARD_BOUNDS,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  sessionGuardLimitsSchema,
} from "./contract.js";

const limits = {
  maxDepth: 2,
  maxLeasesPerSession: 4,
  maxLiveChildren: 3,
  maxMessagesPerMinute: 30,
} as const;
const setGuard = {
  limits,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.session-guard/v1",
  source: "project",
  updatedAt: "2026-10-02T12:00:00.000Z",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: "2026-10-02T12:00:00.000Z",
  eventCursor: "4",
  method: "project.guard.set",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "project_01", type: "project_guard" },
  updatedAt: "2026-10-02T12:00:00.000Z",
} as const;

describe("session guard limits", () => {
  it("defaults to depth 1, so an operator's Session cannot create children", () => {
    expect(DEFAULT_SESSION_GUARD_LIMITS).toEqual({
      maxDepth: 1,
      maxLeasesPerSession: 8,
      maxLiveChildren: 8,
      maxMessagesPerMinute: 60,
    });
    expect(
      sessionGuardLimitsSchema.parse(DEFAULT_SESSION_GUARD_LIMITS),
    ).toEqual(DEFAULT_SESSION_GUARD_LIMITS);
  });

  it("rejects every limit outside its bounds and every non-integer", () => {
    Object.entries(SESSION_GUARD_BOUNDS).forEach(([name, bounds]) => {
      [bounds.minimum - 1, bounds.maximum + 1, bounds.minimum + 0.5].forEach(
        (value) => {
          expect(
            sessionGuardLimitsSchema.safeParse({ ...limits, [name]: value })
              .success,
          ).toBe(false);
        },
      );
      expect(
        sessionGuardLimitsSchema.safeParse({
          ...limits,
          [name]: bounds.maximum,
        }).success,
      ).toBe(true);
    });
    expect(sessionGuardLimitsSchema.safeParse({ maxDepth: 1 }).success).toBe(
      false,
    );
  });

  it("names each limit in its own typed error code", () => {
    expect(SESSION_GUARD_ERROR_CODES).toEqual({
      maxDepth: "guard_depth_exceeded",
      maxLeasesPerSession: "guard_leases_per_session_exceeded",
      maxLiveChildren: "guard_live_children_exceeded",
      maxMessagesPerMinute: "guard_messages_per_minute_exceeded",
    });
    expect(Object.keys(SESSION_GUARD_ERROR_CODES).sort()).toEqual(
      Object.keys(SESSION_GUARD_BOUNDS).sort(),
    );
    expect(SESSION_ROLE_DENIED_ERROR_CODE).toBe("role_denied");
  });
});

describe("Project guard records", () => {
  it("separates defaults at revision 0 from guards a person set", () => {
    const defaults = {
      limits: DEFAULT_SESSION_GUARD_LIMITS,
      projectId: "project_01",
      revision: "0",
      schemaVersion: "maia.session-guard/v1",
      source: "default",
    } as const;
    expect(projectGuardSchema.parse(defaults)).toEqual(defaults);
    expect(projectGuardSchema.parse(setGuard)).toEqual(setGuard);
    expect(
      projectGuardSchema.safeParse({ ...defaults, revision: "1" }).success,
    ).toBe(false);
    expect(
      projectGuardSchema.safeParse({
        ...defaults,
        updatedAt: "2026-10-02T12:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      projectGuardSchema.safeParse({ ...setGuard, revision: "0" }).success,
    ).toBe(false);
  });

  it("binds a set result to its receipt and the next revision", () => {
    const result = {
      commandId: "command_01",
      delivery: "new",
      expectedRevision: "0",
      guard: setGuard,
      method: "project.guard.set",
      receipt,
    } as const;
    expect(projectGuardSetResultSchema.parse(result)).toEqual(result);
    expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    [
      { ...result, expectedRevision: "1" },
      { ...result, receipt: { ...receipt, aggregateRevision: "2" } },
      {
        ...result,
        receipt: { ...receipt, target: { id: "x", type: "project_guard" } },
      },
      { ...result, receipt: { ...receipt, commandId: "command_02" } },
    ].forEach((invalid) => {
      expect(projectGuardSetResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    });
    expect(
      projectGuardShowResultSchema.parse({
        guard: setGuard,
        method: "project.guard.show",
      }),
    ).toEqual({ guard: setGuard, method: "project.guard.show" });
  });

  it("requires exact, complete limits and an expected revision to set", () => {
    const parameters = {
      commandId: "command_01",
      expectedRevision: "0",
      limits,
      projectId: "project_01",
    } as const;
    expect(projectGuardSetParametersSchema.parse(parameters)).toEqual(
      parameters,
    );
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "project.guard.set",
        parameters,
      }),
    ).toEqual({ method: "project.guard.set", parameters });
    expect(
      projectGuardSetParametersSchema.safeParse({
        ...parameters,
        limits: { ...limits, extra: 1 },
      }).success,
    ).toBe(false);
  });
});

describe("registration", () => {
  it("registers show as a read tool and set as a human-only mutation with a receipt", () => {
    expect(LOCAL_NODE_METHOD_EXPOSURE["project.guard.set"]).toBe("human-only");
    expect(LOCAL_NODE_METHOD_EXPOSURE["project.guard.show"]).toBe(
      "unsupported",
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("project.guard.set");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("project.guard.show");
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("project.guard.show");
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain("project.guard.set");
  });

  it("gives Session roles only registered operations and never a human-only one", () => {
    const registered = new Set<string>(LOCAL_NODE_REQUEST_METHODS);
    Object.values(SESSION_ROLE_OPERATIONS).forEach((operations) => {
      expect(new Set(operations).size).toBe(operations.length);
      operations.forEach((operation) => {
        expect(registered.has(operation)).toBe(true);
        expect(LOCAL_NODE_METHOD_EXPOSURE[operation]).not.toBe("human-only");
      });
    });
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain("session.create");
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain("node.shutdown");
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toEqual(
      expect.arrayContaining([...SESSION_ROLE_OPERATIONS.worker]),
    );
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain("session.create");
  });

  it("lets session.create name a role and context.show report it only for a Session", () => {
    const create = {
      commandId: "command_01",
      expectedRevision: "0",
      role: "orchestrator",
      workspaceId: "workspace_01",
    } as const;
    expect(sessionCreateParametersSchema.parse(create)).toEqual(create);
    expect(
      sessionCreateParametersSchema.safeParse({ ...create, role: "operator" })
        .success,
    ).toBe(false);
    const session = {
      actorId: "actor_session_01",
      allowedActions: [...SESSION_ROLE_OPERATIONS.worker],
      attachmentUsed: false,
      contextRevision: "1",
      credential: "session",
      expiresAt: "2026-10-03T12:00:00.000Z",
      issuedAt: "2026-10-02T12:00:00.000Z",
      method: "context.show",
      principal: { id: "session_01", kind: "session" },
      related: { sessionId: "session_01", workspaceId: "workspace_01" },
      role: "worker",
      schemaVersion: "maia.invocation-context/v1",
    } as const;
    expect(invocationContextShowResultSchema.parse(session)).toEqual(session);
    [
      { ...session, actorId: "actor_local_user" },
      { ...session, attachmentUsed: true },
      { ...session, role: undefined },
    ].forEach((dishonest) => {
      expect(
        invocationContextShowResultSchema.safeParse(dishonest).success,
      ).toBe(false);
    });
    expect(
      invocationContextShowResultSchema.safeParse({
        actorId: "actor_local_user",
        allowedActions: ["context.show"],
        attachmentUsed: false,
        contextRevision: "1",
        method: "context.show",
        principal: { id: "client_local", kind: "client" },
        role: "worker",
        schemaVersion: "maia.invocation-context/v1",
      }).success,
    ).toBe(false);
  });
});
