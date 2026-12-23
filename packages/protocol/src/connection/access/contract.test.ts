import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../../coordinator-tool/index.js";
import { agentExposureOf } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  receiptListParametersSchema,
} from "../../local-node/index.js";

import {
  connectionGrantListParametersSchema,
  connectionGrantListResultSchema,
  connectionGrantSchema,
  connectionGrantSetConfirmParametersSchema,
  connectionGrantSetConfirmResultSchema,
  connectionGrantSetPreviewParametersSchema,
  connectionGrantSetPreviewResultSchema,
  connectionPoolListParametersSchema,
  connectionPoolListResultSchema,
  connectionPoolSchema,
  connectionPoolSetConfirmParametersSchema,
  connectionPoolSetConfirmResultSchema,
  connectionPoolSetPreviewParametersSchema,
  connectionPoolSetPreviewResultSchema,
  connectionScopeSchema,
} from "./contract.js";
import { MAX_CONNECTION_POOL_MEMBERS } from "./effect-schema.js";

const at = "2026-10-01T00:00:00.000Z";
const later = "2026-10-01T00:05:00.000Z";
const scope = { id: "project_01", kind: "project" } as const;
const grantId = `grant_${"a".repeat(32)}`;
const poolId = `pool_${"b".repeat(32)}`;
const grant = {
  connectionId: "connection_01",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  state: "active",
  updatedAt: at,
} as const;
const revoked = {
  ...grant,
  revision: "2",
  state: "revoked",
  updatedAt: later,
} as const;
const pool = {
  createdAt: at,
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  poolId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  updatedAt: at,
} as const;
const grantInput = {
  commandId: "command_grant_01",
  connectionId: "connection_01",
  granted: true,
  scope,
} as const;
const poolInput = {
  commandId: "command_pool_01",
  members: pool.members,
  mode: "rotate",
  scope,
} as const;
const confirmation = {
  inputDigest: `sha256:${"c".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
const receipt = (
  method: string,
  target: { readonly id: string; readonly type: string },
) => ({
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const grantConfirmed = {
  actorId: issued.actorId,
  commandId: grantInput.commandId,
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest: confirmation.inputDigest,
  method: "connection.grant.set.confirm",
  receipt: {
    ...receipt("connection.grant.set.confirm", {
      id: grantId,
      type: "connection_grant",
    }),
    commandId: grantInput.commandId,
  },
} as const;
const poolConfirmed = {
  actorId: issued.actorId,
  commandId: poolInput.commandId,
  delivery: "new",
  expectedRevision: "0",
  inputDigest: confirmation.inputDigest,
  method: "connection.pool.set.confirm",
  pool,
  receipt: {
    ...receipt("connection.pool.set.confirm", {
      id: poolId,
      type: "connection_pool",
    }),
    commandId: poolInput.commandId,
  },
} as const;

const cases = [
  [
    "connection.grant.list",
    { limit: 100, state: "active" },
    { items: [grant], method: "connection.grant.list", nextCursor: "cursor_1" },
    connectionGrantListParametersSchema,
    connectionGrantListResultSchema,
  ],
  [
    "connection.grant.set.preview",
    grantInput,
    {
      ...grantInput,
      ...issued,
      method: "connection.grant.set.preview",
    },
    connectionGrantSetPreviewParametersSchema,
    connectionGrantSetPreviewResultSchema,
  ],
  [
    "connection.grant.set.confirm",
    { ...grantInput, ...confirmation, expectedRevision: "0" },
    grantConfirmed,
    connectionGrantSetConfirmParametersSchema,
    connectionGrantSetConfirmResultSchema,
  ],
  [
    "connection.pool.list",
    { limit: 100, scope },
    { items: [pool], method: "connection.pool.list" },
    connectionPoolListParametersSchema,
    connectionPoolListResultSchema,
  ],
  [
    "connection.pool.set.preview",
    poolInput,
    {
      ...poolInput,
      ...issued,
      current: pool,
      method: "connection.pool.set.preview",
    },
    connectionPoolSetPreviewParametersSchema,
    connectionPoolSetPreviewResultSchema,
  ],
  [
    "connection.pool.set.confirm",
    { ...poolInput, ...confirmation, expectedRevision: "0" },
    poolConfirmed,
    connectionPoolSetConfirmParametersSchema,
    connectionPoolSetConfirmResultSchema,
  ],
] as const;

describe("Connection grants and pools contract", () => {
  it("registers six strict operations, human-only mutations, confirm-only receipt filters", () => {
    cases.forEach(([method, parameters, result, inputSchema, outputSchema]) => {
      expect(inputSchema.parse(parameters)).toEqual(parameters);
      expect(outputSchema.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        inputSchema.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
      expect(
        outputSchema.safeParse({ ...result, authority: true }).success,
      ).toBe(false);
      expect(agentExposureOf(method).access).toBe(
        method.endsWith(".list") ? "unsupported" : "human-only",
      );
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(method);
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method.endsWith(".confirm"));
    });
  });

  it("names only an exact Project or Workspace scope, never all", () => {
    expect(connectionScopeSchema.parse(scope)).toEqual(scope);
    [
      { id: "all", kind: "all" },
      { id: "project_01", kind: "node" },
      { id: "", kind: "project" },
      { ...scope, extra: true },
      { kind: "project" },
    ].forEach((value) => {
      expect(connectionScopeSchema.safeParse(value).success).toBe(false);
    });
    expect(
      connectionGrantSetPreviewParametersSchema.safeParse({
        ...grantInput,
        scope: { id: "all", kind: "everything" },
      }).success,
    ).toBe(false);
  });

  it("alternates grant and revoke, so only an odd revision is active", () => {
    expect(connectionGrantSchema.parse(revoked)).toEqual(revoked);
    [
      { ...grant, revision: "2" },
      { ...revoked, revision: "3" },
      { ...grant, revision: "0" },
      { ...grant, grantId: "grant_short" },
      { ...grant, updatedAt: "2026-09-30T00:00:00.000Z" },
    ].forEach((value) => {
      expect(connectionGrantSchema.safeParse(value).success).toBe(false);
    });
  });

  it("fits pool members to the mode and bounds them", () => {
    const one = ["connection_01"];
    expect(
      connectionPoolSchema.safeParse({ ...pool, members: one }).success,
    ).toBe(true);
    expect(
      connectionPoolSchema.safeParse({ ...pool, members: one, mode: "single" })
        .success,
    ).toBe(true);
    expect(
      connectionPoolSchema.safeParse({ ...pool, members: [], mode: "off" })
        .success,
    ).toBe(true);
    [
      { members: [], mode: "rotate" },
      { members: pool.members, mode: "single" },
      { members: [], mode: "single" },
      { members: one, mode: "off" },
      { members: ["connection_01", "connection_01"], mode: "rotate" },
      {
        members: Array.from(
          { length: MAX_CONNECTION_POOL_MEMBERS + 1 },
          (_, index) => `connection_${String(index)}`,
        ),
        mode: "rotate",
      },
    ].forEach((patch) => {
      expect(
        connectionPoolSchema.safeParse({ ...pool, ...patch }).success,
      ).toBe(false);
      expect(
        connectionPoolSetPreviewParametersSchema.safeParse({
          ...poolInput,
          ...patch,
        }).success,
      ).toBe(false);
    });
  });

  it("requires exact proof, digest and a forward time-bound preview", () => {
    [
      { proof: "a".repeat(42) },
      { proof: "+".repeat(43) },
      { inputDigest: "c".repeat(64) },
      { inputDigest: `sha256:${"C".repeat(64)}` },
    ].forEach((patch) => {
      expect(
        connectionGrantSetConfirmParametersSchema.safeParse({
          ...grantInput,
          ...confirmation,
          expectedRevision: "0",
          ...patch,
        }).success,
      ).toBe(false);
      expect(
        connectionPoolSetConfirmParametersSchema.safeParse({
          ...poolInput,
          ...confirmation,
          expectedRevision: "0",
          ...patch,
        }).success,
      ).toBe(false);
    });
    [{ expiresAt: at }, { expiresAt: "2026-09-30T00:00:00.000Z" }].forEach(
      (patch) => {
        expect(
          connectionGrantSetPreviewResultSchema.safeParse({
            ...grantInput,
            ...issued,
            ...patch,
            method: "connection.grant.set.preview",
          }).success,
        ).toBe(false);
        expect(
          connectionPoolSetPreviewResultSchema.safeParse({
            ...poolInput,
            ...issued,
            ...patch,
            method: "connection.pool.set.preview",
          }).success,
        ).toBe(false);
      },
    );
    // A confirmation without the previewed revision cannot compare-and-set.
    expect(
      connectionGrantSetConfirmParametersSchema.safeParse({
        ...grantInput,
        ...confirmation,
      }).success,
    ).toBe(false);
  });

  it("binds each receipt to its record, advances one revision and never returns the proof", () => {
    [grantConfirmed, poolConfirmed].forEach((output) => {
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          delivery: "duplicate",
        }).success,
      ).toBe(true);
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          proof: confirmation.proof,
        }).success,
      ).toBe(false);
      [
        { actorId: "other" },
        { commandId: "other" },
        { method: "session.stop" },
        { aggregateRevision: "2" },
        { target: { id: `grant_${"d".repeat(32)}`, type: "connection_grant" } },
        { target: { id: "connection_01", type: "connection" } },
        { createdAt: "2026-10-02T00:00:00.000Z" },
      ].forEach((patch) => {
        expect(
          localNodeSuccessResultSchema.safeParse({
            ...output,
            receipt: { ...output.receipt, ...patch },
          }).success,
        ).toBe(false);
      });
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          expectedRevision: "1",
        }).success,
      ).toBe(false);
    });
  });

  it("bounds list pages and cursors", () => {
    expect(
      connectionGrantListParametersSchema.safeParse({ limit: 101 }).success,
    ).toBe(false);
    expect(
      connectionPoolListParametersSchema.safeParse({ limit: 0 }).success,
    ).toBe(false);
    expect(
      connectionGrantListResultSchema.safeParse({
        items: [],
        method: "connection.grant.list",
        nextCursor: "cursor_1",
      }).success,
    ).toBe(false);
    expect(
      connectionPoolListResultSchema.safeParse({
        items: [pool, pool],
        method: "connection.pool.list",
      }).success,
    ).toBe(false);
  });
});
