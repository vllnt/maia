import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { findEventKind } from "../event/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  MAX_ROUTINE_INTERVAL_MINUTES,
  MAX_ROUTINE_SHOWN_FIRES,
  ROUTINE_ERROR_CODES,
  routineCreateConfirmParametersSchema,
  routineCreateConfirmResultSchema,
  routineCreatePreviewParametersSchema,
  routineCreatePreviewResultSchema,
  routineCronScheduleSchema,
  routineDisableConfirmParametersSchema,
  routineDisableConfirmResultSchema,
  routineDisablePreviewParametersSchema,
  routineDisablePreviewResultSchema,
  routineEventScheduleSchema,
  routineFireSchema,
  routineIntervalScheduleSchema,
  routineListParametersSchema,
  routineListResultSchema,
  routineMoveConfirmParametersSchema,
  routineMoveConfirmResultSchema,
  routineMovePreviewParametersSchema,
  routineMovePreviewResultSchema,
  routineOnceScheduleSchema,
  routinePauseResultSchema,
  routineResumeResultSchema,
  routineRunConfirmParametersSchema,
  routineRunConfirmResultSchema,
  routineRunPreviewResultSchema,
  routineRunsParametersSchema,
  routineRunsResultSchema,
  routineScheduleSchema,
  routineSchema,
  routineShowResultSchema,
  routineTransitionParametersSchema,
  routineTriggerCreateConfirmParametersSchema,
  routineTriggerCreateConfirmResultSchema,
  routineTriggerCreatePreviewParametersSchema,
  routineTriggerCreatePreviewResultSchema,
  routineTriggerDisableParametersSchema,
  routineTriggerDisableResultSchema,
  routineTriggerListResultSchema,
  routineTriggerSchema,
  routineUpdateConfirmParametersSchema,
  routineUpdateConfirmResultSchema,
  routineUpdatePreviewParametersSchema,
  routineUpdatePreviewResultSchema,
} from "./contract.js";
import { ROUTINE_FEATURE } from "./feature.js";
import { routineTriggerPath } from "./policy.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const create = {
  commandId: "command_01",
  name: "Nightly triage",
  schedule: { expression: "*/15 * * * *", timezone: "Europe/Paris" },
  template: {
    connectionId: "connection_01",
    model: "gpt-5",
    projectId: "project_01",
    prompt: "Triage the open issues.",
  },
} as const;
const routine = {
  confirmedBy: "user_01",
  createdAt: at,
  id: routineId,
  name: create.name,
  nextFireAt: "2026-10-01T00:15:00.000Z",
  revision: "1",
  schedule: create.schedule,
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: create.template,
  updatedAt: at,
} as const;
const { nextFireAt, ...withoutNext } = routine;
const eventSchedule = { event: "session.status.changed" } as const;
const eventRoutine = { ...withoutNext, schedule: eventSchedule } as const;
const eventId = "event_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const receipt = (method: string, revision = "1") =>
  ({
    actorId: "user_01",
    aggregateRevision: revision,
    commandId: create.commandId,
    createdAt: at,
    eventCursor: "1",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: routineId, type: "routine" },
    updatedAt: at,
  }) as const;
const started = {
  id: `fire_${"c".repeat(32)}`,
  outcome: "started",
  recordedAt: at,
  routineId,
  scheduledAt: at,
  sessionId: "session_01",
  triggerKind: "cron",
  turnId: "turn_01",
  turnState: "running",
} as const;
const eventFire = {
  ...started,
  eventId,
  triggerKind: "event",
} as const;
const fireId = `fire_${"e".repeat(32)}`;
const ran = {
  delivery: "new",
  fire: {
    id: fireId,
    outcome: "launching",
    recordedAt: at,
    routineId,
    scheduledAt: at,
    triggerKind: "manual",
  },
  method: "routine.run.confirm",
  receipt: {
    ...receipt("routine.run.confirm"),
    target: { id: fireId, type: "routine_fire" },
  },
} as const;
const preview = {
  ...create,
  actorId: "user_01",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "routine.create.preview",
  nextFires: ["2026-10-01T00:15:00.000Z", "2026-10-01T00:30:00.000Z"],
  proof,
  routineId,
} as const;
const confirmed = {
  actorId: "user_01",
  commandId: create.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "routine.create.confirm",
  receipt: receipt("routine.create.confirm"),
  routine,
} as const;
const disablePreview = {
  actorId: "user_01",
  commandId: "command_02",
  expectedRevision: "1",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "routine.disable.preview",
  name: create.name,
  proof,
  routineId,
} as const;
const runs = {
  items: [eventFire, started],
  method: "routine.runs",
  nextCursor: "cursor_01",
} as const;
const paused = {
  delivery: "new",
  method: "routine.pause",
  receipt: receipt("routine.pause", "2"),
  routine: { ...withoutNext, revision: "2", state: "paused" },
} as const;

const accepts = (
  schema: { readonly safeParse: (input: unknown) => { success: boolean } },
  inputs: readonly unknown[],
) => inputs.map((input) => schema.safeParse(input).success);

describe("routine shapes", () => {
  it("accepts the create, transition, list and show parameters and results", () => {
    expect(routineCreatePreviewParametersSchema.safeParse(create).success).toBe(
      true,
    );
    expect(
      routineCreateConfirmParametersSchema.safeParse({
        ...create,
        inputDigest: digest,
        proof,
      }).success,
    ).toBe(true);
    expect(routineCreatePreviewResultSchema.safeParse(preview).success).toBe(
      true,
    );
    expect(routineCreateConfirmResultSchema.safeParse(confirmed).success).toBe(
      true,
    );
    expect(
      routineTransitionParametersSchema.safeParse({
        commandId: "command_02",
        expectedRevision: "1",
        routineId,
      }).success,
    ).toBe(true);
    expect(
      routineDisablePreviewParametersSchema.safeParse({
        commandId: "command_02",
        expectedRevision: "1",
        routineId,
      }).success,
    ).toBe(true);
    expect(
      routineDisableConfirmParametersSchema.safeParse({
        commandId: "command_02",
        expectedRevision: "1",
        inputDigest: digest,
        proof,
        routineId,
      }).success,
    ).toBe(true);
    expect(
      routineDisablePreviewResultSchema.safeParse(disablePreview).success,
    ).toBe(true);
    expect(
      routineListParametersSchema.safeParse({ limit: 20, state: "active" })
        .success,
    ).toBe(true);
    expect(
      routineListResultSchema.safeParse({
        items: [routine],
        method: "routine.list",
      }).success,
    ).toBe(true);
    expect(
      routineShowResultSchema.safeParse({
        fires: [started],
        method: "routine.show",
        routine,
      }).success,
    ).toBe(true);
  });

  it("creates a routine paused only on a boolean the preview and confirmation repeat", () => {
    const confirmation = { inputDigest: digest, proof };
    expect(
      accepts(routineCreatePreviewParametersSchema, [
        { ...create, paused: true },
        { ...create, paused: false },
        { ...create, paused: "true" },
        { ...create, paused: 1 },
      ]),
    ).toEqual([true, true, false, false]);
    expect(
      accepts(routineCreateConfirmParametersSchema, [
        { ...create, ...confirmation, paused: true },
        { ...create, ...confirmation, paused: "true" },
      ]),
    ).toEqual([true, false]);
    expect(
      routineCreatePreviewResultSchema.safeParse({ ...preview, paused: true })
        .success,
    ).toBe(true);
  });

  it("schedules a routine on a cron expression or on a registered-shape event kind", () => {
    expect(
      accepts(routineScheduleSchema, [
        create.schedule,
        eventSchedule,
        { event: "node.started" },
      ]),
    ).toEqual([true, true, true]);
    expect(routineCronScheduleSchema.safeParse(create.schedule).success).toBe(
      true,
    );
    expect(routineEventScheduleSchema.safeParse(eventSchedule).success).toBe(
      true,
    );
    expect(accepts(routineCronScheduleSchema, [eventSchedule, {}])).toEqual([
      false,
      false,
    ]);
    expect(accepts(routineEventScheduleSchema, [create.schedule, {}])).toEqual([
      false,
      false,
    ]);
    expect(
      accepts(routineCreatePreviewParametersSchema, [
        { ...create, schedule: eventSchedule },
        { ...create, paused: true, schedule: eventSchedule },
      ]),
    ).toEqual([true, true]);
  });

  it("refuses an unknown schedule shape or a malformed event kind", () => {
    const schedules = [
      {},
      { event: "" },
      { event: "session" },
      { event: "Session.Status.Changed" },
      { event: "session.status.changed\n" },
      { event: "a.b.c.d.e.f" },
      { event: 1 },
      { event: "x".repeat(129) },
      { ...eventSchedule, timezone: "UTC" },
      { ...eventSchedule, expression: "*/15 * * * *" },
      { ...eventSchedule, extra: true },
      { ...create.schedule, event: "session.status.changed" },
      { cron: "*/15 * * * *", timezone: "UTC" },
    ];
    expect(
      accepts(
        routineCreatePreviewParametersSchema,
        schedules.map((schedule) => ({ ...create, schedule })),
      ),
    ).toEqual(schedules.map(() => false));
    expect(
      accepts(
        routineCreateConfirmParametersSchema,
        schedules.map((schedule) => ({
          ...create,
          inputDigest: digest,
          proof,
          schedule,
        })),
      ),
    ).toEqual(schedules.map(() => false));
  });

  describe("once and interval schedules", () => {
    const once = { at: "2026-12-01T09:00:00.000Z" } as const;
    const interval = {
      everyMinutes: 90,
      startsAt: "2026-12-01T09:00:00.000Z",
    } as const;
    const confirmation = { inputDigest: digest, proof };
    const onceRoutine = { ...routine, schedule: once } as const;
    const intervalRoutine = { ...routine, schedule: interval } as const;
    const { nextFireAt: _once, ...onceIdle } = onceRoutine;
    const { nextFireAt: _interval, ...intervalIdle } = intervalRoutine;

    it("schedules a routine at one instant or on an interval from a start", () => {
      expect(
        accepts(routineScheduleSchema, [create.schedule, once, interval]),
      ).toEqual([true, true, true]);
      expect(accepts(routineOnceScheduleSchema, [once, interval, {}])).toEqual([
        true,
        false,
        false,
      ]);
      expect(
        accepts(routineIntervalScheduleSchema, [interval, once, {}]),
      ).toEqual([true, false, false]);
      expect(
        accepts(routineCreatePreviewParametersSchema, [
          { ...create, schedule: once },
          { ...create, paused: true, schedule: interval },
        ]),
      ).toEqual([true, true]);
      expect(
        accepts(routineCreateConfirmParametersSchema, [
          { ...create, ...confirmation, schedule: once },
          { ...create, ...confirmation, schedule: interval },
        ]),
      ).toEqual([true, true]);
    });

    it("bounds the interval and takes an instant only to the millisecond in UTC", () => {
      expect(MAX_ROUTINE_INTERVAL_MINUTES).toBe(366 * 24 * 60);
      const shapes = [
        { ...interval, everyMinutes: 0 },
        { ...interval, everyMinutes: -15 },
        { ...interval, everyMinutes: 1.5 },
        { ...interval, everyMinutes: MAX_ROUTINE_INTERVAL_MINUTES + 1 },
        { ...interval, everyMinutes: "90" },
        { everyMinutes: 90 },
        { startsAt: interval.startsAt },
        { ...interval, timezone: "UTC" },
        { ...interval, at: once.at },
        { ...once, startsAt: interval.startsAt },
        { ...once, timezone: "UTC" },
        { at: "2026-12-01T09:00:00Z" },
        { at: "2026-12-01T09:00:00.1Z" },
        { at: "2026-12-01T09:00:00.000+01:00" },
        { at: "2026-12-01 09:00:00.000Z" },
        { at: "2026-02-30T09:00:00.000Z" },
        { at: 1_764_579_600_000 },
        { ...interval, startsAt: "2026-12-01T09:00:00Z" },
        { ...interval, startsAt: "soon" },
      ];
      expect(
        accepts(
          routineCreatePreviewParametersSchema,
          shapes.map((schedule) => ({ ...create, schedule })),
        ),
      ).toEqual(shapes.map(() => false));
      expect(
        accepts(routineIntervalScheduleSchema, [
          { ...interval, everyMinutes: 1 },
          { ...interval, everyMinutes: MAX_ROUTINE_INTERVAL_MINUTES },
        ]),
      ).toEqual([true, true]);
    });

    it("holds a next fire while a once or interval routine is active, and none after", () => {
      expect(
        accepts(routineSchema, [
          onceRoutine,
          intervalRoutine,
          { ...onceIdle, state: "disabled" },
          { ...intervalIdle, state: "paused" },
        ]),
      ).toEqual([true, true, true, true]);
      expect(
        accepts(routineSchema, [
          onceIdle,
          intervalIdle,
          { ...onceRoutine, state: "disabled" },
        ]),
      ).toEqual([false, false, false]);
    });

    it("previews the next fires of a once or interval schedule", () => {
      expect(
        accepts(routineCreatePreviewResultSchema, [
          { ...preview, nextFires: [once.at], schedule: once },
          {
            ...preview,
            nextFires: [
              interval.startsAt,
              "2026-12-01T10:30:00.000Z",
              "2026-12-01T12:00:00.000Z",
            ],
            schedule: interval,
          },
        ]),
      ).toEqual([true, true]);
      expect(
        accepts(routineCreatePreviewResultSchema, [
          { ...preview, nextFires: [], schedule: once },
          { ...preview, nextFires: [], schedule: interval },
          { ...preview, nextFires: [once.at], schedule: eventSchedule },
        ]),
      ).toEqual([false, false, false]);
    });
  });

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

describe("routine results and receipts", () => {
  it("binds a preview to its lifetime and a result to its receipt", () => {
    expect(
      accepts(routineCreatePreviewResultSchema, [
        { ...preview, expiresAt: at },
        { ...preview, nextFires: [] },
        { ...preview, nextFires: Array.from({ length: 4 }, () => at) },
        confirmed,
      ]),
    ).toEqual([false, false, false, false]);
    expect(
      accepts(routineCreateConfirmResultSchema, [
        { ...confirmed, routine: { ...routine, revision: "2" } },
        { ...confirmed, receipt: receipt("routine.pause") },
        {
          ...confirmed,
          receipt: {
            ...receipt("routine.create.confirm"),
            target: { id: routineId, type: "session" },
          },
        },
        {
          ...confirmed,
          receipt: {
            ...receipt("routine.create.confirm"),
            target: { id: `routine_${"d".repeat(32)}`, type: "routine" },
          },
        },
      ]),
    ).toEqual([false, false, false, false]);
  });

  it("previews no fires for an event schedule and one to three for a cron schedule", () => {
    const eventPreview = {
      ...preview,
      nextFires: [],
      schedule: eventSchedule,
    };
    expect(
      routineCreatePreviewResultSchema.safeParse(eventPreview).success,
    ).toBe(true);
    expect(
      accepts(routineCreatePreviewResultSchema, [
        { ...eventPreview, nextFires: [at] },
        { ...preview, nextFires: [] },
        { ...preview, nextFires: [at, at, at] },
        { ...preview, nextFires: [at, at, at, at] },
      ]),
    ).toEqual([false, false, true, false]);
  });

  it("binds a disable preview to its lifetime and to the routine it names", () => {
    expect(
      accepts(routineDisablePreviewResultSchema, [
        { ...disablePreview, expiresAt: at },
        { ...disablePreview, proof: "short" },
        { ...disablePreview, routineId: "routine_x" },
        { ...disablePreview, name: undefined },
        { ...disablePreview, method: "routine.disable.confirm" },
      ]),
    ).toEqual([false, false, false, false, false]);
    expect(
      routineDisableConfirmParametersSchema.safeParse({
        commandId: "command_02",
        expectedRevision: "1",
        routineId,
      }).success,
    ).toBe(false);
  });

  it("previews a manual run and binds its confirmation to the launching fire and receipt", () => {
    const runPreview = { ...disablePreview, method: "routine.run.preview" };
    expect(routineRunPreviewResultSchema.safeParse(runPreview).success).toBe(
      true,
    );
    expect(
      accepts(routineRunPreviewResultSchema, [
        disablePreview,
        { ...runPreview, expiresAt: at },
        { ...runPreview, name: undefined },
      ]),
    ).toEqual([false, false, false]);
    expect(
      accepts(routineRunConfirmParametersSchema, [
        { commandId: "command_03", expectedRevision: "1", routineId },
        { commandId: "command_03", inputDigest: digest, proof, routineId },
      ]),
    ).toEqual([false, false]);
    expect(routineRunConfirmResultSchema.safeParse(ran).success).toBe(true);
    expect(
      accepts(routineRunConfirmResultSchema, [
        { ...ran, fire: { ...ran.fire, triggerKind: "cron" } },
        { ...ran, fire: { ...started, triggerKind: "manual" } },
        { ...ran, receipt: { ...ran.receipt, method: "routine.pause" } },
        { ...ran, receipt: receipt("routine.run.confirm") },
        {
          ...ran,
          receipt: {
            ...ran.receipt,
            target: { id: `fire_${"f".repeat(32)}`, type: "routine_fire" },
          },
        },
      ]),
    ).toEqual([false, false, false, false, false]);
  });

  it("returns each transition in its own state", () => {
    const resumed = {
      ...paused,
      method: "routine.resume",
      receipt: receipt("routine.resume", "3"),
      routine: { ...routine, revision: "3" },
    };
    const disabled = {
      ...paused,
      method: "routine.disable.confirm",
      receipt: receipt("routine.disable.confirm", "3"),
      routine: { ...withoutNext, revision: "3", state: "disabled" },
    };
    expect(routinePauseResultSchema.safeParse(paused).success).toBe(true);
    expect(routineResumeResultSchema.safeParse(resumed).success).toBe(true);
    expect(routineDisableConfirmResultSchema.safeParse(disabled).success).toBe(
      true,
    );
    expect(routinePauseResultSchema.safeParse(resumed).success).toBe(false);
    expect(
      routineDisableConfirmResultSchema.safeParse({
        ...disabled,
        routine: { ...routine, revision: "3" },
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

describe("routine operations", () => {
  it("reaches the Local Node request and result unions", () => {
    const requests = [
      ["routine.list", { limit: 5 }],
      ["routine.show", { routineId }],
      ["routine.runs", { limit: 5 }],
      ["routine.runs", { limit: 5, routineId }],
      ["routine.create.preview", create],
      ["routine.create.preview", { ...create, schedule: eventSchedule }],
      ["routine.create.confirm", { ...create, inputDigest: digest, proof }],
      ...(["pause", "resume", "disable.preview", "run.preview"] as const).map(
        (verb) =>
          [
            `routine.${verb}`,
            { commandId: "command_02", expectedRevision: "1", routineId },
          ] as const,
      ),
      [
        "routine.disable.confirm",
        {
          commandId: "command_02",
          expectedRevision: "1",
          inputDigest: digest,
          proof,
          routineId,
        },
      ],
      [
        "routine.run.confirm",
        {
          commandId: "command_03",
          expectedRevision: "1",
          inputDigest: digest,
          proof,
          routineId,
        },
      ],
    ] as const;
    expect(
      requests.map(
        ([method, parameters]) =>
          localNodeRequestPayloadSchema.safeParse({ method, parameters })
            .success,
      ),
    ).toEqual(requests.map(() => true));
    expect(localNodeSuccessResultSchema.safeParse(runs).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(preview).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(confirmed).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(paused).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(ran).success).toBe(true);
  });

  it("is CLI-first: reads reach the coordinator, mutations stay human-only", () => {
    expect(
      ROUTINE_FEATURE.operations.map(({ method, policy, projections }) => [
        method,
        policy.risk,
        policy.revisionGuard,
        policy.ownReceipt,
        projections.cli,
        projections.coordinator !== false,
        agentExposureOf(method).access,
      ]),
    ).toEqual([
      ["routine.list", "read", false, false, true, true, "unsupported"],
      ["routine.show", "read", false, false, true, true, "unsupported"],
      ["routine.runs", "read", false, false, true, true, "unsupported"],
      [
        "routine.create.preview",
        "reversible",
        false,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.create.confirm",
        "consequential",
        false,
        true,
        true,
        false,
        "human-only",
      ],
      ["routine.pause", "reversible", true, true, true, false, "human-only"],
      ["routine.resume", "reversible", true, true, true, false, "human-only"],
      [
        "routine.disable.preview",
        "reversible",
        true,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.disable.confirm",
        "consequential",
        true,
        true,
        true,
        false,
        "human-only",
      ],
      [
        "routine.run.preview",
        "reversible",
        true,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.run.confirm",
        "consequential",
        true,
        true,
        true,
        false,
        "human-only",
      ],
      ...(["update", "move"] as const).flatMap((verb) => [
        [
          `routine.${verb}.preview`,
          "reversible",
          true,
          false,
          true,
          false,
          "human-only",
        ],
        [
          `routine.${verb}.confirm`,
          "consequential",
          true,
          true,
          true,
          false,
          "human-only",
        ],
      ]),
      [
        "routine.trigger.list",
        "read",
        false,
        false,
        true,
        false,
        "unsupported",
      ],
      [
        "routine.trigger.create.preview",
        "reversible",
        false,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.trigger.create.confirm",
        "consequential",
        false,
        true,
        true,
        false,
        "human-only",
      ],
      [
        "routine.trigger.disable",
        "reversible",
        true,
        true,
        true,
        false,
        "human-only",
      ],
    ]);
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter((method) =>
        method.startsWith("routine."),
      ),
    ).toEqual(["routine.list", "routine.show", "routine.runs"]);
    expect(ROUTINE_FEATURE.operations[3].policy.confirmation).toBe("none");
    expect(
      ROUTINE_FEATURE.operations
        .filter(({ policy }) => policy.confirmation !== "none")
        .map(({ method }) => method),
    ).toEqual([
      "routine.create.confirm",
      "routine.disable.confirm",
      "routine.run.confirm",
      "routine.update.confirm",
      "routine.move.confirm",
      "routine.trigger.create.confirm",
    ]);
  });

  it("names the SDK operation and the unknown-event refusal", () => {
    expect(
      ROUTINE_FEATURE.operations.find(({ method }) => method === "routine.runs")
        ?.sdk,
    ).toEqual({ client: "local-node", operation: "listRoutineRuns" });
    expect(ROUTINE_ERROR_CODES).toContain("routine_event_unknown");
  });

  it("filters receipts on the mutations only", () => {
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.confirm",
        "routine.disable.confirm",
        "routine.move.confirm",
        "routine.pause",
        "routine.resume",
        "routine.run.confirm",
        "routine.update.confirm",
      ]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.preview",
        "routine.disable.preview",
        "routine.move.preview",
        "routine.update.preview",
        "routine.list",
        "routine.run.preview",
        "routine.runs",
        "routine.show",
      ]),
    );
  });
});

describe("routine update and move", () => {
  const target = { commandId: "command_04", expectedRevision: "1", routineId };
  const bound = { inputDigest: digest, proof };
  const lifetime = {
    actorId: "user_01",
    expiresAt: "2026-10-01T00:02:00.000Z",
    issuedAt: at,
    ...bound,
  };
  const hourly = { expression: "0 * * * *", timezone: "UTC" } as const;
  const nextAgent = `agent_${"2".repeat(32)}`;
  const agentChange = { after: nextAgent, before: `agent_${"1".repeat(32)}` };
  const updatePreview = {
    ...target,
    ...lifetime,
    changes: {
      prompt: { after: "Triage twice.", before: create.template.prompt },
      schedule: {
        after: hourly,
        before: create.schedule,
        nextFireAt: "2026-10-01T01:00:00.000Z",
      },
    },
    method: "routine.update.preview",
    name: create.name,
    prompt: "Triage twice.",
    schedule: hourly,
  } as const;
  const updated = {
    changed: ["prompt", "schedule"],
    delivery: "new",
    method: "routine.update.confirm",
    receipt: receipt("routine.update.confirm", "2"),
    routine: { ...routine, revision: "2", schedule: hourly },
  } as const;
  const movePreview = {
    ...target,
    ...lifetime,
    fromProjectId: "project_01",
    method: "routine.move.preview",
    moves: { fires: 3, triggers: 1 },
    name: create.name,
    projectId: "project_02",
  } as const;
  const moved = {
    delivery: "new",
    fromProjectId: "project_01",
    method: "routine.move.confirm",
    receipt: receipt("routine.move.confirm", "2"),
    routine: {
      ...routine,
      revision: "2",
      template: { ...create.template, projectId: "project_02" },
    },
  } as const;

  it("takes an update of a prompt, a schedule or an Agent, and refuses one that names none", () => {
    expect(
      accepts(routineUpdatePreviewParametersSchema, [
        { ...target, prompt: "Triage twice." },
        { ...target, schedule: hourly },
        { ...target, schedule: eventSchedule },
        { ...target, agentId: nextAgent },
        { ...target, agentId: nextAgent, prompt: "Go.", schedule: hourly },
        target,
        { ...target, prompt: "" },
        { ...target, name: "Renamed" },
        { ...target, expectedRevision: "0", prompt: "Go." },
        { ...target, prompt: "Go.", routineId: "routine_all" },
      ]),
    ).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      accepts(routineUpdateConfirmParametersSchema, [
        { ...target, ...bound, prompt: "Triage twice." },
        { ...target, ...bound },
        { ...target, prompt: "Triage twice." },
        { ...target, ...bound, prompt: "Go.", template: create.template },
      ]),
    ).toEqual([true, false, false, false]);
  });

  it("moves a routine's target Session alone or with other fields, and previews it before and after", () => {
    const sessionChange = { after: "session_next", before: "session_target" };
    expect(
      accepts(routineUpdatePreviewParametersSchema, [
        { ...target, sessionId: "session_next" },
        { ...target, prompt: "Go.", sessionId: "session_next" },
        { ...target, sessionId: "" },
      ]),
    ).toEqual([true, true, false]);
    expect(
      accepts(routineUpdatePreviewResultSchema, [
        {
          ...updatePreview,
          changes: { ...updatePreview.changes, sessionId: sessionChange },
          sessionId: "session_next",
        },
        {
          ...updatePreview,
          changes: { ...updatePreview.changes, sessionId: sessionChange },
        },
        { ...updatePreview, sessionId: "session_next" },
      ]),
    ).toEqual([true, false, false]);
  });

  it("previews one before and after for each field an update names, with the next fire of a new schedule", () => {
    const { nextFireAt: armed, ...unarmed } = updatePreview.changes.schedule;
    expect(armed).toBe("2026-10-01T01:00:00.000Z");
    expect(
      accepts(routineUpdatePreviewResultSchema, [
        updatePreview,
        {
          ...updatePreview,
          changes: { ...updatePreview.changes, schedule: unarmed },
        },
        {
          ...updatePreview,
          agentId: nextAgent,
          changes: { ...updatePreview.changes, agentId: agentChange },
        },
        { ...updatePreview, changes: { prompt: updatePreview.changes.prompt } },
        {
          ...updatePreview,
          changes: { ...updatePreview.changes, agentId: agentChange },
        },
        { ...updatePreview, expiresAt: at },
        { ...updatePreview, method: "routine.disable.preview" },
        { ...updatePreview, template: create.template },
      ]),
    ).toEqual([true, true, true, false, false, false, false, false]);
  });

  it("returns an updated routine with the fields it changed and a receipt for that routine and revision", () => {
    expect(
      accepts(routineUpdateConfirmResultSchema, [
        updated,
        { ...updated, delivery: "duplicate" },
        { ...updated, changed: [] },
        { ...updated, changed: ["name"] },
        { ...updated, receipt: receipt("routine.update.confirm", "3") },
        { ...updated, receipt: receipt("routine.pause", "2") },
        { ...updated, prompt: "Triage twice." },
      ]),
    ).toEqual([true, true, false, false, false, false, false]);
    expect(JSON.stringify(updated.receipt)).not.toContain("Triage");
  });

  it("takes a move to one exact Project and previews the Project it leaves and what stays attached", () => {
    expect(
      accepts(routineMovePreviewParametersSchema, [
        { ...target, projectId: "project_02" },
        target,
        { ...target, projectId: "" },
        { ...target, projectId: "project_02", workspaceId: "workspace_01" },
      ]),
    ).toEqual([true, false, false, false]);
    expect(
      accepts(routineMoveConfirmParametersSchema, [
        { ...target, ...bound, projectId: "project_02" },
        { ...target, projectId: "project_02" },
        { ...target, ...bound },
      ]),
    ).toEqual([true, false, false]);
    expect(
      accepts(routineMovePreviewResultSchema, [
        movePreview,
        { ...movePreview, moves: { fires: 0, triggers: 0 } },
        { ...movePreview, projectId: "project_01" },
        { ...movePreview, moves: { fires: -1, triggers: 0 } },
        { ...movePreview, moves: { fires: 0 } },
        { ...movePreview, expiresAt: at },
      ]),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("returns a moved routine in another Project than the one it left, matching its receipt", () => {
    expect(
      accepts(routineMoveConfirmResultSchema, [
        moved,
        { ...moved, fromProjectId: "project_02" },
        { ...moved, receipt: receipt("routine.move.confirm", "1") },
        { ...moved, receipt: receipt("routine.update.confirm", "2") },
        { ...moved, toProjectId: "project_02" },
      ]),
    ).toEqual([true, false, false, false, false]);
  });

  it("reaches the Local Node request and result unions", () => {
    const requests = [
      ["routine.update.preview", { ...target, prompt: "Triage twice." }],
      ["routine.update.confirm", { ...target, ...bound, schedule: hourly }],
      ["routine.move.preview", { ...target, projectId: "project_02" }],
      [
        "routine.move.confirm",
        { ...target, ...bound, projectId: "project_02" },
      ],
    ] as const;
    expect(
      requests.map(
        ([method, parameters]) =>
          localNodeRequestPayloadSchema.safeParse({ method, parameters })
            .success,
      ),
    ).toEqual([true, true, true, true]);
    expect(
      accepts(localNodeRequestPayloadSchema, [
        { method: "routine.update.preview", parameters: target },
        { method: "routine.move.preview", parameters: target },
      ]),
    ).toEqual([false, false]);
    expect(
      accepts(localNodeSuccessResultSchema, [
        updatePreview,
        updated,
        movePreview,
        moved,
      ]),
    ).toEqual([true, true, true, true]);
  });

  it("names the SDK operations and journals an update and a move under their own kinds", () => {
    expect(
      ROUTINE_FEATURE.operations
        .filter(({ method }) => /^routine\.(?:update|move)\./u.test(method))
        .map(({ method, policy, projections, sdk }) => [
          method,
          sdk.operation,
          policy.confirmation,
          policy.receipt,
          projections.paired,
        ]),
    ).toEqual([
      ["routine.update.preview", "previewRoutineUpdate", "none", "none", true],
      [
        "routine.update.confirm",
        "confirmRoutineUpdate",
        "trusted-client-required",
        "required",
        true,
      ],
      ["routine.move.preview", "previewRoutineMove", "none", "none", true],
      [
        "routine.move.confirm",
        "confirmRoutineMove",
        "trusted-client-required",
        "required",
        true,
      ],
    ]);
    expect(
      ["routine.updated", "routine.moved"].map(
        (kind) => findEventKind(kind)?.exposure,
      ),
    ).toEqual(["internal", "internal"]);
  });
});

const triggerId = `trigger_${"d".repeat(32)}`;
const signingSecret = "s".repeat(40);
const triggerCreate = {
  commandId: "command_03",
  filters: [{ equals: "opened", path: "action" }],
  ratePerMinute: 6,
  routineId,
} as const;
const trigger = {
  confirmedBy: "user_01",
  createdAt: at,
  filters: triggerCreate.filters,
  id: triggerId,
  ratePerMinute: 6,
  revision: "1",
  routineId,
  schemaVersion: "maia.routine-trigger/v1",
  state: "active",
  updatedAt: at,
} as const;
const triggerReceipt = (method: string, revision: string) => ({
  ...receipt(method, revision),
  commandId: "command_03",
  target: { id: triggerId, type: "routine_trigger" },
});

describe("routine trigger shapes", () => {
  it("accepts the create, list and disable parameters and results", () => {
    const issued = {
      ...triggerCreate,
      actorId: "user_01",
      expiresAt: "2026-10-01T00:02:00.000Z",
      inputDigest: digest,
      issuedAt: at,
      method: "routine.trigger.create.preview",
      proof,
      triggerId,
    } as const;
    const confirmedTrigger = {
      actorId: "user_01",
      commandId: triggerCreate.commandId,
      delivery: "new",
      inputDigest: digest,
      method: "routine.trigger.create.confirm",
      receipt: triggerReceipt("routine.trigger.create.confirm", "1"),
      trigger,
    } as const;
    const disabled = {
      delivery: "new",
      method: "routine.trigger.disable",
      receipt: triggerReceipt("routine.trigger.disable", "2"),
      trigger: { ...trigger, revision: "2", state: "disabled" },
    } as const;
    expect(
      accepts(routineTriggerCreatePreviewParametersSchema, [triggerCreate]),
    ).toEqual([true]);
    expect(
      accepts(routineTriggerCreateConfirmParametersSchema, [
        { ...triggerCreate, inputDigest: digest, proof, signingSecret },
      ]),
    ).toEqual([true]);
    expect(accepts(routineTriggerCreatePreviewResultSchema, [issued])).toEqual([
      true,
    ]);
    expect(
      accepts(routineTriggerCreateConfirmResultSchema, [confirmedTrigger]),
    ).toEqual([true]);
    expect(
      accepts(routineTriggerDisableParametersSchema, [
        { commandId: "command_04", expectedRevision: "1", triggerId },
      ]),
    ).toEqual([true]);
    expect(accepts(routineTriggerDisableResultSchema, [disabled])).toEqual([
      true,
    ]);
    expect(
      accepts(routineTriggerListResultSchema, [
        { method: "routine.trigger.list", triggers: [trigger] },
      ]),
    ).toEqual([true]);
    expect(
      [
        ["routine.trigger.create.preview", triggerCreate],
        [
          "routine.trigger.create.confirm",
          { ...triggerCreate, inputDigest: digest, proof, signingSecret },
        ],
        ["routine.trigger.list", { routineId }],
        [
          "routine.trigger.disable",
          { commandId: "command_04", expectedRevision: "1", triggerId },
        ],
      ].map(
        ([method, parameters]) =>
          localNodeRequestPayloadSchema.safeParse({ method, parameters })
            .success,
      ),
    ).toEqual([true, true, true, true]);
    expect(
      localNodeSuccessResultSchema.safeParse(confirmedTrigger).success,
    ).toBe(true);
  });

  it("refuses a weak or multi-line secret, a rate outside 1 to 60, a path with an index and a mismatched receipt", () => {
    const confirm = { ...triggerCreate, inputDigest: digest, proof };
    expect(
      accepts(routineTriggerCreateConfirmParametersSchema, [
        { ...confirm, signingSecret: "short" },
        { ...confirm, signingSecret: `${"s".repeat(40)}\n` },
        { ...confirm, signingSecret: `${"s".repeat(20)} ${"s".repeat(20)}` },
        { ...confirm, signingSecret: "s".repeat(257) },
        { ...confirm },
      ]),
    ).toEqual([false, false, false, false, false]);
    expect(
      accepts(routineTriggerCreatePreviewParametersSchema, [
        { ...triggerCreate, ratePerMinute: 0 },
        { ...triggerCreate, ratePerMinute: 61 },
        { ...triggerCreate, ratePerMinute: 1.5 },
        { ...triggerCreate, filters: [{ equals: "x", path: "items[0].id" }] },
        { ...triggerCreate, filters: [{ equals: "x", path: "" }] },
        {
          ...triggerCreate,
          filters: [{ equals: { nested: true }, path: "action" }],
        },
        {
          ...triggerCreate,
          filters: Array.from({ length: 9 }, () => ({
            equals: "x",
            path: "action",
          })),
        },
        { ...triggerCreate, routineId: "routine_short" },
      ]),
    ).toEqual([false, false, false, false, false, false, false, false]);
    expect(
      accepts(routineTriggerSchema, [
        trigger,
        { ...trigger, signingSecret },
        { ...trigger, updatedAt: "2025-01-01T00:00:00.000Z" },
        { ...trigger, state: "paused" },
      ]),
    ).toEqual([true, false, false, false]);
    const otherReceipt = {
      ...triggerReceipt("routine.trigger.disable", "2"),
      target: { id: `trigger_${"e".repeat(32)}`, type: "routine_trigger" },
    };
    expect(
      accepts(routineTriggerDisableResultSchema, [
        {
          delivery: "new",
          method: "routine.trigger.disable",
          receipt: otherReceipt,
          trigger: { ...trigger, revision: "2", state: "disabled" },
        },
        {
          delivery: "new",
          method: "routine.trigger.disable",
          receipt: triggerReceipt("routine.trigger.disable", "2"),
          trigger: { ...trigger, revision: "2", state: "active" },
        },
      ]),
    ).toEqual([false, false]);
  });

  it("names the ingress path from the trigger id alone", () => {
    expect(routineTriggerPath(triggerId)).toBe(`/api/v1/triggers/${triggerId}`);
  });
});

describe("schedule precheck", () => {
  const precheck = {
    command: ["/bin/sh", "scripts/precheck.sh"],
    timeoutSeconds: 30,
  } as const;
  const skipped = {
    id: fireId,
    outcome: "skipped",
    recordedAt: at,
    routineId,
    scheduledAt: at,
    triggerKind: "cron",
  } as const;

  it("takes a precheck on a create and binds its digest in the preview", () => {
    expect(
      accepts(routineCreatePreviewParametersSchema, [
        { ...create, precheck },
        { ...create, precheck: { ...precheck, command: [] } },
        { ...create, precheck: { ...precheck, command: [""] } },
        { ...create, precheck: { ...precheck, timeoutSeconds: 0 } },
        { ...create, precheck: { ...precheck, timeoutSeconds: 301 } },
        {
          ...create,
          precheck: {
            ...precheck,
            command: Array.from({ length: 33 }, () => "a"),
          },
        },
      ]),
    ).toEqual([true, false, false, false, false, false]);
    expect(
      accepts(routineCreatePreviewResultSchema, [
        { ...preview, precheck, precheckDigest: digest },
        { ...preview, precheck },
        { ...preview, precheckDigest: digest },
      ]),
    ).toEqual([true, false, false]);
  });

  it("keeps the confirmed digest on a time routine and refuses a precheck on an event routine", () => {
    const confirmedPrecheck = { ...precheck, digest };
    expect(
      accepts(routineSchema, [
        { ...routine, precheck: confirmedPrecheck },
        { ...routine, precheck },
        {
          ...withoutNext,
          precheck: confirmedPrecheck,
          schedule: eventSchedule,
        },
      ]),
    ).toEqual([true, false, false]);
  });

  it("records a skip that names the precheck and a precheck failure with its reason", () => {
    expect(
      accepts(routineFireSchema, [
        { ...skipped, reason: "precheck_skipped" },
        { ...skipped, reason: "overlap" },
        { ...skipped, reason: "precheck_timeout" },
        { ...skipped, outcome: "failed", reason: "precheck_timeout" },
        { ...skipped, outcome: "failed", reason: "precheck_unconfirmed" },
        { ...skipped, outcome: "failed", reason: "precheck_failed" },
        { ...skipped, outcome: "failed", reason: "precheck_skipped" },
      ]),
    ).toEqual([true, true, false, true, true, true, false]);
  });
});
