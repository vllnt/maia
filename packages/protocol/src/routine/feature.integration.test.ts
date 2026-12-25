import { describe, expect, it } from "vitest";

import { findEventKind } from "../event/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  routineMoveConfirmParametersSchema,
  routineMoveConfirmResultSchema,
  routineMovePreviewParametersSchema,
  routineMovePreviewResultSchema,
  routineUpdateConfirmParametersSchema,
  routineUpdateConfirmResultSchema,
  routineUpdatePreviewParametersSchema,
  routineUpdatePreviewResultSchema,
} from "./contract.js";
import { ROUTINE_FEATURE } from "./feature.js";
import {
  accepts,
  at,
  create,
  digest,
  eventSchedule,
  proof,
  receipt,
  routine,
  routineId,
} from "./testing/fixtures.js";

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
