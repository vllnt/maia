import { describe, expect, it } from "vitest";

import { findEventKind } from "../event/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../local-node/index.js";

import { goalDriftChangedEffectSchema } from "./effect-schema.js";
import {
  GOAL_DRIFT_KINDS,
  GOAL_DRIFT_RULES,
  GOAL_STATES,
  GOAL_TRANSITION_STATES,
  goalChangedSchema as changed,
  goalClearParametersSchema as clear,
  goalClearResultSchema as clearResult,
  goalDriftChangedSchema as driftChanged,
  goalListParametersSchema as list,
  goalListResultSchema as listResult,
  goalMarkParametersSchema as mark,
  goalMarkResultSchema as markResult,
  goalSetParametersSchema as set,
  goalSetResultSchema as setResult,
  goalShowParametersSchema as show,
  goalShowResultSchema as showResult,
  goalTransitionParametersSchema as transition,
  goalTransitionResultSchema as transitionResult,
  goalUpdateParametersSchema as update,
  goalUpdateResultSchema as updateResult,
  MAX_GOAL_BUDGET_TURNS,
  MAX_GOAL_DOD_LINES,
  MAX_GOAL_HISTORY,
  MAX_GOAL_LINE_BYTES,
  MAX_GOAL_LIST,
  MAX_GOAL_TEXT_BYTES,
  MAX_PAUSE_TURNS,
  SESSION_GOAL_TARGET_TYPE,
  sessionGoalSchema,
  sessionPauseConfirmParametersSchema as pauseConfirm,
  sessionPauseConfirmResultSchema as pauseConfirmResult,
  sessionPausePreviewParametersSchema as pausePreview,
  sessionPausePreviewResultSchema as pausePreviewResult,
} from "./index.js";

const AT = "2026-11-22T10:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const NONE: unknown = JSON.parse("null");

const goal = {
  budget: NONE,
  digest: DIGEST,
  dod: [],
  revision: "1",
  sessionId: "session_1",
  setAt: AT,
  state: "active",
  text: "Ship the goal slice.",
  version: 1,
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
  it("names one Session and nothing wider, with up to 16 versions of history", () => {
    expect(show.safeParse({ sessionId: "session_1" }).success).toBe(true);
    expect(MAX_GOAL_HISTORY).toBe(16);
    [1, MAX_GOAL_HISTORY].forEach((history) => {
      expect(show.safeParse({ history, sessionId: "session_1" }).success).toBe(
        true,
      );
    });
    [0, MAX_GOAL_HISTORY + 1, 1.5].forEach((history) => {
      expect(show.safeParse({ history, sessionId: "session_1" }).success).toBe(
        false,
      );
    });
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
    const version = {
      digest: DIGEST,
      dod: [{ run: "pnpm test", text: "Tests pass." }],
      setAt: AT,
      setBy: "actor_session_parent",
      text: goal.text,
      version: 1,
    };
    expect(
      showResult.safeParse({ ...base, goal, history: [version], revision: "1" })
        .success,
    ).toBe(true);
    [
      Array.from({ length: MAX_GOAL_HISTORY + 1 }, () => version),
      [{ ...version, version: 0 }],
    ].forEach((history) => {
      expect(
        showResult.safeParse({ ...base, goal, history, revision: "1" }).success,
      ).toBe(false);
    });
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

describe("goal.list", () => {
  const item = {
    budget: NONE,
    dod: { done: 1, total: 3 },
    revision: "2",
    sessionId: "session_1",
    setAt: AT,
    state: "active",
    text: "Ship the goal slice.",
    version: 1,
  };

  it("names one Project with an optional state and a bounded limit, and nothing wider", () => {
    expect(list.safeParse({ projectId: "project_1" }).success).toBe(true);
    expect(
      list.safeParse({
        limit: MAX_GOAL_LIST,
        projectId: "project_1",
        state: "done",
      }).success,
    ).toBe(true);
    [
      {},
      { projectId: "" },
      { limit: MAX_GOAL_LIST + 1, projectId: "project_1" },
      { projectId: "project_1", state: "unknown" },
      { projectId: "project_1", sessionId: "session_1" },
    ].forEach((candidate) => {
      expect(list.safeParse(candidate).success).toBe(false);
    });
  });

  it("lists each goal with the start of its text and its definition-of-done counts", () => {
    const listed = {
      items: [item],
      method: "goal.list",
      projectId: "project_1",
    };
    expect(listResult.parse(listed)).toEqual(listed);
    expect(
      localNodeSuccessResultSchema.safeParse(listed).success &&
        localNodeRequestPayloadSchema.safeParse({
          method: "goal.list",
          parameters: { projectId: "project_1" },
        }).success,
    ).toBe(true);
    [
      { ...item, text: "x".repeat(201) },
      { ...item, dod: { done: -1, total: 3 } },
      { ...item, goal: "Ship." },
    ].forEach((candidate) => {
      expect(
        listResult.safeParse({ ...listed, items: [candidate] }).success,
      ).toBe(false);
    });
    expect(
      listResult.safeParse({
        ...listed,
        items: Array.from({ length: MAX_GOAL_LIST + 1 }, () => item),
      }).success,
    ).toBe(false);
  });
});

describe("goal.update", () => {
  const parameters = {
    commandId: "command_1",
    expectedRevision: "1",
    sessionId: "session_1",
    text: "Ship the goal slice, then the CLI.",
  };

  it("makes a new version from a new text, a new definition of done or both, at an exact revision", () => {
    const { text: _text, ...withoutText } = parameters;
    const dod = [{ run: "pnpm test", text: "Tests pass." }];
    [parameters, { ...withoutText, dod }, { ...parameters, dod }].forEach(
      (candidate) => {
        expect(update.safeParse(candidate).success).toBe(true);
      },
    );
    [
      withoutText,
      { ...withoutText, dod: [] },
      { ...parameters, expectedRevision: undefined },
      { ...parameters, expectedRevision: "0" },
      { ...parameters, expectedRevision: "01" },
      { ...parameters, expectedRevision: "-1" },
      { ...parameters, expectedRevision: "latest" },
      { ...parameters, expectedRevision: 1 },
      { ...parameters, commandId: undefined },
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

describe("drift.raised and drift.settled", () => {
  const payload = { kind: "stall", rule: "S1", sessionId: "session_1" };

  it("are public kinds of the drift source with the strict drift payload", () => {
    ["drift.raised", "drift.settled"].forEach((kind) => {
      expect(findEventKind(kind)).toMatchObject({
        exposure: "public",
        maxPayloadBytes: 512,
        payloadSchema: driftChanged,
        source: "drift",
        version: 1,
      });
    });
  });

  it("names three states and four rules, so a new one is a reviewed change", () => {
    expect(GOAL_DRIFT_KINDS).toEqual(["drift", "stall", "waiting"]);
    expect(GOAL_DRIFT_RULES).toEqual(["D1", "S1", "S2", "W1"]);
  });

  it("carries a Session id, a state and a rule, for every state and rule", () => {
    GOAL_DRIFT_KINDS.forEach((kind) => {
      GOAL_DRIFT_RULES.forEach((rule) => {
        expect(driftChanged.safeParse({ ...payload, kind, rule }).success).toBe(
          true,
        );
      });
    });
  });

  it("holds exactly a Session id, a state and a rule", () => {
    expect(Object.keys(goalDriftChangedEffectSchema.fields).toSorted()).toEqual(
      ["kind", "rule", "sessionId"],
    );
  });

  it("refuses any free-text field and any unknown state, rule or id", () => {
    [
      "path",
      "command",
      "title",
      "text",
      "message",
      "summary",
      "reason",
    ].forEach((field) => {
      expect(
        driftChanged.safeParse({ ...payload, [field]: "<content>" }).success,
      ).toBe(false);
    });
    [
      { ...payload, kind: "off_goal" },
      { ...payload, rule: "X1" },
      { ...payload, sessionId: "a session with spaces" },
      { kind: "stall", rule: "S1" },
    ].forEach((candidate) => {
      expect(driftChanged.safeParse(candidate).success).toBe(false);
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
    [
      "goal.set",
      "goal.show",
      "goal.update",
      "goal.clear",
      "goal.mark",
      "goal.transition",
      "session.pause.preview",
      "session.pause.confirm",
    ].forEach((method) => {
      expect(
        MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)
          ?.projections.agent.access,
      ).toBe("human-only");
    });
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "goal.set",
        "goal.update",
        "goal.clear",
        "goal.mark",
        "goal.transition",
        "session.pause.confirm",
      ]),
    );
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain("goal.show");
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain("session.pause.preview");
  });

  it("has no operation that sets a goal for every Session", () => {
    expect(
      MAIA_FEATURE_OPERATIONS.map(({ method }) => method)
        .filter((method) => method.startsWith("goal."))
        .toSorted(),
    ).toEqual([
      "goal.clear",
      "goal.list",
      "goal.mark",
      "goal.set",
      "goal.show",
      "goal.transition",
      "goal.update",
    ]);
  });
});

/** `count` open turns of one Session, the shape a pause names. */
const openTurns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    sessionId: "session_2",
    turnId: `turn_${String(index)}`,
  }));

describe("session.pause", () => {
  const change = {
    commandId: "command_1",
    expectedRevision: "1",
    sessionId: "session_1",
  };
  const sealed = {
    ...change,
    inputDigest: "d".repeat(64),
    proof: "p".repeat(43),
    validUntil: AT,
  };
  const turns = [{ sessionId: "session_2", turnId: "turn_1" }];
  const paused = {
    commandId: "command_1",
    delivery: "new",
    expectedRevision: "1",
    goal: { ...goal, pausedBy: "command_1", revision: "2", state: "paused" },
    interrupted: turns,
    method: "session.pause.confirm",
    receipt: receiptOf("session.pause.confirm", "session_1", "2"),
  };

  it("previews a change at a revision and confirms the sealed preview, and takes nothing else", () => {
    expect(pausePreview.safeParse(change).success).toBe(true);
    expect(pauseConfirm.safeParse(sealed).success).toBe(true);
    [
      { ...change, scope: "all" },
      { ...change, expectedRevision: undefined },
      { ...change, commandId: "c".repeat(119) },
    ].forEach((candidate) => {
      expect(pausePreview.safeParse(candidate).success).toBe(false);
    });
    [
      change,
      { ...sealed, proof: "p".repeat(42) },
      { ...sealed, inputDigest: "D".repeat(64) },
    ].forEach((candidate) => {
      expect(pauseConfirm.safeParse(candidate).success).toBe(false);
    });
  });

  it("names the open turns it stops, at most the cap, by their ids alone", () => {
    const preview = {
      ...sealed,
      goal,
      method: "session.pause.preview",
      turns,
    };
    expect(pausePreviewResult.safeParse(preview).success).toBe(true);
    expect(
      pausePreviewResult.safeParse({
        ...preview,
        turns: openTurns(MAX_PAUSE_TURNS),
      }).success,
    ).toBe(true);
    [
      { ...preview, turns: openTurns(MAX_PAUSE_TURNS + 1) },
      { ...preview, turns: [{ ...turns[0], text: "Continue." }] },
    ].forEach((candidate) => {
      expect(pausePreviewResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("returns the paused goal one revision on, under a receipt for that Session's goal", () => {
    expect(paused.receipt.target.type).toBe(SESSION_GOAL_TARGET_TYPE);
    expect(pauseConfirmResult.safeParse(paused).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(paused).success).toBe(true);
    [
      { ...paused, expectedRevision: "2" },
      {
        ...paused,
        receipt: receiptOf("session.pause.confirm", "session_2", "2"),
      },
      { ...paused, receipt: receiptOf("goal.transition", "session_1", "2") },
    ].forEach((candidate) => {
      expect(pauseConfirmResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("marks a paused goal alone with the command that paused it", () => {
    expect(
      sessionGoalSchema.safeParse({ ...goal, pausedBy: "command_1" }).success,
    ).toBe(false);
    expect(
      sessionGoalSchema.safeParse({
        ...goal,
        pausedBy: "command_1",
        state: "paused",
      }).success,
    ).toBe(true);
    expect(
      sessionGoalSchema.safeParse({ ...goal, state: "paused" }).success,
    ).toBe(true);
  });
});

const acceptsChange = (value: unknown) => changed.safeParse(value).success;
const line = (number: number, text: string, done: unknown = NONE) => ({
  done,
  line: number,
  text,
});
const marked = {
  at: AT,
  by: "actor_session_parent",
  evidence: "commit 1a2b3c4",
};

describe("a definition of done, state and budget", () => {
  const parameters = {
    commandId: "command_1",
    sessionId: "session_1",
    text: "Ship the goal slice.",
  };

  it("sets 1 to 32 lines and a budget in turns", () => {
    expect(MAX_GOAL_DOD_LINES).toBe(32);
    [
      { ...parameters, dod: [{ text: "Tests pass." }] },
      {
        ...parameters,
        dod: [{ run: "pnpm --filter @maiaos/node test", text: "Tests pass." }],
      },
      {
        ...parameters,
        dod: Array.from({ length: MAX_GOAL_DOD_LINES }, () => ({
          text: "A line.",
        })),
      },
      { ...parameters, dod: [{ text: "x".repeat(MAX_GOAL_LINE_BYTES) }] },
      { ...parameters, budget: { limit: 1, unit: "turns" } },
      {
        ...parameters,
        budget: { limit: MAX_GOAL_BUDGET_TURNS, unit: "turns" },
      },
    ].forEach((candidate) => {
      expect(set.safeParse(candidate).success).toBe(true);
    });
    [
      { ...parameters, dod: [] },
      {
        ...parameters,
        dod: Array.from({ length: MAX_GOAL_DOD_LINES + 1 }, () => ({
          text: "A line.",
        })),
      },
      { ...parameters, dod: [{ text: "x".repeat(MAX_GOAL_LINE_BYTES + 1) }] },
      { ...parameters, dod: [{ text: " " }] },
      { ...parameters, dod: [{ text: "one\ntwo" }] },
      { ...parameters, dod: ["Tests pass."] },
      { ...parameters, dod: [{ run: "pnpm test" }] },
      { ...parameters, dod: [{ run: "pnpm test\ntrue", text: "Tests." }] },
      { ...parameters, budget: { limit: 0, unit: "turns" } },
      {
        ...parameters,
        budget: { limit: MAX_GOAL_BUDGET_TURNS + 1, unit: "turns" },
      },
      { ...parameters, budget: { limit: 5, unit: "tokens" } },
      { ...parameters, budget: { limit: 5 } },
      { ...parameters, budget: { limit: 5, unit: "turns", used: 0 } },
    ].forEach((candidate) => {
      expect(set.safeParse(candidate).success).toBe(false);
    });
  });

  it("numbers the lines from 1 in order and names the state and spent budget", () => {
    expect(GOAL_STATES.toSorted()).toEqual([
      "active",
      "blocked",
      "budget",
      "cancelled",
      "done",
      "failed",
      "paused",
    ]);
    const withDod = {
      ...goal,
      budget: { limit: 5, unit: "turns", used: 2 },
      dod: [line(1, "Tests pass.", marked), line(2, "Docs updated.")],
    };
    expect(sessionGoalSchema.safeParse(withDod).success).toBe(true);
    GOAL_STATES.forEach((state) => {
      expect(sessionGoalSchema.safeParse({ ...goal, state }).success).toBe(
        true,
      );
    });
    [
      { ...withDod, dod: [line(2, "Tests pass.")] },
      { ...withDod, dod: [line(1, "A."), line(1, "B.")] },
      { ...withDod, dod: [line(1, "A.", { ...marked, evidence: "" })] },
      { ...withDod, budget: { limit: 5, unit: "turns" } },
      { ...goal, state: "archived" },
      { ...goal, state: undefined },
    ].forEach((candidate) => {
      expect(sessionGoalSchema.safeParse(candidate).success).toBe(false);
    });
  });

  it("marks one line with its evidence at an exact revision", () => {
    const request = {
      commandId: "command_1",
      evidence: "commit 1a2b3c4",
      expectedRevision: "1",
      line: 1,
      sessionId: "session_1",
    };
    expect(mark.safeParse(request).success).toBe(true);
    [
      { ...request, evidence: undefined },
      { ...request, evidence: "" },
      { ...request, line: 0 },
      { ...request, line: MAX_GOAL_DOD_LINES + 1 },
      { ...request, line: "1" },
      { ...request, expectedRevision: undefined },
      { ...request, by: "actor_session_child" },
      { ...request, all: true },
    ].forEach((candidate) => {
      expect(mark.safeParse(candidate).success).toBe(false);
    });
  });

  it("moves to every state but budget, which only the Node sets", () => {
    const request = {
      commandId: "command_1",
      expectedRevision: "1",
      sessionId: "session_1",
    };
    expect(GOAL_TRANSITION_STATES.toSorted()).toEqual(
      GOAL_STATES.filter((state) => state !== "budget").toSorted(),
    );
    GOAL_TRANSITION_STATES.forEach((state) => {
      expect(transition.safeParse({ ...request, state }).success).toBe(true);
    });
    ["budget", "archived", undefined].forEach((state) => {
      expect(transition.safeParse({ ...request, state }).success).toBe(false);
    });
  });

  it("returns a mark and a transition one revision past the expected one", () => {
    const after = {
      ...goal,
      dod: [line(1, "Tests pass.", marked)],
      revision: "2",
    };
    const marking = {
      commandId: "command_1",
      delivery: "new",
      expectedRevision: "1",
      goal: after,
      method: "goal.mark",
      receipt: receiptOf("goal.mark", "session_1", "2"),
    };
    const moving = {
      ...marking,
      goal: { ...after, state: "done" },
      method: "goal.transition",
      receipt: receiptOf("goal.transition", "session_1", "2"),
    };
    expect(markResult.safeParse(marking).success).toBe(true);
    expect(transitionResult.safeParse(moving).success).toBe(true);
    [
      { ...marking, expectedRevision: "2" },
      { ...marking, receipt: receiptOf("goal.transition", "session_1", "2") },
    ].forEach((candidate) => {
      expect(markResult.safeParse(candidate).success).toBe(false);
    });
    expect(
      transitionResult.safeParse({ ...moving, expectedRevision: "2" }).success,
    ).toBe(false);
    [
      marking,
      moving,
      {
        method: "goal.mark",
        parameters: {
          commandId: "command_1",
          evidence: "commit 1a2b3c4",
          expectedRevision: "1",
          line: 1,
          sessionId: "session_1",
        },
      },
    ].forEach((value) => {
      expect(
        "parameters" in value
          ? localNodeRequestPayloadSchema.safeParse(value).success
          : localNodeSuccessResultSchema.safeParse(value).success,
      ).toBe(true);
    });
  });

  it("journals the line of a mark and the state of a transition, and nothing else", () => {
    const accepts = acceptsChange;
    const base = {
      digest: DIGEST,
      previousRevision: "1",
      revision: "2",
      sessionId: "session_1",
    };
    expect(accepts({ ...base, change: "marked", line: 1 })).toBe(true);
    expect(accepts({ ...base, change: "transitioned", state: "budget" })).toBe(
      true,
    );
    [
      { ...base, change: "marked" },
      { ...base, change: "marked", line: 1, state: "done" },
      { ...base, change: "transitioned" },
      { ...base, change: "transitioned", line: 1, state: "done" },
      { ...base, change: "updated", line: 1 },
      { ...base, change: "updated", state: "done" },
      { ...base, change: "transitioned", state: "archived" },
    ].forEach((candidate) => {
      expect(accepts(candidate)).toBe(false);
    });
  });
});
