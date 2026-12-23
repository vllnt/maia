import { describe, expect, it } from "vitest";

import {
  boardActorSchema,
  boardHeldTaskSchema,
  boardTaskActivitySchema,
  boardTaskSchema,
  boardTaskSummarySchema,
  MAX_BOARD_TASK_TITLE_LENGTH,
} from "../index.js";

import {
  accepts,
  at,
  claim,
  claimed,
  later,
  person,
  task,
  token,
} from "./testing/task-fixture.js";

describe("board task records", () => {
  it("reads a ready task, a claimed one and a summary", () => {
    expect(boardTaskSchema.parse(task)).toEqual(task);
    expect(boardTaskSchema.parse(claimed)).toEqual(claimed);
    const { text: _text, ...summary } = task;
    expect(boardTaskSummarySchema.parse(summary)).toEqual(summary);
  });

  it("holds a claim exactly on a claimed board task, never on a ledger task", () => {
    expect(accepts(boardTaskSchema, { ...task, claim })).toBe(false);
    expect(accepts(boardTaskSchema, { ...claimed, claim: undefined })).toBe(
      false,
    );
    expect(
      accepts(boardTaskSchema, {
        ...task,
        ownedBy: "run-ledger",
        state: "claimed",
      }),
    ).toBe(true);
    expect(
      accepts(boardTaskSchema, { ...claimed, ownedBy: "run-ledger" }),
    ).toBe(false);
  });

  it("keeps a task for an Agent or a person, never both", () => {
    const { text: _text, ...summary } = task;
    const agent = { assignee: `agent_${"a".repeat(32)}` } as const;
    const human = { personAssignee: "actor_person_02" } as const;
    (
      [
        [boardTaskSchema, task],
        [boardTaskSummarySchema, summary],
      ] as const
    ).forEach(([schema, base]) => {
      expect(accepts(schema, { ...base, ...agent })).toBe(true);
      expect(accepts(schema, { ...base, ...human })).toBe(true);
      expect(accepts(schema, { ...base, ...agent, ...human })).toBe(false);
    });
  });

  it("keeps a result on a completed task and a reason on a failed one", () => {
    expect(
      accepts(boardTaskSchema, {
        ...task,
        result: "Done.",
        state: "completed",
      }),
    ).toBe(true);
    expect(accepts(boardTaskSchema, { ...task, result: "Done." })).toBe(false);
    expect(
      accepts(boardTaskSchema, { ...task, reason: "Broke.", state: "failed" }),
    ).toBe(true);
    expect(
      accepts(boardTaskSchema, {
        ...task,
        reason: "Broke.",
        state: "completed",
      }),
    ).toBe(false);
  });

  it("names an agent acting for a principal with or without its Session", () => {
    expect(accepts(boardActorSchema, claim.claimant)).toBe(true);
    const { sessionId: _sessionId, ...named } = claim.claimant;
    expect(accepts(boardActorSchema, named)).toBe(true);
  });

  it("reads triage, review, a priority and a person, and holds a claim in review", () => {
    expect(
      accepts(boardTaskSchema, {
        ...task,
        personAssignee: "actor_person_02",
        priority: "urgent",
        state: "triage",
      }),
    ).toBe(true);
    expect(accepts(boardTaskSchema, { ...claimed, state: "in_review" })).toBe(
      true,
    );
    [
      { ...task, priority: "none" },
      { ...task, priority: undefined },
      { ...task, state: "review" },
      { ...task, claim, state: "triage" },
      { ...claimed, claim: undefined, state: "in_review" },
    ].forEach((value) => {
      expect(accepts(boardTaskSchema, value)).toBe(false);
    });
  });

  it("binds a claim to a lease, or to its Session with no lease", () => {
    const { leaseExpiresAt: _lease, ...unleased } = claim;
    expect(
      accepts(boardTaskSchema, {
        ...claimed,
        claim: { ...unleased, binding: "session" },
      }),
    ).toBe(true);
    [
      { ...claim, binding: "session" },
      unleased,
      { ...claim, binding: "timer" },
    ].forEach((value) => {
      expect(accepts(boardTaskSchema, { ...claimed, claim: value })).toBe(
        false,
      );
    });
  });

  it("records activity by a person, an Agent, a Session or a synced account, from Maia, the Node or a sync", () => {
    const entry = {
      actor: person,
      at,
      kind: "created",
      origin: "maia",
      revision: "1",
    } as const;
    [
      entry,
      {
        ...entry,
        actor: claim.claimant,
        kind: "session.ended",
        origin: "node",
      },
      {
        ...entry,
        actor: { kind: "external", login: "octo-cat", provider: "github" },
        fields: ["text"],
        kind: "updated",
        origin: "sync",
      },
    ].forEach((value) => {
      expect(accepts(boardTaskActivitySchema, value)).toBe(true);
    });
    [
      { ...entry, origin: "client" },
      { ...entry, kind: "edited" },
      { ...entry, fields: [] },
      { ...entry, fields: ["title"] },
      {
        ...entry,
        actor: { kind: "external", login: "-octo", provider: "github" },
      },
      {
        ...entry,
        actor: { kind: "external", login: "octo", provider: "mail" },
      },
      { ...entry, actor: { kind: "external", login: "octo" } },
    ].forEach((value) => {
      expect(accepts(boardTaskActivitySchema, value)).toBe(false);
    });
  });
});

describe("board held tasks", () => {
  const held = {
    claimedAt: at,
    id: "task_01",
    leaseExpiresAt: later,
    state: "claimed",
    title: "Fix the login.",
  } as const;

  it("names a live claim by id, title, state and lease, and nothing else", () => {
    expect(boardHeldTaskSchema.parse(held)).toEqual(held);
    const { leaseExpiresAt: _lease, ...sessionBound } = held;
    expect(boardHeldTaskSchema.parse(sessionBound)).toEqual(sessionBound);
    [
      { ...held, state: "ready" },
      { ...held, title: "" },
      { ...held, title: "t".repeat(MAX_BOARD_TASK_TITLE_LENGTH + 1) },
      { ...held, claimToken: token },
      { ...held, leaseExpiresAt: "soon" },
    ].forEach((value) => {
      expect(accepts(boardHeldTaskSchema, value)).toBe(false);
    });
  });
});
