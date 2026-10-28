import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const create = {
  commandId: "command_01",
  name: "Nightly triage",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  template: {
    executor: "codex-cli",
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
const receipt = (method: string, commandId: string = create.commandId) =>
  ({
    actorId: "user_01",
    aggregateRevision: "2",
    commandId,
    createdAt: at,
    eventCursor: "1",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: routineId, type: "routine" },
    updatedAt: at,
  }) as const;
const preview = {
  ...create,
  actorId: "user_01",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "routine.create.preview",
  nextFires: ["2026-10-01T00:15:00.000Z"],
  proof,
  routineId,
} as const;
const confirmInput = { ...create, inputDigest: digest, proof };
const confirmed = {
  actorId: "user_01",
  commandId: create.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "routine.create.confirm",
  receipt: { ...receipt("routine.create.confirm"), aggregateRevision: "1" },
  routine,
} as const;
const { nextFireAt: _next, ...inactive } = routine;
const transition = {
  commandId: "command_02",
  expectedRevision: "1",
  routineId,
};
const disableConfirmInput = { ...transition, inputDigest: digest, proof };
const disablePreview = {
  ...transition,
  actorId: "user_01",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "routine.disable.preview",
  name: create.name,
  proof,
} as const;
const paused = {
  delivery: "new",
  method: "routine.pause",
  receipt: receipt("routine.pause", transition.commandId),
  routine: { ...inactive, revision: "2", state: "paused" },
} as const;
const listing = { items: [routine], method: "routine.list" } as const;
const shown = { fires: [], method: "routine.show", routine } as const;

const clientFor = (
  result: unknown,
  capture?: (payload: unknown, signal: AbortSignal | undefined) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const code = (expected: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === expected;
const options = { messageId: "request_01" };

void test("routine SDK maps all eight operations losslessly with cancellation", async () => {
  const signal = new AbortController().signal;
  const seen: unknown[] = [];
  const capture = (payload: unknown, actual: AbortSignal | undefined) => {
    seen.push(payload);
    assert.equal(actual, signal);
  };
  const withSignal = { ...options, signal };
  const results = [
    await clientFor(preview, capture).previewRoutineCreate(create, withSignal),
    await clientFor(confirmed, capture).confirmRoutineCreate(
      confirmInput,
      withSignal,
    ),
    await clientFor(listing, capture).listRoutines({ limit: 5 }, withSignal),
    await clientFor(shown, capture).showRoutine({ routineId }, withSignal),
    await clientFor(paused, capture).pauseRoutine(transition, withSignal),
    await clientFor(
      {
        ...paused,
        method: "routine.resume",
        receipt: receipt("routine.resume", transition.commandId),
        routine: { ...routine, revision: "2" },
      },
      capture,
    ).resumeRoutine(transition, withSignal),
    await clientFor(disablePreview, capture).previewRoutineDisable(
      transition,
      withSignal,
    ),
    await clientFor(
      {
        ...paused,
        method: "routine.disable.confirm",
        receipt: receipt("routine.disable.confirm", transition.commandId),
        routine: { ...inactive, revision: "2", state: "disabled" },
      },
      capture,
    ).confirmRoutineDisable(disableConfirmInput, withSignal),
  ];
  assert.deepEqual(
    results.map((result) => result.method),
    [
      "routine.create.preview",
      "routine.create.confirm",
      "routine.list",
      "routine.show",
      "routine.pause",
      "routine.resume",
      "routine.disable.preview",
      "routine.disable.confirm",
    ],
  );
  assert.deepEqual(
    seen.map((payload) => (payload as { method: string }).method),
    results.map((result) => result.method),
  );
  assert.deepEqual(seen[1], {
    method: "routine.create.confirm",
    parameters: confirmInput,
  });
});

void test("routine SDK rejects a read bound to another request and reports an unverifiable mutation as outcome unknown", async () => {
  const other = `routine_${"c".repeat(32)}`;
  await assert.rejects(
    clientFor({ ...preview, commandId: "command_other" }).previewRoutineCreate(
      create,
      options,
    ),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({ ...shown, routine: { ...routine, id: other } }).showRoutine(
      { routineId },
      options,
    ),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...listing,
      items: [{ ...routine, nextFireAt: undefined, state: "paused" }],
    }).listRoutines({ limit: 5, state: "active" }, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...confirmed,
      inputDigest: `sha256:${"d".repeat(64)}`,
    }).confirmRoutineCreate(confirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...paused,
      receipt: receipt("routine.pause", "command_other"),
    }).pauseRoutine(transition, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    createLocalNodeClient({
      request: () => Promise.reject(new Error("connection reset")),
    }).confirmRoutineDisable(disableConfirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...disablePreview,
      routineId: other,
    }).previewRoutineDisable(transition, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...disablePreview,
      expectedRevision: "2",
    }).previewRoutineDisable(transition, options),
    code("invalid_response"),
  );
});

void test("routine SDK previews and confirms a run, binding each answer to its request", async () => {
  const fireId = `fire_${"e".repeat(32)}`;
  const runPreview = { ...disablePreview, method: "routine.run.preview" };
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
      ...receipt("routine.run.confirm", transition.commandId),
      aggregateRevision: "1",
      target: { id: fireId, type: "routine_fire" },
    },
  } as const;
  const seen: unknown[] = [];
  const capture = (payload: unknown) => {
    seen.push(payload);
  };
  assert.deepEqual(
    await clientFor(runPreview, capture).previewRoutineRun(transition, options),
    runPreview,
  );
  assert.deepEqual(
    await clientFor(ran, capture).confirmRoutineRun(
      disableConfirmInput,
      options,
    ),
    ran,
  );
  assert.deepEqual(seen, [
    { method: "routine.run.preview", parameters: transition },
    { method: "routine.run.confirm", parameters: disableConfirmInput },
  ]);
  await assert.rejects(
    clientFor(disablePreview).previewRoutineRun(transition, options),
  );
  await assert.rejects(
    clientFor({ ...runPreview, expectedRevision: "2" }).previewRoutineRun(
      transition,
      options,
    ),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...ran,
      fire: { ...ran.fire, routineId: `routine_${"c".repeat(32)}` },
    }).confirmRoutineRun(disableConfirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...ran,
      receipt: { ...ran.receipt, commandId: "command_other" },
    }).confirmRoutineRun(disableConfirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(ran).confirmRoutineRun(
      { ...disableConfirmInput, routineId: "routine_x" },
      options,
    ),
  );
});

void test("routine SDK validates input before transport", async () => {
  let calls = 0;
  const client = clientFor(preview, () => {
    calls += 1;
  });
  const forged = [
    { ...create, schedule: { expression: "* * * *", timezone: "UTC" } },
    { ...create, template: { projectId: "project_01", prompt: "x" } },
    { ...create, confirmedBy: "user_forged" },
  ];
  await Promise.all(
    forged.map((parameters) =>
      assert.rejects(client.previewRoutineCreate(parameters, options)),
    ),
  );
  assert.equal(calls, 0);
});
