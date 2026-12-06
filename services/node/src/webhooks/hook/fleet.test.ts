import { describe, expect, it } from "vitest";

import { buildHookBody } from "./body.js";
import { projectFleetHookEvent } from "./fleet.js";
import { projectHookEvent, type SourceEvent } from "./project.js";

const CANARY = "CANARY approval summary do not send";
const APPROVAL = { id: "approval_1", type: "approval" };
const event = (
  kind: string,
  payload: Record<string, unknown>,
  subject: SourceEvent["subject"] = APPROVAL,
): SourceEvent => ({
  id: "evt_1",
  kind,
  node: "node_1",
  payload,
  subject,
  ts: "2026-11-22T10:00:00.000Z",
});

const requested = event("approval.requested", {
  approvalId: "approval_1",
  kind: "command",
  sessionId: "session_1",
  status: "pending",
  summary: CANARY,
  turnId: "turn_1",
});
const resolved = event("approval.resolved", {
  actorId: "person_1",
  approvalId: "approval_1",
  kind: "question",
  reason: CANARY,
  sessionId: "session_1",
  status: "answered",
  turnId: "turn_1",
});
const created = event(
  "interaction.created",
  {
    body: CANARY,
    interactionId: "interaction_1",
    lifecycleStatus: "pending",
    projectId: "project_1",
    sessionId: "session_1",
  },
  { id: "interaction_1", type: "interaction" },
);
const memory = event(
  "node.memory.changed",
  {
    availablePercent: 9,
    level: "refuse",
    previousLevel: "warn",
    thresholdPercent: 10,
  },
  { id: "memory", type: "node" },
);

const drift = (kind: string, payload: Record<string, unknown>) =>
  event(kind, payload, { id: "session_1", type: "session-drift" });

const bodyOf = (source: SourceEvent) => {
  const draft = projectFleetHookEvent(source);
  if (draft === undefined) throw new Error("no hook event");
  return buildHookBody({ context: {}, deliveryId: "delivery_1", draft });
};

describe("projectFleetHookEvent", () => {
  it("sends an approval as its ID and kind, never its text", () => {
    expect(projectFleetHookEvent(requested)).toMatchObject({
      data: { approvalId: "approval_1", approvalKind: "command" },
      kind: "approval.requested",
      sessionId: "session_1",
    });
    expect(projectFleetHookEvent(resolved)).toMatchObject({
      data: {
        approvalId: "approval_1",
        approvalKind: "question",
        to: "answered",
      },
      kind: "approval.resolved",
    });
    [requested, resolved].forEach((source) => {
      expect(JSON.stringify(bodyOf(source))).not.toContain("CANARY");
    });
  });

  it("sends a question that waits for a person as an inbox item and its settling", () => {
    expect(projectFleetHookEvent(created)).toMatchObject({
      data: { itemId: "interaction_1", itemKind: "question" },
      kind: "inbox.item.created",
      sessionId: "session_1",
    });
    ["interaction.answered", "interaction.cancelled"].forEach((kind) => {
      const settled = event(kind, {
        interactionId: "interaction_1",
        lifecycleStatus:
          kind === "interaction.answered" ? "answered" : "cancelled",
        projectId: "project_1",
        sessionId: "session_1",
      });
      expect(projectFleetHookEvent(settled)).toMatchObject({
        data: { itemId: "interaction_1", itemKind: "question" },
        kind: "inbox.item.settled",
      });
    });
    expect(JSON.stringify(bodyOf(created))).not.toContain("CANARY");
  });

  it("sends a secret request as an inbox item, without its name or any value", () => {
    const secretRequested = event(
      "secret.requested",
      {
        itemId: `inbox_${"a".repeat(32)}`,
        name: "deploy_key",
        sessionId: "session_1",
      },
      { id: `inbox_${"a".repeat(32)}`, type: "inbox_item" },
    );
    expect(projectFleetHookEvent(secretRequested)).toMatchObject({
      data: { itemId: `inbox_${"a".repeat(32)}`, itemKind: "secret_request" },
      kind: "inbox.item.created",
      sessionId: "session_1",
    });
    const body = JSON.stringify(bodyOf(secretRequested));
    expect(body).not.toContain("deploy_key");
    expect(
      projectFleetHookEvent(event("secret.requested", { name: "deploy_key" })),
    ).toBeUndefined();
  });

  it("sends a must-read post as an inbox item, without its title or text (MUSTREAD-1)", () => {
    const posted = event(
      "inbox.must-read.posted",
      { itemId: `inbox_${"b".repeat(32)}`, sessionId: "session_1" },
      { id: `inbox_${"b".repeat(32)}`, type: "inbox_item" },
    );
    expect(projectFleetHookEvent(posted)).toMatchObject({
      data: { itemId: `inbox_${"b".repeat(32)}`, itemKind: "must_read" },
      kind: "inbox.item.created",
      sessionId: "session_1",
    });
    expect(
      projectFleetHookEvent(
        event("inbox.must-read.posted", { sessionId: "session_1" }),
      ),
    ).toBeUndefined();
  });

  it("sends a raised or settled goal drift as its Session, state and rule alone", () => {
    ["drift.raised", "drift.settled"].forEach((kind) => {
      const source = drift(kind, {
        kind: "stall",
        note: CANARY,
        rule: "S1",
        sessionId: "session_1",
      });
      const body = bodyOf(source);
      expect(body.event).toMatchObject({
        data: { driftKind: "stall", driftRule: "S1" },
        kind,
      });
      expect(Object.keys(body.event.data).sort()).toEqual([
        "driftKind",
        "driftRule",
      ]);
      expect(body.context.sessionId).toBe("session_1");
      expect(JSON.stringify(body)).not.toContain("CANARY");
    });
    [
      { kind: CANARY, rule: "S1", sessionId: "session_1" },
      { kind: "stall", rule: CANARY, sessionId: "session_1" },
      { kind: "stall", rule: "S1" },
    ].forEach((payload) => {
      expect(
        projectFleetHookEvent(drift("drift.raised", payload)),
      ).toBeUndefined();
    });
  });

  it("sends a memory level change as Node health, with the level and no measurement", () => {
    expect(projectFleetHookEvent(memory)).toMatchObject({
      data: { scope: "memory", to: "refuse" },
      kind: "node.health.changed",
    });
    expect(JSON.stringify(bodyOf(memory))).not.toContain("availablePercent");
  });

  it("skips an event without its ID, kind or state, and every other kind", () => {
    expect(
      projectFleetHookEvent(
        event("approval.requested", { approvalId: "approval_1", kind: CANARY }),
      ),
    ).toBeUndefined();
    expect(
      projectFleetHookEvent(event("approval.requested", { kind: "tool" })),
    ).toBeUndefined();
    expect(
      projectFleetHookEvent(
        event("approval.resolved", { approvalId: "approval_1", kind: "tool" }),
      ),
    ).toBeUndefined();
    expect(projectFleetHookEvent(event("session.stopped", {}))).toBeUndefined();
  });

  it("leaves the blocked Session hook to the earlier projection", () => {
    expect(projectHookEvent(requested)?.kind).toBe("session.blocked");
  });
});
