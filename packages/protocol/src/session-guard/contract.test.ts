import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  invocationContextShowResultSchema,
  MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
} from "../invocation-context/index.js";
import {
  LOCAL_NODE_REQUEST_METHODS,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";
import { sessionCreateParametersSchema } from "../session/index.js";

import {
  approvalGrantsSchema,
  DEFAULT_APPROVAL_GRANTS,
  DEFAULT_BROWSER_NETWORK,
  DEFAULT_SESSION_GUARD_LIMITS,
  projectGuardConfirmParametersSchema,
  projectGuardConfirmResultSchema,
  projectGuardPreviewParametersSchema,
  projectGuardPreviewResultSchema,
  projectGuardSchema,
  projectGuardShowResultSchema,
  SESSION_GUARD_BOUNDS,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  SESSION_ROLES,
  sessionGuardLimitsSchema,
  type SessionRole,
} from "./contract.js";

const limits = {
  maxDepth: 2,
  maxLeasesPerSession: 4,
  maxLiveChildren: 3,
  maxMessagesPerMinute: 30,
} as const;
const setGuard = {
  approvalGrants: { coordinator: "answer" },
  browserNetwork: "private",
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
  method: "project.guard.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "project_01", type: "project_guard" },
  updatedAt: "2026-10-02T12:00:00.000Z",
} as const;

describe("session guard limits", () => {
  it("defaults to depth 4, so the spawn depth cap bounds a person's tree (D-480)", () => {
    expect(DEFAULT_SESSION_GUARD_LIMITS).toEqual({
      maxDepth: 4,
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

describe("approval grants", () => {
  it("default to the behaviour before they existed and take only their own levels", () => {
    expect(DEFAULT_APPROVAL_GRANTS).toEqual({ coordinator: "none" });
    expect(approvalGrantsSchema.parse(DEFAULT_APPROVAL_GRANTS)).toEqual(
      DEFAULT_APPROVAL_GRANTS,
    );
    [
      { coordinator: "all" },
      { coordinator: "none", orchestrator: "answer" },
      {},
      { coordinator: "none", extra: "decide" },
    ].forEach((value) => {
      expect(approvalGrantsSchema.safeParse(value).success).toBe(false);
    });
  });

  it("lets a change name one grant or none, never an unknown level", () => {
    const parameters = {
      commandId: "command_01",
      expectedRevision: "0",
      limits,
      projectId: "project_01",
    } as const;
    [undefined, {}, { coordinator: "decide" }].forEach((approvalGrants) => {
      expect(
        projectGuardPreviewParametersSchema.safeParse({
          ...parameters,
          ...(approvalGrants === undefined ? {} : { approvalGrants }),
        }).success,
      ).toBe(true);
    });
    [{ coordinator: "orchestrate" }, { orchestrator: "decide" }].forEach(
      (approvalGrants) => {
        expect(
          projectGuardPreviewParametersSchema.safeParse({
            ...parameters,
            approvalGrants,
          }).success,
        ).toBe(false);
      },
    );
  });
});

describe("Project guard browser network", () => {
  it("lets a change name public or private, or keep the current one", () => {
    const parameters = {
      commandId: "command_01",
      expectedRevision: "0",
      limits,
      projectId: "project_01",
    } as const;
    [undefined, "public", "private"].forEach((browserNetwork) => {
      expect(
        projectGuardPreviewParametersSchema.safeParse({
          ...parameters,
          ...(browserNetwork === undefined ? {} : { browserNetwork }),
        }).success,
      ).toBe(true);
    });
    ["all", "loopback", ""].forEach((browserNetwork) => {
      expect(
        projectGuardPreviewParametersSchema.safeParse({
          ...parameters,
          browserNetwork,
        }).success,
      ).toBe(false);
    });
    expect(DEFAULT_BROWSER_NETWORK).toBe("public");
  });
});

describe("Project guard records", () => {
  it("separates defaults at revision 0 from guards a person set", () => {
    const defaults = {
      approvalGrants: DEFAULT_APPROVAL_GRANTS,
      browserNetwork: DEFAULT_BROWSER_NETWORK,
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

  it("binds a confirmed result to its receipt and the next revision", () => {
    const result = {
      commandId: "command_01",
      delivery: "new",
      expectedRevision: "0",
      guard: setGuard,
      inputDigest: `sha256:${"a".repeat(64)}`,
      method: "project.guard.confirm",
      receipt,
    } as const;
    expect(projectGuardConfirmResultSchema.parse(result)).toEqual(result);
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
      expect(projectGuardConfirmResultSchema.safeParse(invalid).success).toBe(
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

  it("previews exact, complete limits at an expected revision, then confirms that exact preview", () => {
    const parameters = {
      commandId: "command_01",
      expectedRevision: "0",
      limits,
      projectId: "project_01",
    } as const;
    expect(projectGuardPreviewParametersSchema.parse(parameters)).toEqual(
      parameters,
    );
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "project.guard.preview",
        parameters,
      }),
    ).toEqual({ method: "project.guard.preview", parameters });
    expect(
      projectGuardPreviewParametersSchema.safeParse({
        ...parameters,
        limits: { ...limits, extra: 1 },
      }).success,
    ).toBe(false);
    const confirmation = {
      inputDigest: `sha256:${"b".repeat(64)}`,
      proof: "p".repeat(43),
    };
    const preview = {
      ...parameters,
      ...confirmation,
      actorId: "actor_local_user",
      approvalGrants: DEFAULT_APPROVAL_GRANTS,
      browserNetwork: "public",
      current: {
        approvalGrants: DEFAULT_APPROVAL_GRANTS,
        browserNetwork: DEFAULT_BROWSER_NETWORK,
        limits: DEFAULT_SESSION_GUARD_LIMITS,
        projectId: "project_01",
        revision: "0",
        schemaVersion: "maia.session-guard/v1",
        source: "default",
      },
      expiresAt: "2026-10-02T12:00:30.000Z",
      issuedAt: "2026-10-02T12:00:00.000Z",
      method: "project.guard.preview",
    } as const;
    expect(projectGuardPreviewResultSchema.parse(preview)).toEqual(preview);
    expect(
      projectGuardPreviewResultSchema.safeParse({
        ...preview,
        expectedRevision: "1",
      }).success,
    ).toBe(false);
    expect(
      projectGuardConfirmParametersSchema.parse({
        ...parameters,
        ...confirmation,
      }),
    ).toEqual({ ...parameters, ...confirmation });
    expect(
      projectGuardConfirmParametersSchema.safeParse(parameters).success,
    ).toBe(false);
  });
});

describe("registration", () => {
  it("registers show as a read tool and preview and confirm as human-only, confirm with a receipt", () => {
    expect(agentExposureOf("project.guard.preview").access).toBe("human-only");
    expect(agentExposureOf("project.guard.confirm").access).toBe("human-only");
    expect(agentExposureOf("project.guard.show").access).toBe("unsupported");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("project.guard.confirm");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("project.guard.preview");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("project.guard.show");
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("project.guard.show");
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain("project.guard.preview");
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain("project.guard.confirm");
  });

  it("gives Session roles only registered operations, and only fork, switch, ship and merge proposals, an orchestrator's approval.respond, child goals, a child's background stop, turn.send and turn.queue.edit are human-only", () => {
    const registered = new Set<string>(LOCAL_NODE_REQUEST_METHODS);
    Object.values(SESSION_ROLE_OPERATIONS).forEach((operations) => {
      expect(new Set(operations).size).toBe(operations.length);
      operations.forEach((operation) => {
        expect(registered.has(operation)).toBe(true);
      });
    });
    const humanOnly = (role: keyof typeof SESSION_ROLE_OPERATIONS) =>
      SESSION_ROLE_OPERATIONS[role].filter(
        (operation) => agentExposureOf(operation).access === "human-only",
      );
    // A Session proposes a fork, switch, ship or merge; a person confirms it from the inbox.
    const proposals = [
      "pr.merge.preview",
      "session.fork.preview",
      "session.git.ship.preview",
      "session.switch.preview",
    ];
    expect(humanOnly("worker")).toEqual(proposals);
    expect(humanOnly("orchestrator")).toEqual([
      ...proposals,
      "approval.respond",
      "goal.clear",
      "goal.mark",
      "goal.set",
      "goal.show",
      "goal.transition",
      "goal.update",
      "session.background.cancel.confirm",
      "session.background.cancel.preview",
      "turn.queue.edit",
      "turn.send",
    ]);
    ["approval.list", "approval.respond", "approval.show"].forEach(
      (operation) => {
        expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(operation);
        expect(SESSION_ROLE_OPERATIONS.worker).not.toContain(operation);
      },
    );
    expect(SESSION_ROLE_OPERATIONS.worker).toContain("session.list");
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain("session.list");
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain("session.show");
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain("session.create");
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain("node.shutdown");
    [
      "board.task.assign",
      "board.task.needs.replace",
      "board.task.promote",
    ].forEach((operation) => {
      expect(SESSION_ROLE_OPERATIONS.orchestrator).not.toContain(operation);
    });
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toEqual(
      expect.arrayContaining([...SESSION_ROLE_OPERATIONS.worker]),
    );
  });

  it("lets an orchestrator, and no worker, create, start, steer, show and stop children; both read their own children's turns", () => {
    const children = [
      "session.create",
      "session.show",
      "session.start",
      "session.stop",
      "turn.send",
    ] as const;
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toEqual(
      expect.arrayContaining([...children, "turn.show"]),
    );
    children.forEach((operation) => {
      expect(SESSION_ROLE_OPERATIONS.worker).not.toContain(operation);
    });
    // Children a person spawned under a worker wake it, and it reads their results.
    expect(SESSION_ROLE_OPERATIONS.worker).toContain("turn.show");
    // Unbounded or person-bound Session operations stay out of reach.
    ["session.archive", "session.resume", "turn.interrupt"].forEach(
      (operation) => {
        expect(SESSION_ROLE_OPERATIONS.orchestrator).not.toContain(operation);
      },
    );
  });

  it("keeps a delegated spawn, which may carry host authority, from every Session role", () => {
    ["session.spawn.confirm", "session.spawn.preview"].forEach((operation) => {
      Object.values(SESSION_ROLE_OPERATIONS).forEach((operations) => {
        expect(operations).not.toContain(operation);
      });
    });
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

/** A Session's own context, with the longest IDs and revision it can carry. */
const ownContext = (role: SessionRole, allowedActions: readonly string[]) => {
  const id = `session_${"a".repeat(114)}`;
  return {
    actorId: `actor_${id}`,
    allowedActions: [...allowedActions],
    attachmentUsed: false,
    contextRevision: "9223372036854775807",
    credential: "session",
    expiresAt: "2026-10-03T12:00:00.000Z",
    issuedAt: "2026-10-02T12:00:00.000Z",
    method: "context.show",
    principal: { id, kind: "session" },
    related: { sessionId: id, workspaceId: `workspace_${"b".repeat(118)}` },
    role,
    schemaVersion: "maia.invocation-context/v1",
  } as const;
};

describe("a Session role's own context", () => {
  it("carries every role's whole operation set within the projection bytes", () => {
    SESSION_ROLES.forEach((role) => {
      const context = ownContext(role, SESSION_ROLE_OPERATIONS[role]);
      expect(
        invocationContextShowResultSchema.parse(context).allowedActions,
      ).toEqual([...SESSION_ROLE_OPERATIONS[role]]);
      expect(
        new TextEncoder().encode(JSON.stringify(context)).byteLength,
      ).toBeLessThan(MAX_INVOCATION_CONTEXT_PROJECTION_BYTES);
    });
  });

  it("bounds allowed actions at the largest role's set and names the field one past it", () => {
    const sizes = SESSION_ROLES.map(
      (role) => SESSION_ROLE_OPERATIONS[role].length,
    );
    sizes.forEach((size) => {
      expect(size).toBeLessThanOrEqual(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS);
    });
    expect(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS).toBe(Math.max(...sizes));
    const largest = SESSION_ROLES.find(
      (role) =>
        SESSION_ROLE_OPERATIONS[role].length ===
        MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
    );
    expect(largest).toBeDefined();
    const over = invocationContextShowResultSchema.safeParse(
      ownContext(largest ?? "worker", [
        ...SESSION_ROLE_OPERATIONS[largest ?? "worker"],
        "synthetic.operation",
      ]),
    );
    expect(over.success).toBe(false);
    expect(over.success ? "" : String(over.error)).toMatch(/allowedActions/u);
  });
});
