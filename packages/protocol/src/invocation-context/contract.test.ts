import { describe, expect, it } from "vitest";

import {
  MAX_MACHINE_CAPABILITY_CODE_LENGTH,
  MAX_MACHINE_GRANT_CAPABILITIES,
  MAX_MACHINE_GRANTS,
  MAX_MACHINE_IDENTIFIER_LENGTH,
} from "../machine-principal/index.js";

import {
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  invocationContextShowParametersSchema,
  invocationContextShowResultSchema,
  MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
} from "./contract.js";

const clientProjection = {
  actorId: "actor_local_user",
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: {
    id: INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
    kind: "client",
  },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
} as const;

describe("invocation-context Client projection", () => {
  it("accepts the Client-only fixture and rejects excess parameters", () => {
    expect(invocationContextShowParametersSchema.parse({})).toEqual({});
    expect(invocationContextShowResultSchema.parse(clientProjection)).toEqual(
      clientProjection,
    );
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        nodeId: "node_01",
      }).success,
    ).toBe(false);
    expect(() =>
      invocationContextShowParametersSchema.parse({ sessionId: "session_01" }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({ runId: "run_01" }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({
        dispatchId: "dispatch_01",
      }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({ unexpected: true }),
    ).toThrow();
    expect(() => invocationContextShowParametersSchema.parse([])).toThrow();
    expect(() =>
      invocationContextShowResultSchema.parse({
        ...clientProjection,
        secret: "must-not-pass",
      }),
    ).toThrow();
  });

  it("keeps related IDs absent on the Client fixture", () => {
    const parsed = invocationContextShowResultSchema.parse(clientProjection);
    expect("related" in parsed).toBe(false);
    expect("deviceId" in parsed).toBe(false);
    expect("issuedAt" in parsed).toBe(false);
    expect("expiresAt" in parsed).toBe(false);
    expect("nodeId" in parsed).toBe(false);
    expect(parsed.attachmentUsed).toBe(false);
    expect(parsed.principal.kind).toBe("client");
  });

  it("rejects more allowed actions than the bound and oversized projections", () => {
    const tooManyActions = {
      ...clientProjection,
      allowedActions: Array.from(
        { length: MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS + 1 },
        (_, index) => `action.${String(index)}`,
      ),
    };
    expect(() =>
      invocationContextShowResultSchema.parse(tooManyActions),
    ).toThrow();
    expect(() =>
      invocationContextShowResultSchema.parse({
        ...clientProjection,
        allowedActions: ["context.show", "context.show"],
      }),
    ).toThrow();
    const oversized = {
      ...clientProjection,
      nodeId: `node_${"a".repeat(MAX_INVOCATION_CONTEXT_PROJECTION_BYTES)}`,
    };
    expect(() => invocationContextShowResultSchema.parse(oversized)).toThrow();
  });

  it("rejects inferred Session principals and Run/Dispatch kinds", () => {
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        principal: { id: "session_01", kind: "session" },
      }).success,
    ).toBe(false);
    expect(
      (["run", "dispatch"] as const).every(
        (kind) =>
          !invocationContextShowResultSchema.safeParse({
            ...clientProjection,
            principal: { id: `${kind}_01`, kind },
          }).success,
      ),
    ).toBe(true);
  });
});

// WEB-R1b (#539): a paired client or a panel session names the person who paired it.
const personProjection = {
  ...clientProjection,
  principal: {
    displayName: "Ada",
    id: "actor_local_user",
    kind: "person",
  },
} as const;

describe("invocation-context person projection", () => {
  it("names the paired person by actor ID and display name", () => {
    expect(invocationContextShowResultSchema.parse(personProjection)).toEqual(
      personProjection,
    );
  });

  it("refuses a person without a name, under another ID, attached or with Session fields, and a name on any other principal", () => {
    const { displayName: _, ...nameless } = personProjection.principal;
    [
      { ...personProjection, principal: nameless },
      {
        ...personProjection,
        principal: { ...personProjection.principal, id: "actor_other" },
      },
      { ...personProjection, actorId: "actor_other" },
      { ...personProjection, attachmentUsed: true },
      { ...personProjection, expiresAt: "2026-08-20T00:15:00.000Z" },
      { ...personProjection, role: "worker" },
      {
        ...personProjection,
        principal: { ...personProjection.principal, displayName: "a\nb" },
      },
      {
        ...clientProjection,
        principal: { ...clientProjection.principal, displayName: "Ada" },
      },
    ].forEach((value) => {
      expect(invocationContextShowResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });
});

const sessionProjection = {
  actorId: "actor_local_user",
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: true,
  contextRevision: "1",
  expiresAt: "2026-08-20T00:15:00.000Z",
  issuedAt: "2026-08-20T00:00:00.000Z",
  method: "context.show",
  principal: { id: "session_01", kind: "session" },
  related: { sessionId: "session_01", workspaceId: "workspace_01" },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
} as const;

describe("invocation-context Session projection", () => {
  it("accepts an attached Session principal without credential material", () => {
    expect(invocationContextShowResultSchema.parse(sessionProjection)).toEqual(
      sessionProjection,
    );
    expect(JSON.stringify(sessionProjection)).not.toMatch(
      /sha256:|credential|attachment-handle|\/Users\/|\.sock/u,
    );
  });

  it("rejects mixed Client/Session authority and Run/Dispatch related IDs", () => {
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        attachmentUsed: false,
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        attachmentUsed: true,
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        related: {
          ...sessionProjection.related,
          runId: "run_01",
        },
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        credential: "secret",
      }).success,
    ).toBe(false);
  });
});

const machineBlock = {
  audience: "node_control",
  certificateFingerprint: `sha256:${"b".repeat(64)}`,
  grants: [{ capabilities: ["assignment.read"], projectId: "project_01" }],
  registrationIncarnation: "registration_01",
  revocationRevision: "3",
};

const machineProjection = {
  actorId: "actor_node_remote",
  allowedActions: [],
  attachmentUsed: false,
  contextRevision: "1",
  machine: machineBlock,
  method: "context.show",
  principal: { id: "node_remote", kind: "machine" },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
} as const;

const parses = (value: unknown): boolean =>
  invocationContextShowResultSchema.safeParse(value).success;

const fill = (length: number, prefix: string): string =>
  `${prefix}${"a".repeat(length - prefix.length)}`;

describe("DF-08 L0 invocation-context machine projection", () => {
  it("accepts a machine projection and keeps its fixture exact", () => {
    expect(invocationContextShowResultSchema.parse(machineProjection)).toEqual(
      machineProjection,
    );
  });

  it("fits the 16 KiB cap at the largest grants, capabilities and identifiers", () => {
    const id = fill(MAX_MACHINE_IDENTIFIER_LENGTH, "node_");
    const grants = Array.from({ length: MAX_MACHINE_GRANTS }, (_, index) => ({
      capabilities: Array.from(
        { length: MAX_MACHINE_GRANT_CAPABILITIES },
        (_capability, position) =>
          fill(MAX_MACHINE_CAPABILITY_CODE_LENGTH - 2, "c") +
          String(position).padStart(2, "0"),
      ),
      projectId: fill(
        MAX_MACHINE_IDENTIFIER_LENGTH,
        `project_${String(index)}_`,
      ),
    }));
    const largest = {
      ...machineProjection,
      actorId: `actor_${id}`,
      contextRevision: "9223372036854775807",
      machine: {
        ...machineBlock,
        audience: fill(MAX_MACHINE_IDENTIFIER_LENGTH, "control_"),
        grants,
        registrationIncarnation: fill(128, "registration_"),
        revocationRevision: "9223372036854775807",
      },
      principal: { id, kind: "machine" },
    };
    expect(`actor_${id}`.length).toBeLessThanOrEqual(128);
    expect(largest.contextRevision).toHaveLength(19);
    expect(parses(largest)).toBe(true);
    expect(JSON.stringify(largest).length).toBeLessThan(
      MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
    );
  });

  it("derives an actor ID that fits, and rejects an identity one character too long", () => {
    const tooLong = fill(MAX_MACHINE_IDENTIFIER_LENGTH + 1, "node_");
    expect(
      parses({
        ...machineProjection,
        actorId: `actor_${tooLong}`,
        principal: { id: tooLong, kind: "machine" },
      }),
    ).toBe(false);
    expect(parses({ ...machineProjection, actorId: "actor_local_user" })).toBe(
      false,
    );
    expect(parses({ ...machineProjection, actorId: "actor_node_other" })).toBe(
      false,
    );
  });

  it("requires the machine block exactly for the machine kind", () => {
    const { machine: _machine, ...without } = machineProjection;
    expect(parses(without)).toBe(false);
    expect(parses({ ...clientProjection, machine: machineBlock })).toBe(false);
    expect(parses({ ...sessionProjection, machine: machineBlock })).toBe(false);
  });

  it("forbids user, Session and attachment fields on a machine", () => {
    const forbidden: Record<string, unknown> = {
      allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
      attachmentUsed: true,
      credential: "session",
      deviceId: "device_01",
      expiresAt: "2026-08-20T00:15:00.000Z",
      issuedAt: "2026-08-20T00:00:00.000Z",
      nodeId: "node_01",
      related: { sessionId: "session_01", workspaceId: "workspace_01" },
      role: "worker",
    };
    Object.entries(forbidden).forEach(([field, value]) => {
      expect(parses({ ...machineProjection, [field]: value })).toBe(false);
    });
  });

  it("never lets a machine claim the client or session principal", () => {
    expect(
      parses({
        ...machineProjection,
        actorId: "actor_local_user",
        principal: {
          id: INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
          kind: "machine",
        },
      }),
    ).toBe(false);
    expect(
      parses({
        ...clientProjection,
        principal: { id: "node_remote", kind: "machine" },
      }),
    ).toBe(false);
    expect(
      parses({
        ...sessionProjection,
        principal: { id: "session_01", kind: "machine" },
      }),
    ).toBe(false);
  });
});
