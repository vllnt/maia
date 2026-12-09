import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { findEventKind } from "../event/index.js";
import { localNodeRequestPayloadSchema } from "../local-node/index.js";

import {
  triggerCancelParametersSchema as cancel,
  triggerCancelResultSchema as cancelResult,
  triggerChangedSchema as changed,
  triggerCreateParametersSchema as create,
  triggerCreateResultSchema as createResult,
  triggerListParametersSchema as list,
  triggerShowResultSchema as showResult,
} from "./contract.js";
import { triggerCreateToolInputEffectSchema as toolInput } from "./effect-schema.js";
import { TRIGGER_FEATURE_OPERATIONS } from "./feature.js";
import { MAX_TRIGGER_CANCEL, TRIGGER_AGGREGATE_TYPE } from "./policy.js";
import { TRIGGER_SOURCE_REGISTRY } from "./sources.js";

const TRIGGER_ID = `trg_${"a".repeat(32)}`;
const OTHER_ID = `trg_${"b".repeat(32)}`;
const AT = "2026-12-07T12:00:00.000Z";

const trigger = (sessionId = "session_01", triggerId = TRIGGER_ID) => ({
  createdAt: AT,
  createdBy: "actor_operator_01",
  delivery: "queue",
  expiresAt: "2026-12-08T12:00:00.000Z",
  firesUsed: 0,
  maxFires: 1,
  origin: "person",
  sessionId,
  source: "session",
  state: "armed",
  target: { sessionId: "session_02" },
  topics: ["turn.settled"],
  triggerId,
  updatedAt: AT,
});

const receipt = (method: string, target = "session_01") => ({
  actorId: "actor_operator_01",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: AT,
  eventCursor: "9",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: TRIGGER_AGGREGATE_TYPE },
  updatedAt: AT,
});

describe("trigger.create parameters", () => {
  it("takes a session trigger on named topics and a time trigger at an instant or an interval", () => {
    [
      {
        commandId: "c1",
        sessionId: "s1",
        source: "session",
        target: { sessionId: "s2" },
        topics: ["turn.settled", "question"],
      },
      {
        commandId: "c1",
        delivery: "steer",
        maxFires: 5,
        note: "merge, then start the next slice",
        repeat: true,
        sessionId: "s1",
        source: "session",
        target: { sessionId: "s2" },
        topics: ["question"],
      },
      { at: AT, commandId: "c1", sessionId: "s1", source: "time" },
      {
        commandId: "c1",
        everyMinutes: 30,
        expiresInMinutes: 600,
        maxFires: 4,
        sessionId: "s1",
        source: "time",
      },
    ].forEach((value) => {
      expect(create.safeParse(value).success).toBe(true);
    });
  });

  it("offers a Session tool one flat input that the parameters still check", () => {
    const decode = Schema.decodeUnknownExit(toolInput);
    const timed = { at: AT, commandId: "c1", sessionId: "s1", source: "time" };
    const mixed = { ...timed, target: { sessionId: "s2" } };
    expect(decode(timed)._tag).toBe("Success");
    expect(decode(mixed)._tag).toBe("Success");
    expect(create.safeParse(timed).success).toBe(true);
    expect(create.safeParse(mixed).success).toBe(false);
  });

  it("refuses an unknown source or topic, extra keys and out-of-range limits", () => {
    const session = {
      commandId: "c1",
      sessionId: "s1",
      source: "session",
      target: { sessionId: "s2" },
      topics: ["turn.settled"],
    };
    [
      { ...session, source: "pull_request" },
      { ...session, topics: [] },
      { ...session, topics: ["approval"] },
      { ...session, topics: ["question", "question"] },
      { ...session, maxFires: 3 },
      { ...session, maxFires: 101, repeat: true },
      { ...session, extra: true },
      { ...session, target: { extra: 1, sessionId: "s2" } },
      { ...session, note: "x".repeat(201) },
      { ...session, note: "bell\u0007" },
      { ...session, expiresInMinutes: 10_081 },
      { ...session, delivery: "later" },
      { commandId: "c1", sessionId: "s1", source: "time" },
      {
        at: AT,
        commandId: "c1",
        everyMinutes: 30,
        sessionId: "s1",
        source: "time",
      },
      { at: AT, commandId: "c1", maxFires: 2, sessionId: "s1", source: "time" },
      { commandId: "c1", everyMinutes: 4, sessionId: "s1", source: "time" },
      {
        at: "2026-12-07T12:00:00Z",
        commandId: "c1",
        sessionId: "s1",
        source: "time",
      },
      {
        at: AT,
        commandId: "c1",
        repeat: true,
        sessionId: "s1",
        source: "time",
      },
    ].forEach((value) => {
      expect(create.safeParse(value).success).toBe(false);
    });
  });
});

describe("trigger.create parameters for a pull request", () => {
  const pull = {
    commandId: "c1",
    sessionId: "s1",
    source: "pull_request",
    target: { linkId: "prl_01" },
    topics: ["checks.passed", "checks.failed"],
  };
  const { topics: _named, ...untilMerged } = { ...pull, until: "merged" };

  it("takes named topics, a repeat, and until merged with every topic", () => {
    [
      pull,
      { ...pull, maxFires: 5, repeat: true },
      untilMerged,
      { ...untilMerged, expiresInMinutes: 60, topics: ["merged"] },
      { ...untilMerged, delivery: "steer", repeat: true },
    ].forEach((value) => {
      expect(create.safeParse(value).success).toBe(true);
    });
  });

  it("refuses no topics without until, a Session target, maxFires with until and unknown values", () => {
    const { topics: _all, ...noTopics } = pull;
    [
      noTopics,
      { ...pull, topics: [] },
      { ...pull, topics: ["turn.settled"] },
      { ...pull, topics: ["merged", "merged"] },
      { ...pull, target: { sessionId: "s2" } },
      { ...pull, target: { linkId: "prl_01", number: 7 } },
      { ...pull, maxFires: 3 },
      { ...untilMerged, maxFires: 100 },
      { ...pull, until: "closed" },
      { ...pull, at: AT },
    ].forEach((value) => {
      expect(create.safeParse(value).success).toBe(false);
    });
  });

  it("lists the link and until in the Session tool's flat input", () => {
    const decode = Schema.decodeUnknownExit(toolInput);
    expect(decode(untilMerged)._tag).toBe("Success");
    expect(
      decode({ ...untilMerged, topics: ["merge_queue.removed"] })._tag,
    ).toBe("Success");
  });

  it("reads a pull request trigger with its link and a fire of a pull request topic", () => {
    expect(
      showResult.safeParse({
        fires: [
          {
            eventKey: "checks_passed:abc",
            occurredAt: AT,
            outcome: "pending",
            topic: "checks.passed",
          },
        ],
        method: "trigger.show",
        trigger: {
          ...trigger(),
          maxFires: 100,
          source: "pull_request",
          state: "fired",
          stateReason: "pr_merged",
          target: { linkId: "prl_01" },
          topics: ["merged"],
        },
      }).success,
    ).toBe(true);
  });
});

describe("trigger results", () => {
  it("binds a create to its receipt on the Session's trigger stream", () => {
    const result = {
      commandId: "command_01",
      delivery: "new",
      method: "trigger.create",
      receipt: receipt("trigger.create"),
      trigger: trigger(),
    };
    expect(createResult.safeParse(result).success).toBe(true);
    expect(
      createResult.safeParse({
        ...result,
        receipt: receipt("trigger.create", "session_09"),
      }).success,
    ).toBe(false);
    expect(
      createResult.safeParse({
        ...result,
        trigger: { ...trigger(), triggerId: "trg_1" },
      }).success,
    ).toBe(false);
  });

  it("binds a cancel to one Session's triggers", () => {
    const result = {
      commandId: "command_01",
      delivery: "duplicate",
      method: "trigger.cancel",
      receipt: receipt("trigger.cancel"),
      triggers: [
        trigger(),
        { ...trigger("session_01", OTHER_ID), state: "fired" },
      ],
    };
    expect(cancelResult.safeParse(result).success).toBe(true);
    expect(
      cancelResult.safeParse({
        ...result,
        triggers: [trigger(), trigger("session_02", OTHER_ID)],
      }).success,
    ).toBe(false);
  });

  it("shows a trigger with its newest fires", () => {
    expect(
      showResult.safeParse({
        fires: [
          {
            eventKey: "turn_01",
            occurredAt: AT,
            outcome: "pending",
            topic: "turn.settled",
          },
          {
            eventKey: "due:2026-12-07T12:00:00.000Z",
            occurredAt: AT,
            outcome: "refused",
            refusalCode: "session_archived",
            topic: "due",
          },
        ],
        method: "trigger.show",
        trigger: {
          ...trigger(),
          schedule: { everyMinutes: 30 },
          source: "time",
          target: undefined,
          topics: ["due"],
        },
      }).success,
    ).toBe(true);
  });
});

describe("trigger.list and trigger.cancel parameters", () => {
  it("lists by one Session or one Project, never both", () => {
    expect(list.safeParse({ sessionId: "s1", state: "armed" }).success).toBe(
      true,
    );
    expect(list.safeParse({}).success).toBe(true);
    expect(list.safeParse({ projectId: "p1", sessionId: "s1" }).success).toBe(
      false,
    );
    expect(list.safeParse({ limit: 201 }).success).toBe(false);
  });

  it("cancels exact, distinct trigger IDs, never all", () => {
    expect(
      cancel.safeParse({ commandId: "c1", triggerIds: [TRIGGER_ID] }).success,
    ).toBe(true);
    [
      [],
      [TRIGGER_ID, TRIGGER_ID],
      ["all"],
      Array.from(
        { length: MAX_TRIGGER_CANCEL + 1 },
        (_, index) => `trg_${index.toString(16).padStart(32, "0")}`,
      ),
    ].forEach((triggerIds) => {
      expect(cancel.safeParse({ commandId: "c1", triggerIds }).success).toBe(
        false,
      );
    });
  });
});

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
