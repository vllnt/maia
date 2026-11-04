import { describe, expect, it } from "vitest";

import { buildHookBody, matchesSpec } from "./body.js";
import { projectHookEvent, type SourceEvent } from "./project.js";

const SESSION = { id: "session_1", type: "session" };
// The journal stores a first activity as a JSON null.
const NONE: unknown = JSON.parse("null");
const CANARY = "CANARY first prompt line do not send";
const event = (
  kind: string,
  payload: Record<string, unknown>,
  subject?: SourceEvent["subject"],
): SourceEvent => ({
  id: "evt_1",
  kind,
  node: "node_1",
  payload,
  subject: subject ?? SESSION,
  ts: "2026-11-03T10:00:00.000Z",
});
const context = { labels: { owner: "team-a" }, projectId: "project_1" };

const bodyOf = (source: SourceEvent) => {
  const draft = projectHookEvent(source);
  if (draft === undefined) throw new Error("no hook event");
  return buildHookBody({ context, deliveryId: "delivery_1", draft });
};

describe("projectHookEvent", () => {
  it("never carries prompt text, titles or options from the source payload", () => {
    const sources = [
      event("session.activity.changed", {
        approvalId: "approval_1",
        from: "working",
        prompt: CANARY,
        promptOptions: [CANARY],
        title: CANARY,
        to: "waiting_approval",
      }),
      event("turn.failed", {
        failure: { message: CANARY },
        reason: "runtime_exit",
        turnId: "turn_1",
      }),
      event("session.runtime.failed", {
        failure: { message: CANARY },
        reason: "spawn_failed",
      }),
    ];
    sources.forEach((source) => {
      expect(JSON.stringify(bodyOf(source))).not.toContain("CANARY");
    });
  });

  it("maps activity changes to idle, working, blocked and ended", () => {
    const kindOf = (to: string, extra = {}) =>
      projectHookEvent(
        event("session.activity.changed", { from: "idle", to, ...extra }),
      )?.kind;
    expect(kindOf("idle")).toBe("session.idle");
    expect(kindOf("working")).toBe("session.working");
    expect(kindOf("waiting_approval", { approvalId: "approval_1" })).toBe(
      "session.blocked",
    );
    expect(kindOf("stopped")).toBeUndefined();
    expect(
      projectHookEvent(
        event("session.activity.changed", { from: NONE, to: "stopped" }),
      ),
    ).toBeUndefined();
  });

  it("ends a Session only on a real stop or archive, never on a restart", () => {
    const ended = (kind: string) => projectHookEvent(event(kind, {}));
    expect(ended("session.stopped")?.data).toEqual({ reason: "stopped" });
    expect(ended("session.archived")?.data).toEqual({ reason: "archived" });
    expect(
      projectHookEvent(
        event("session.activity.changed", { from: "idle", to: "stopped" }),
      ),
    ).toBeUndefined();
    expect(ended("session.runtime.started")?.kind).toBe("session.started");
  });

  it("keeps the journal ID for a blocked event", () => {
    const blocked = projectHookEvent(
      event("session.activity.changed", {
        approvalId: "approval_1",
        from: "working",
        to: "waiting_approval",
      }),
    );
    expect(blocked?.eventId).toBe("evt_1");
    expect(blocked?.data).toEqual({ approvalId: "approval_1" });
  });

  it("projects a requested approval as blocked under its journal ID", () => {
    const draft = projectHookEvent(
      event(
        "approval.requested",
        { approvalId: "approval_1", kind: "tool", sessionId: "session_1" },
        { id: "approval_1", type: "approval" },
      ),
    );
    expect(draft).toMatchObject({
      data: { approvalId: "approval_1" },
      eventId: "evt_1",
      kind: "session.blocked",
      sessionId: "session_1",
    });
  });

  it("ignores unrelated kinds", () => {
    expect(projectHookEvent(event("session.renamed", {}))).toBeUndefined();
  });

  it("projects node, admission and update events from class codes and IDs", () => {
    expect(
      bodyOf(
        event(
          "node.started",
          { previousShutdown: "unclean" },
          { id: "node_1", type: "node" },
        ),
      ).event.data,
    ).toEqual({ previousShutdown: "unclean" });
    expect(
      bodyOf(event("update.done", { to: "1.2.3", updateId: "update_1" })).event
        .data,
    ).toEqual({ to: "1.2.3", updateId: "update_1" });
    expect(
      bodyOf(
        event("admission.refused", {
          reasonClass: "saturated",
          scope: "session.create",
        }),
      ).event.data,
    ).toEqual({ reasonClass: "saturated", scope: "session.create" });
  });
});

describe("matchesSpec", () => {
  const body = bodyOf(
    event("session.activity.changed", { from: "working", to: "idle" }),
  );
  const spec = { events: ["session.idle"], filters: [] } as const;

  it("matches the subscribed kinds and the filters on context fields", () => {
    expect(matchesSpec(spec, body)).toBe(true);
    expect(matchesSpec({ ...spec, events: ["session.working"] }, body)).toBe(
      false,
    );
    expect(
      matchesSpec(
        { ...spec, filters: [{ key: "label.owner", value: "team-a" }] },
        body,
      ),
    ).toBe(true);
    expect(
      matchesSpec(
        { ...spec, filters: [{ key: "label.owner", value: "team-b" }] },
        body,
      ),
    ).toBe(false);
    expect(
      matchesSpec(
        { ...spec, filters: [{ key: "project", value: "project_1" }] },
        body,
      ),
    ).toBe(true);
  });

  it("never matches a filter on a field the event does not carry", () => {
    const node = bodyOf(
      event(
        "node.stopping",
        { reason: "stop" },
        { id: "node_1", type: "node" },
      ),
    );
    expect(
      matchesSpec(
        {
          events: ["node.stopping"],
          filters: [{ key: "label.owner", value: "x" }],
        },
        node,
      ),
    ).toBe(false);
  });
});
