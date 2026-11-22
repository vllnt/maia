import { describe, expect, it } from "vitest";

import { findEventKind } from "../index.js";

const payloadOf = (kind: string, payload: unknown): boolean =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success ?? false;

describe("approval and interaction event kinds", () => {
  it("types the approval and interaction events with ids and class codes alone", () => {
    const requested = {
      approvalId: "approval_1",
      kind: "command",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    };
    const resolved = {
      actorId: "actor_1",
      approvalId: "approval_1",
      kind: "question",
      sessionId: "session_1",
      status: "answered",
      turnId: "turn_1",
    };
    const interaction = {
      interactionId: "interaction_1",
      lifecycleStatus: "pending",
      projectId: "project_1",
      sessionId: "session_1",
    };
    expect(payloadOf("approval.requested", requested)).toBe(true);
    expect(payloadOf("approval.resolved", resolved)).toBe(true);
    expect(
      payloadOf("approval.resolved", { ...resolved, guardRevision: "3" }),
    ).toBe(true);
    [
      "interaction.created",
      "interaction.answered",
      "interaction.cancelled",
    ].forEach((kind) => {
      expect(payloadOf(kind, interaction)).toBe(true);
    });
  });
  it("rejects an approval or interaction payload that carries text or a wrong state", () => {
    const requested = {
      approvalId: "approval_1",
      kind: "command",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    };
    expect(
      payloadOf("approval.requested", {
        ...requested,
        summary: "Delete the build directory",
      }),
    ).toBe(false);
    expect(
      payloadOf("approval.requested", { ...requested, status: "approved" }),
    ).toBe(false);
    expect(
      payloadOf("approval.requested", { ...requested, kind: "free text" }),
    ).toBe(false);
    expect(
      payloadOf("approval.resolved", { ...requested, status: "pending" }),
    ).toBe(false);
    const interaction = {
      interactionId: "interaction_1",
      lifecycleStatus: "answered",
      projectId: "project_1",
      sessionId: "session_1",
    };
    expect(
      payloadOf("interaction.answered", { ...interaction, answer: "yes" }),
    ).toBe(false);
    expect(
      payloadOf("interaction.created", { ...interaction, body: "Deploy?" }),
    ).toBe(false);
  });
});
