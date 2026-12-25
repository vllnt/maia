import { describe, expect, it } from "vitest";

import {
  MAX_ROUTINE_INTERVAL_MINUTES,
  routineCreateConfirmParametersSchema,
  routineCreateConfirmResultSchema,
  routineCreatePreviewParametersSchema,
  routineCreatePreviewResultSchema,
  routineCronScheduleSchema,
  routineDisableConfirmParametersSchema,
  routineDisablePreviewParametersSchema,
  routineDisablePreviewResultSchema,
  routineEventScheduleSchema,
  routineIntervalScheduleSchema,
  routineListParametersSchema,
  routineListResultSchema,
  routineOnceScheduleSchema,
  routineScheduleSchema,
  routineSchema,
  routineShowResultSchema,
  routineTransitionParametersSchema,
} from "./contract.js";
import {
  accepts,
  confirmed,
  create,
  digest,
  disablePreview,
  eventSchedule,
  preview,
  proof,
  routine,
  routineId,
  started,
} from "./testing/fixtures.js";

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
});
