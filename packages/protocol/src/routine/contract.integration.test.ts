import { describe, expect, it } from "vitest";

import {
  MAX_ROUTINE_SHOWN_FIRES,
  routineCreatePreviewParametersSchema,
  routineFireSchema,
  routineRunsParametersSchema,
  routineRunsResultSchema,
  routineSchema,
  routineShowResultSchema,
} from "./contract.js";
import {
  accepts,
  create,
  eventFire,
  eventId,
  eventRoutine,
  nextFireAt,
  routine,
  routineId,
  runs,
  started,
  withoutNext,
} from "./testing/fixtures.js";

describe("routine shapes", () => {
  it("refuses a malformed schedule or template", () => {
    const schedules = [
      { expression: "* * * *", timezone: "UTC" },
      { expression: "* * * * * *", timezone: "UTC" },
      { expression: "*/15 * * * *\n", timezone: "UTC" },
      { expression: "*/15  * * * *", timezone: "UTC" },
      { expression: "*/15 * * * *", timezone: "Europe/../Paris" },
      { expression: "*/15 * * * *", timezone: "" },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        schedules.map((schedule) => ({ ...create, schedule })),
      ),
    ).toEqual(schedules.map(() => false));
    const templates = [
      { projectId: "project_01", prompt: "x" },
      {
        executor: "codex-cli",
        model: "gpt-5",
        projectId: "project_01",
        prompt: "x",
      },
      { ...create.template, prompt: "" },
      { ...create.template, extra: true },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        templates.map((template) => ({ ...create, template })),
      ),
    ).toEqual(templates.map(() => false));
    expect(
      routineCreatePreviewParametersSchema.safeParse({
        ...create,
        template: {
          executor: "codex-cli",
          projectId: "project_01",
          prompt: "x",
        },
      }).success,
    ).toBe(true);
  });

  it("routes a template through an Agent alone or through an executor or Connection", () => {
    const agent = {
      agentId: `agent_${"c".repeat(32)}`,
      projectId: "project_01",
      prompt: "Triage the open issues.",
    };
    const templates = [
      agent,
      { ...agent, connectionId: "connection_01" },
      { ...agent, executor: "codex-cli" },
      { ...agent, model: "gpt-5" },
      { ...agent, agentId: "agent_01" },
      { projectId: "project_01", prompt: "Triage the open issues." },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        templates.map((template) => ({ ...create, template })),
      ),
    ).toEqual([true, false, false, false, false, false]);
    expect(
      routineSchema.safeParse({ ...routine, template: agent }).success,
    ).toBe(true);
  });

  it("fails a fire for a disabled Agent with its own reason", () => {
    const { sessionId: _s, turnId: _t, turnState: _ts, ...bare } = started;
    expect(
      routineFireSchema.safeParse({
        ...bare,
        outcome: "failed",
        reason: "agent_disabled",
      }).success,
    ).toBe(true);
  });

  it("continues an Agent's home Session only for an Agent, and treats an absent mode as new", () => {
    const agent = {
      agentId: `agent_${"c".repeat(32)}`,
      projectId: "project_01",
      prompt: "Triage the open issues.",
    };
    const templates = [
      { ...agent, mode: "continue" },
      { ...agent, mode: "new" },
      agent,
      { ...create.template, mode: "continue" },
      { ...create.template, mode: "new" },
      {
        executor: "codex-cli",
        mode: "continue",
        projectId: "project_01",
        prompt: "x",
      },
      { ...agent, mode: "resume" },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        templates.map((template) => ({ ...create, template })),
      ),
    ).toEqual([true, true, true, false, true, false, false]);
    expect(
      routineSchema.safeParse({
        ...routine,
        template: { ...agent, mode: "continue" },
      }).success,
    ).toBe(true);
  });

  it("targets an exact Session only to continue it, with or without an Agent and with no other route", () => {
    const targeted = {
      mode: "continue",
      projectId: "project_01",
      prompt: "Check in.",
      sessionId: "session_target",
    };
    const templates = [
      targeted,
      { ...targeted, agentId: `agent_${"c".repeat(32)}` },
      { ...targeted, mode: "new" },
      { ...targeted, executor: "codex-cli" },
      { ...targeted, connectionId: "connection_01" },
      { ...targeted, model: "gpt-5" },
      { ...targeted, sessionId: "" },
      { ...targeted, sessionId: "all sessions" },
      { mode: "continue", projectId: "project_01", prompt: "Check in." },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        templates.map((template) => ({ ...create, template })),
      ),
    ).toEqual([true, true, false, false, false, false, false, false, false]);
    expect(
      routineSchema.safeParse({ ...routine, template: targeted }).success,
    ).toBe(true);
  });

  it("fails a fire whose home Session is unavailable with its own reason", () => {
    const { sessionId: _s, turnId: _t, turnState: _ts, ...bare } = started;
    expect(
      routineFireSchema.safeParse({
        ...bare,
        outcome: "failed",
        reason: "home_session_unavailable",
      }).success,
    ).toBe(true);
  });

  it("holds a next fire exactly while a routine is active", () => {
    expect(
      accepts(routineSchema, [
        routine,
        { ...withoutNext, state: "paused" },
        { ...withoutNext, state: "disabled" },
        withoutNext,
        { ...routine, state: "paused" },
        { ...routine, updatedAt: "2026-09-30T00:00:00.000Z" },
      ]),
    ).toEqual([true, true, true, false, false, false]);
  });

  it("gives an event routine no next fire, in any state", () => {
    expect(
      accepts(routineSchema, [
        eventRoutine,
        { ...eventRoutine, state: "paused" },
        { ...eventRoutine, state: "disabled" },
      ]),
    ).toEqual([true, true, true]);
    expect(
      accepts(routineSchema, [
        { ...eventRoutine, nextFireAt },
        { ...eventRoutine, nextFireAt, state: "paused" },
      ]),
    ).toEqual([false, false]);
  });

  it("ties each event fire to the event it consumed", () => {
    const { sessionId: _s, turnId: _t, turnState: _ts, ...bare } = eventFire;
    expect(
      accepts(routineFireSchema, [
        eventFire,
        { ...eventFire, missed: 3 },
        { ...bare, outcome: "skipped", reason: "overlap" },
        { ...bare, outcome: "failed", reason: "launch_failed" },
        { ...bare, outcome: "launching" },
      ]),
    ).toEqual([true, true, true, true, true]);
    const { eventId: _e, ...withoutEvent } = eventFire;
    expect(
      accepts(routineFireSchema, [
        withoutEvent,
        { ...started, eventId },
        { ...started, eventId, triggerKind: "manual" },
        { ...eventFire, eventId: "event_01" },
        { ...eventFire, eventId: "fire_01" },
        { ...eventFire, missed: 0 },
      ]),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("ties each fire outcome to its reason, Session and turn", () => {
    const { sessionId: _s, turnId: _t, turnState: _ts, ...bare } = started;
    expect(
      accepts(routineFireSchema, [
        started,
        { ...bare, outcome: "launching" },
        { ...bare, outcome: "skipped", reason: "overlap" },
        { ...bare, outcome: "failed", reason: "held", sessionId: "session_01" },
        {
          ...bare,
          missed: 2,
          outcome: "failed",
          reason: "connection_disabled",
        },
      ]),
    ).toEqual([true, true, true, true, true]);
    expect(
      accepts(routineFireSchema, [
        bare,
        { ...started, reason: "held" },
        { ...bare, outcome: "skipped" },
        { ...bare, outcome: "skipped", reason: "held" },
        { ...bare, outcome: "failed" },
        { ...bare, outcome: "failed", reason: "overlap" },
        { ...bare, outcome: "launching", turnId: "turn_01" },
        { ...started, missed: 0 },
        { ...started, triggerKind: "scheduled" },
        { ...started, missed: 1, triggerKind: "manual" },
      ]),
    ).toEqual(Array.from({ length: 10 }, () => false));
  });

  it("carries why the first turn failed, as `turn show` does", () => {
    const failedTurn = {
      ...started,
      failure: { code: "runtime_failed", message: "The executor exited." },
      failureReason: "runtime_failed",
      turnState: "failed",
    };
    expect(
      accepts(routineFireSchema, [
        failedTurn,
        { ...started, failureReason: "runtime_exited" },
      ]),
    ).toEqual([true, true]);
    expect(
      accepts(routineFireSchema, [
        { ...failedTurn, failureReason: "other" },
        { ...failedTurn, failure: { code: "Runtime Failed", message: "x" } },
        { ...failedTurn, failure: { code: "runtime_failed", message: "" } },
      ]),
    ).toEqual([false, false, false]);
  });

  it("caps the fires `show` returns", () => {
    const fires = Array.from(
      { length: MAX_ROUTINE_SHOWN_FIRES + 1 },
      () => started,
    );
    expect(
      routineShowResultSchema.safeParse({
        fires,
        method: "routine.show",
        routine,
      }).success,
    ).toBe(false);
  });
});

describe("routine runs", () => {
  it("lists the runs of one routine or of every routine, bounded and paged", () => {
    expect(
      accepts(routineRunsParametersSchema, [
        { limit: 20 },
        { limit: 1, routineId },
        { afterCursor: "cursor_01", limit: 100, routineId },
      ]),
    ).toEqual([true, true, true]);
    expect(
      accepts(routineRunsParametersSchema, [
        {},
        { limit: 0 },
        { limit: 101 },
        { limit: 1.5 },
        { limit: 20, routineId: "routine_x" },
        { limit: 20, state: "active" },
        { limit: 20, projectId: "project_01" },
      ]),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it("returns fires newest first with their trigger, status, time and Session link", () => {
    expect(routineRunsResultSchema.safeParse(runs).success).toBe(true);
    expect(
      routineRunsResultSchema.safeParse({ items: [], method: "routine.runs" })
        .success,
    ).toBe(true);
    expect(
      accepts(routineRunsResultSchema, [
        { ...runs, method: "routine.show" },
        { ...runs, items: [{ ...started, triggerKind: "scheduled" }] },
        { ...runs, items: [{ ...eventFire, eventId: undefined }] },
        {
          ...runs,
          items: Array.from({ length: 101 }, () => started),
        },
        { ...runs, fires: runs.items },
      ]),
    ).toEqual([false, false, false, false, false]);
  });
});
