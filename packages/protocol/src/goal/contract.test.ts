import { describe, expect, it } from "vitest";

import { findEventKind } from "../event/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../local-node/index.js";

import {
  goalChangedSchema as changed,
  goalClearParametersSchema as clear,
  goalClearResultSchema as clearResult,
  goalSetParametersSchema as set,
  goalSetResultSchema as setResult,
  goalShowParametersSchema as show,
  goalShowResultSchema as showResult,
  goalUpdateParametersSchema as update,
  goalUpdateResultSchema as updateResult,
  MAX_GOAL_TEXT_BYTES,
  sessionGoalSchema,
} from "./index.js";

const AT = "2026-11-22T10:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const NONE: unknown = JSON.parse("null");

const goal = {
  digest: DIGEST,
  revision: "1",
  sessionId: "session_1",
  setAt: AT,
  text: "Ship the goal slice.",
} as const;
const receiptOf = (
  method: string,
  sessionId: string,
  aggregateRevision: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision,
  commandId: "command_1",
  createdAt: AT,
  eventCursor: "7",
  method,
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: sessionId, type: "session-goal" },
  updatedAt: AT,
});

const setOutcome = {
  commandId: "command_1",
  delivery: "new",
  goal,
  method: "goal.set",
  receipt: receiptOf("goal.set", "session_1", "1"),
};
const updateOutcome = {
  commandId: "command_1",
  delivery: "new",
  expectedRevision: "1",
  goal: { ...goal, revision: "2" },
  method: "goal.update",
  receipt: receiptOf("goal.update", "session_1", "2"),
};
const clearOutcome = {
  commandId: "command_1",
  delivery: "new",
  expectedRevision: "2",
  method: "goal.clear",
  receipt: receiptOf("goal.clear", "session_1", "3"),
  revision: "3",
  sessionId: "session_1",
};

describe("goal text", () => {
  const parameters = {
    commandId: "command_1",
    sessionId: "session_1",
    text: "Ship the goal slice.",
  };

  it("takes text of one byte up to the cap, counted in UTF-8 bytes", () => {
    expect(MAX_GOAL_TEXT_BYTES).toBe(131_072);
    [
      "x",
      "  padded  ",
      "line one\n\nline two",
      "x".repeat(MAX_GOAL_TEXT_BYTES),
      "🧠".repeat(MAX_GOAL_TEXT_BYTES / 4),
    ].forEach((text) => {
      expect(set.safeParse({ ...parameters, text }).success).toBe(true);
    });
  });

  it("refuses text over the cap, however it is encoded", () => {
    [
      "x".repeat(MAX_GOAL_TEXT_BYTES + 1),
      "é".repeat(MAX_GOAL_TEXT_BYTES / 2 + 1),
      "🧠".repeat(MAX_GOAL_TEXT_BYTES / 4 + 1),
    ].forEach((text) => {
      expect(set.safeParse({ ...parameters, text }).success).toBe(false);
      expect(
        update.safeParse({ ...parameters, expectedRevision: "1", text })
          .success,
      ).toBe(false);
      expect(sessionGoalSchema.safeParse({ ...goal, text }).success).toBe(
        false,
      );
    });
  });

  it("refuses empty and whitespace-only text", () => {
    ["", " ", "   ", "\n", "\t \n\r", "  "].forEach((text) => {
      expect(set.safeParse({ ...parameters, text }).success).toBe(false);
      expect(
        update.safeParse({ ...parameters, expectedRevision: "1", text })
          .success,
      ).toBe(false);
      expect(sessionGoalSchema.safeParse({ ...goal, text }).success).toBe(
        false,
      );
    });
    expect(set.safeParse({ ...parameters, text: undefined }).success).toBe(
      false,
    );
    expect(set.safeParse({ ...parameters, text: 1 }).success).toBe(false);
  });
});

describe("goal.set", () => {
  const parameters = {
    commandId: "command_1",
    sessionId: "session_1",
    text: "Ship the goal slice.",
  };

  it("takes a command ID, a Session and the text, and nothing else", () => {
    expect(set.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, commandId: undefined },
      { ...parameters, sessionId: undefined },
      { ...parameters, sessionId: "" },
      { ...parameters, expectedRevision: "1" },
      { ...parameters, all: true },
    ].forEach((candidate) => {
      expect(set.safeParse(candidate).success).toBe(false);
    });
  });

  it("returns the goal with a receipt for the Session's goal at its revision", () => {
    expect(setResult.safeParse(setOutcome).success).toBe(true);
    expect(
      setResult.safeParse({ ...setOutcome, delivery: "duplicate" }).success,
    ).toBe(true);
    expect(
      setResult.safeParse({
        ...setOutcome,
        goal: { ...goal, revision: "4" },
        receipt: receiptOf("goal.set", "session_1", "4"),
      }).success,
    ).toBe(true);
  });

  it("refuses a result whose receipt names another target, revision, method or command", () => {
    [
      {
        ...setOutcome,
        receipt: {
          ...setOutcome.receipt,
          target: { id: "session_2", type: "session-goal" },
        },
      },
      {
        ...setOutcome,
        receipt: {
          ...setOutcome.receipt,
          target: { id: "session_1", type: "pr-link" },
        },
      },
      {
        ...setOutcome,
        receipt: { ...setOutcome.receipt, aggregateRevision: "2" },
      },
      { ...setOutcome, receipt: receiptOf("goal.update", "session_1", "1") },
      {
        ...setOutcome,
        receipt: { ...setOutcome.receipt, commandId: "command_2" },
      },
      { ...setOutcome, delivery: "again" },
      { ...setOutcome, text: "Ship the goal slice." },
    ].forEach((candidate) => {
      expect(setResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("refuses a goal with a bad revision, digest or time", () => {
    ["0", "01", "-1", "1.5", "x", "", "9223372036854775808"].forEach(
      (revision) => {
        expect(sessionGoalSchema.safeParse({ ...goal, revision }).success).toBe(
          false,
        );
      },
    );
    [
      "a".repeat(64),
      `sha256:${"A".repeat(64)}`,
      `sha256:${"a".repeat(63)}`,
      `sha1:${"a".repeat(40)}`,
    ].forEach((digest) => {
      expect(sessionGoalSchema.safeParse({ ...goal, digest }).success).toBe(
        false,
      );
    });
    expect(
      sessionGoalSchema.safeParse({ ...goal, setAt: "today" }).success,
    ).toBe(false);
    expect(sessionGoalSchema.safeParse({ ...goal, extra: true }).success).toBe(
      false,
    );
  });
});

describe("goal.show", () => {
  it("names one Session and nothing wider", () => {
    expect(show.safeParse({ sessionId: "session_1" }).success).toBe(true);
    expect(show.safeParse({}).success).toBe(false);
    expect(show.safeParse({ sessionId: "" }).success).toBe(false);
    expect(show.safeParse({ all: true, sessionId: "session_1" }).success).toBe(
      false,
    );
  });

  it("shows the goal, the cleared record, or a Session that never had one", () => {
    const base = { method: "goal.show", sessionId: "session_1" };
    expect(showResult.safeParse({ ...base, goal, revision: "1" }).success).toBe(
      true,
    );
    expect(
      showResult.safeParse({ ...base, goal: NONE, revision: "3" }).success,
    ).toBe(true);
    expect(
      showResult.safeParse({ ...base, goal: NONE, revision: NONE }).success,
    ).toBe(true);
  });

  it("refuses a result whose goal is another Session's or at another revision", () => {
    const base = { method: "goal.show", sessionId: "session_1" };
    [
      { ...base, goal, revision: "2" },
      { ...base, goal, revision: NONE },
      { ...base, goal: { ...goal, sessionId: "session_2" }, revision: "1" },
      { ...base, goal: NONE, revision: "0" },
      { ...base, goal: NONE },
      { goal, revision: "1", sessionId: "session_1" },
    ].forEach((candidate) => {
      expect(showResult.safeParse(candidate).success).toBe(false);
    });
  });
});

describe("goal.update", () => {
  const parameters = {
    commandId: "command_1",
    expectedRevision: "1",
    sessionId: "session_1",
    text: "Ship the goal slice, then the CLI.",
  };

  it("replaces the text at an exact revision", () => {
    expect(update.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, expectedRevision: undefined },
      { ...parameters, expectedRevision: "0" },
      { ...parameters, expectedRevision: "01" },
      { ...parameters, expectedRevision: "-1" },
      { ...parameters, expectedRevision: "latest" },
      { ...parameters, expectedRevision: 1 },
      { ...parameters, commandId: undefined },
      { ...parameters, text: undefined },
      { ...parameters, force: true },
    ].forEach((candidate) => {
      expect(update.safeParse(candidate).success).toBe(false);
    });
  });

  it("returns the goal one revision past the expected one", () => {
    expect(updateResult.safeParse(updateOutcome).success).toBe(true);
    [
      { ...updateOutcome, expectedRevision: "2" },
      { ...updateOutcome, expectedRevision: "3" },
      {
        ...updateOutcome,
        goal: { ...updateOutcome.goal, revision: "3" },
        receipt: receiptOf("goal.update", "session_1", "3"),
      },
      { ...updateOutcome, expectedRevision: undefined },
      {
        ...updateOutcome,
        receipt: receiptOf("goal.update", "session_1", "1"),
      },
      {
        ...updateOutcome,
        receipt: receiptOf("goal.update", "session_2", "2"),
      },
      {
        ...updateOutcome,
        receipt: receiptOf("goal.set", "session_1", "2"),
      },
    ].forEach((candidate) => {
      expect(updateResult.safeParse(candidate).success).toBe(false);
    });
  });
});

describe("goal.clear", () => {
  const parameters = {
    commandId: "command_1",
    expectedRevision: "2",
    sessionId: "session_1",
  };

  it("clears at an exact revision and takes no text", () => {
    expect(clear.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, expectedRevision: undefined },
      { ...parameters, expectedRevision: "0" },
      { ...parameters, commandId: undefined },
      { ...parameters, sessionId: undefined },
      { ...parameters, text: "Ship it." },
    ].forEach((candidate) => {
      expect(clear.safeParse(candidate).success).toBe(false);
    });
  });

  it("records the clear one revision past the expected one, and carries no goal", () => {
    expect(clearResult.safeParse(clearOutcome).success).toBe(true);
    [
      { ...clearOutcome, expectedRevision: "3" },
      { ...clearOutcome, expectedRevision: "1" },
      { ...clearOutcome, revision: "2" },
      {
        ...clearOutcome,
        receipt: receiptOf("goal.clear", "session_1", "2"),
      },
      {
        ...clearOutcome,
        receipt: receiptOf("goal.clear", "session_2", "3"),
      },
      { ...clearOutcome, sessionId: "session_2" },
      { ...clearOutcome, revision: undefined },
      { ...clearOutcome, goal },
    ].forEach((candidate) => {
      expect(clearResult.safeParse(candidate).success).toBe(false);
    });
  });
});

describe("goal.changed", () => {
  const registration = findEventKind("goal.changed");
  const payload = {
    change: "set",
    digest: DIGEST,
    previousRevision: NONE,
    revision: "1",
    sessionId: "session_1",
  };
  const accepts = (value: unknown) =>
    registration?.payloadSchema?.safeParse(value).success;

  it("is a public kind of the goal source with a strict payload and a small cap", () => {
    expect(registration).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 512,
      source: "goal",
      version: 1,
    });
    expect(registration?.payloadSchema).toBe(changed);
  });

  it("accepts a set, an update and a clear, each one revision past the last", () => {
    [
      payload,
      { ...payload, previousRevision: "3", revision: "4" },
      {
        ...payload,
        change: "updated",
        previousRevision: "1",
        revision: "2",
      },
      {
        ...payload,
        change: "cleared",
        digest: NONE,
        previousRevision: "2",
        revision: "3",
      },
    ].forEach((candidate) => {
      expect(accepts(candidate)).toBe(true);
      expect(changed.safeParse(candidate).success).toBe(true);
    });
  });

  it("fits the cap at the widest revisions", () => {
    const widest = {
      ...payload,
      change: "updated",
      previousRevision: "9223372036854775806",
      revision: "9223372036854775807",
      sessionId: "s".repeat(128),
    };
    expect(accepts(widest)).toBe(true);
    expect(
      new TextEncoder().encode(JSON.stringify(widest)).byteLength,
    ).toBeLessThanOrEqual(registration?.maxPayloadBytes ?? 0);
  });

  it("refuses unknown changes, fields and malformed values", () => {
    [
      { ...payload, change: "deleted" },
      { ...payload, change: undefined },
      { ...payload, text: "Ship the goal slice." },
      { ...payload, goal },
      { ...payload, extra: true },
      { ...payload, sessionId: "" },
      { ...payload, sessionId: undefined },
      { ...payload, revision: "0" },
      { ...payload, revision: 1 },
      { ...payload, previousRevision: "0", revision: "1" },
      { ...payload, digest: "a".repeat(64) },
      { ...payload, digest: undefined },
      { ...payload, previousRevision: undefined },
    ].forEach((candidate) => {
      expect(accepts(candidate)).toBe(false);
    });
  });

  it("refuses a digest that does not match the change", () => {
    expect(accepts({ ...payload, digest: NONE })).toBe(false);
    expect(
      accepts({
        ...payload,
        change: "updated",
        digest: NONE,
        previousRevision: "1",
        revision: "2",
      }),
    ).toBe(false);
    expect(
      accepts({
        ...payload,
        change: "cleared",
        previousRevision: "1",
        revision: "2",
      }),
    ).toBe(false);
  });

  it("refuses a revision that is not one past the previous one", () => {
    [
      { ...payload, revision: "2" },
      { ...payload, change: "updated", previousRevision: NONE },
      {
        ...payload,
        change: "cleared",
        digest: NONE,
        previousRevision: NONE,
      },
      { ...payload, previousRevision: "1", revision: "1" },
      { ...payload, previousRevision: "2", revision: "1" },
      { ...payload, previousRevision: "1", revision: "3" },
    ].forEach((candidate) => {
      expect(accepts(candidate)).toBe(false);
    });
  });
});

describe("goal in the Node API", () => {
  it("joins the request and result unions", () => {
    [
      {
        method: "goal.set",
        parameters: {
          commandId: "command_1",
          sessionId: "session_1",
          text: "Ship the goal slice.",
        },
      },
      { method: "goal.show", parameters: { sessionId: "session_1" } },
      {
        method: "goal.update",
        parameters: {
          commandId: "command_1",
          expectedRevision: "1",
          sessionId: "session_1",
          text: "Ship the goal slice.",
        },
      },
      {
        method: "goal.clear",
        parameters: {
          commandId: "command_1",
          expectedRevision: "1",
          sessionId: "session_1",
        },
      },
    ].forEach((request) => {
      expect(localNodeRequestPayloadSchema.safeParse(request).success).toBe(
        true,
      );
    });
    [
      setOutcome,
      updateOutcome,
      clearOutcome,
      { goal, method: "goal.show", revision: "1", sessionId: "session_1" },
    ].forEach((result) => {
      expect(localNodeSuccessResultSchema.safeParse(result).success).toBe(true);
    });
  });

  it("is human-only and journals a receipt for each mutation but not the read", () => {
    ["goal.set", "goal.show", "goal.update", "goal.clear"].forEach((method) => {
      expect(
        MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)
          ?.projections.agent.access,
      ).toBe("human-only");
    });
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining(["goal.set", "goal.update", "goal.clear"]),
    );
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain("goal.show");
  });

  it("has no operation that sets a goal for every Session", () => {
    expect(
      MAIA_FEATURE_OPERATIONS.map(({ method }) => method)
        .filter((method) => method.startsWith("goal."))
        .toSorted(),
    ).toEqual(["goal.clear", "goal.set", "goal.show", "goal.update"]);
  });
});
