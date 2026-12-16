import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { sessionEventSchema, sessionShowResultSchema } from "./contract.js";
import { SESSION_CHILD_TARGET_TYPE } from "./policy.js";
import {
  sessionRemoteChildSchema,
  sessionResumeParametersSchema,
  sessionResumeResultSchema,
  sessionSpawnRecordParametersSchema,
  sessionSpawnRecordResultSchema,
  sessionStopParametersSchema,
  sessionStopResultSchema,
} from "./stop-resume-contract.js";

const session = {
  createdAt: "2026-09-30T08:00:00.000Z",
  id: "session_01",
  projectId: "project_01",
  revision: "9",
  schemaVersion: 4,
  state: "stopped",
  updatedAt: "2026-09-30T08:05:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "9",
  commandId: "command_stop_01",
  createdAt: "2026-09-30T08:05:00.000Z",
  eventCursor: "40",
  method,
  receiptId: "receipt_stop_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "session" },
  updatedAt: "2026-09-30T08:05:00.000Z",
});
const event = (eventType: string) => ({
  commandId: "command_stop_01",
  eventType,
  globalCursor: "40",
  payload: {},
  recordedAt: "2026-09-30T08:05:00.000Z",
  schemaVersion: 4,
  sessionCursor: "9",
  sessionId: "session_01",
});

describe("Session stop and resume protocol", () => {
  it("accepts compare-and-set stop and resume with receipts and events", () => {
    const parameters = {
      commandId: "command_stop_01",
      expectedRevision: "8",
      sessionId: "session_01",
    };
    expect(sessionStopParametersSchema.safeParse(parameters).success).toBe(
      true,
    );
    const stopped = {
      delivery: "new",
      method: "session.stop",
      receipt: receipt("session.stop"),
      session,
    };
    expect(sessionStopResultSchema.safeParse(stopped).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(stopped).success).toBe(true);
    expect(
      sessionResumeResultSchema.safeParse({
        delivery: "duplicate",
        method: "session.resume",
        receipt: receipt("session.resume"),
        session: { ...session, state: "recovering" },
      }).success,
    ).toBe(true);
    expect(
      [event("session.stopped"), event("session.resume.requested")].map(
        (value) => sessionEventSchema.safeParse(value).success,
      ),
    ).toEqual([true, true]);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.resume",
        parameters,
      }).success,
    ).toBe(true);
  });

  it("carries a child's parent claim on resume alone, within the spawn child counts (D-336)", () => {
    const lifecycle = {
      commandId: "command_1",
      expectedRevision: "1",
      sessionId: "session_01",
    };
    const parent = (children: unknown, extra: object = {}) => ({
      ...lifecycle,
      parent: { children, sessionId: "session_parent", ...extra },
    });
    const claimed = parent({ live: 2, total: 3 });
    expect(sessionResumeParametersSchema.parse(claimed)).toEqual(claimed);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.resume",
        parameters: claimed,
      }).success,
    ).toBe(true);
    expect(sessionStopParametersSchema.safeParse(claimed).success).toBe(false);
    expect(
      [
        parent({ live: 3, total: 2 }),
        parent({ live: -1, total: 0 }),
        parent({ live: 0 }),
        parent({ live: 0, total: 0 }, { depth: 1 }),
        { ...lifecycle, parent: { children: { live: 0, total: 0 } } },
      ].map((value) => sessionResumeParametersSchema.safeParse(value).success),
    ).toEqual([false, false, false, false, false]);
  });

  it("rejects missing revisions, excess fields and payloads on the new events", () => {
    const invalid = [
      { commandId: "command_1", sessionId: "session_01" },
      {
        commandId: "command_1",
        expectedRevision: "1",
        force: true,
        sessionId: "session_01",
      },
      {
        commandId: "command_1",
        expectedRevision: "1",
        permission: "bypassPermissions",
        sessionId: "session_01",
      },
    ];
    expect(
      invalid.map(
        (value) => sessionStopParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false]);
    expect(sessionResumeParametersSchema.safeParse(invalid[2]).success).toBe(
      false,
    );
    expect(
      sessionEventSchema.safeParse({
        ...event("session.stopped"),
        payload: { reason: "requested" },
      }).success,
    ).toBe(false);
    expect(
      [`hold_${"a".repeat(32)}`, "hold_01", "all"].map(
        (holdId) =>
          sessionEventSchema.safeParse({
            ...event("session.stopped"),
            payload: { holdId },
          }).success,
      ),
    ).toEqual([true, false, false]);
  });

  it("accepts the stop a snapshot restore records, and no other reason", () => {
    expect(
      [
        { reason: "restored" },
        { reason: "hold" },
        { holdId: `hold_${"a".repeat(32)}`, reason: "restored" },
        { reason: "restored", runtime: "codex" },
      ].map(
        (payload) =>
          sessionEventSchema.safeParse({
            ...event("session.stopped"),
            payload,
          }).success,
      ),
    ).toEqual([true, false, false, false]);
  });
});

const supervisedAt = "2026-11-26T10:00:00.000Z";

const remoteLinked = {
  linkedAt: supervisedAt,
  node: "worker",
  observedState: "idle",
  sessionId: "session_child",
  state: "linked",
} as const;

const remoteOrphaned = {
  linkedAt: supervisedAt,
  node: "worker",
  orphanedAt: "2026-11-26T10:05:12.000Z",
  sessionId: "session_child",
  state: "orphaned",
} as const;

const childRecord = {
  childSessionId: "session_child",
  commandId: "command_record",
  node: "worker",
  outcome: "orphaned",
  parentSessionId: "session_parent",
} as const;

const childRecorded = {
  child: remoteOrphaned,
  delivery: "new",
  method: "session.spawn.record",
  parentSessionId: "session_parent",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_record",
    createdAt: supervisedAt,
    eventCursor: "9",
    method: "session.spawn.record",
    receiptId: "receipt_record",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_child", type: SESSION_CHILD_TARGET_TYPE },
    updatedAt: supervisedAt,
  },
} as const;

describe("session.spawn.record contract (D-SPAWN)", () => {
  it("records a child linked, orphaned without a state, or reconciled with the state its Node reported", () => {
    expect(
      [
        { ...childRecord, outcome: "linked" },
        { ...childRecord, outcome: "linked", state: "idle" },
        childRecord,
        { ...childRecord, outcome: "reconciled", state: "stopped" },
      ].map(
        (value) => sessionSpawnRecordParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true, true, true]);
  });

  it("refuses an orphan that claims a state, a reconciliation without one, a child that is its parent and a Node name that is not one", () => {
    expect(
      [
        { ...childRecord, state: "stopped" },
        { ...childRecord, outcome: "reconciled" },
        { ...childRecord, childSessionId: "session_parent" },
        { ...childRecord, node: "Worker" },
        { ...childRecord, outcome: "cancelled" },
        { ...childRecord, extra: true },
      ].map(
        (value) => sessionSpawnRecordParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("keeps an orphan's instant with the orphan state alone", () => {
    expect(
      [
        remoteLinked,
        remoteOrphaned,
        { ...remoteLinked, orphanedAt: supervisedAt },
        { ...remoteOrphaned, orphanedAt: undefined },
      ].map((value) => sessionRemoteChildSchema.safeParse(value).success),
    ).toEqual([true, true, false, false]);
  });

  it("marks a child whose Node the parent's Node cannot read, and only with true", () => {
    expect(
      [
        { ...remoteLinked, unreachable: true },
        { ...remoteOrphaned, unreachable: true },
        { ...remoteLinked, unreachable: false },
      ].map((value) => sessionRemoteChildSchema.safeParse(value).success),
    ).toEqual([true, true, false]);
  });

  it("returns the record under its own receipt on the child, and no other", () => {
    expect(
      sessionSpawnRecordResultSchema.safeParse(childRecorded).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(childRecorded).success).toBe(
      true,
    );
    expect(
      [
        {
          ...childRecorded,
          receipt: {
            ...childRecorded.receipt,
            target: { id: "session_parent", type: "session" },
          },
        },
        {
          ...childRecorded,
          receipt: {
            ...childRecorded.receipt,
            target: { id: "session_other", type: SESSION_CHILD_TARGET_TYPE },
          },
        },
        {
          ...childRecorded,
          receipt: { ...childRecorded.receipt, method: "session.stop" },
        },
      ].map((value) => sessionSpawnRecordResultSchema.safeParse(value).success),
    ).toEqual([false, false, false]);
  });

  it("is a request the Node API accepts", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.spawn.record",
        parameters: childRecord,
      }).success,
    ).toBe(true);
  });

  it("is a reversible change with its own receipt that a person's or bot's client makes, never an agent", () => {
    const operation = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "session.spawn.record",
    );
    expect(operation?.policy).toMatchObject({
      confirmation: "none",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      risk: "reversible",
    });
    expect(operation?.projections).toMatchObject({
      agent: { access: "unsupported" },
      cli: true,
      coordinator: false,
      paired: true,
    });
  });
});

describe("session.show remote children (D-SPAWN)", () => {
  it("shows the parent's children on other Nodes, or none", () => {
    expect(
      [
        { method: "session.show", session },
        {
          method: "session.show",
          remoteChildren: [remoteLinked, remoteOrphaned],
          session,
        },
        { method: "session.show", remoteChildren: [], session },
      ].map((value) => sessionShowResultSchema.safeParse(value).success),
    ).toEqual([true, true, false]);
  });
});
