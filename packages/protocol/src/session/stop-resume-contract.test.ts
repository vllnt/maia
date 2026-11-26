import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { sessionEventSchema } from "./contract.js";
import {
  sessionResumeParametersSchema,
  sessionResumeResultSchema,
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
});
