import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  routineCreateConfirmResultSchema,
  routineCreatePreviewResultSchema,
  routineDisableConfirmParametersSchema,
  routineDisableConfirmResultSchema,
  routineDisablePreviewResultSchema,
  routinePauseResultSchema,
  routineResumeResultSchema,
  routineRunConfirmParametersSchema,
  routineRunConfirmResultSchema,
  routineRunPreviewResultSchema,
  routineTriggerCreateConfirmParametersSchema,
  routineTriggerCreateConfirmResultSchema,
  routineTriggerCreatePreviewParametersSchema,
  routineTriggerCreatePreviewResultSchema,
  routineTriggerDisableParametersSchema,
  routineTriggerDisableResultSchema,
  routineTriggerListResultSchema,
  routineTriggerSchema,
} from "./contract.js";
import { routineTriggerPath } from "./policy.js";
import {
  accepts,
  at,
  confirmed,
  digest,
  disablePreview,
  eventSchedule,
  paused,
  preview,
  proof,
  ran,
  receipt,
  routine,
  routineId,
  started,
  withoutNext,
} from "./testing/fixtures.js";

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
