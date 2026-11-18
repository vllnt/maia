import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  MAX_ROUTINE_SHOWN_FIRES,
  routineCreateConfirmParametersSchema,
  routineCreateConfirmResultSchema,
  routineCreatePreviewParametersSchema,
  routineCreatePreviewResultSchema,
  routineDisableConfirmParametersSchema,
  routineDisableConfirmResultSchema,
  routineDisablePreviewParametersSchema,
  routineDisablePreviewResultSchema,
  routineFireSchema,
  routineListParametersSchema,
  routineListResultSchema,
  routinePauseResultSchema,
  routineResumeResultSchema,
  routineRunConfirmParametersSchema,
  routineRunConfirmResultSchema,
  routineRunPreviewResultSchema,
  routineSchema,
  routineShowResultSchema,
  routineTransitionParametersSchema,
} from "./contract.js";
import { ROUTINE_FEATURE } from "./feature.js";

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
const { nextFireAt: _next, ...withoutNext } = routine;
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

describe("routine operations", () => {
  it("reaches the Local Node request and result unions", () => {
    const requests = [
      ["routine.list", { limit: 5 }],
      ["routine.show", { routineId }],
      ["routine.create.preview", create],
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
        LOCAL_NODE_METHOD_EXPOSURE[method],
      ]),
    ).toEqual([
      ["routine.list", "read", false, false, true, true, "unsupported"],
      ["routine.show", "read", false, false, true, true, "unsupported"],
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
    ]);
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter((method) =>
        method.startsWith("routine."),
      ),
    ).toEqual(["routine.list", "routine.show"]);
    expect(ROUTINE_FEATURE.operations[2].policy.confirmation).toBe("none");
    expect(
      ROUTINE_FEATURE.operations
        .filter(({ policy }) => policy.confirmation !== "none")
        .map(({ method }) => method),
    ).toEqual([
      "routine.create.confirm",
      "routine.disable.confirm",
      "routine.run.confirm",
    ]);
  });

  it("filters receipts on the mutations only", () => {
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.confirm",
        "routine.disable.confirm",
        "routine.pause",
        "routine.resume",
        "routine.run.confirm",
      ]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.preview",
        "routine.disable.preview",
        "routine.list",
        "routine.run.preview",
        "routine.show",
      ]),
    );
  });
});
