import { describe, expect, it } from "vitest";

import { findEventKind } from "../event/index.js";
import { localNodeRequestPayloadSchema } from "../local-node/index.js";

import { triggerChangedSchema as changed } from "./contract.js";
import { TRIGGER_FEATURE_OPERATIONS } from "./feature.js";
import { TRIGGER_SOURCE_REGISTRY } from "./sources.js";
import { TRIGGER_ID } from "./testing/trigger-fixture.js";

describe("trigger registry", () => {
  it("routes every operation through the local-node request union", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "trigger.show",
        parameters: { triggerId: TRIGGER_ID },
      }).success,
    ).toBe(true);
    expect(TRIGGER_FEATURE_OPERATIONS.map(({ method }) => method)).toEqual([
      "trigger.create",
      "trigger.list",
      "trigger.show",
      "trigger.cancel",
    ]);
  });

  it("keeps reads read-only and changes reversible with a command ID and a receipt", () => {
    TRIGGER_FEATURE_OPERATIONS.forEach(({ method, policy }) => {
      const change = method === "trigger.create" || method === "trigger.cancel";
      expect(policy.risk).toBe(change ? "reversible" : "read");
      expect(policy.idempotency).toBe(change ? "command-id" : "none");
      expect(policy.receipt).toBe(change ? "required" : "none");
      expect(policy.confirmation).toBe("none");
    });
  });

  it("names the session, time and pull request sources and their topics alone", () => {
    expect(TRIGGER_SOURCE_REGISTRY).toEqual({
      ["pull_request"]: {
        target: "pull_request_link",
        topics: [
          "checks.passed",
          "checks.failed",
          "checks.awaiting_approval",
          "checks.all_done",
          "checks.none_reported",
          "review.approved",
          "review.changes_requested",
          "comment",
          "conflict",
          "rebase_required",
          "merge_queue.removed",
          "merged",
          "closed",
        ],
      },
      session: { target: "session", topics: ["turn.settled", "question"] },
      time: { target: "none", topics: ["due"] },
    });
  });

  it("registers the trigger events with an identifiers-only payload", () => {
    ["created", "fired", "cancelled", "expired", "failed"].forEach((name) => {
      const kind = findEventKind(`trigger.${name}`);
      expect(kind?.exposure).toBe("public");
      expect(kind?.payloadSchema).toBe(changed);
    });
    expect(
      changed.safeParse({
        sessionId: "s1",
        state: "fired",
        topic: "due",
        triggerIds: [TRIGGER_ID],
      }).success,
    ).toBe(true);
    expect(
      changed.safeParse({
        note: "x",
        sessionId: "s1",
        state: "fired",
        triggerIds: [TRIGGER_ID],
      }).success,
    ).toBe(false);
  });
});
