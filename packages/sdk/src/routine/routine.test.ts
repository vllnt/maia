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

void test("routine SDK lists runs, bound to the routine and page size asked for", async () => {
  const other = `routine_${"c".repeat(32)}`;
  const fire = {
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
    ...fire,
    eventId: "event_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    id: `fire_${"d".repeat(32)}`,
    missed: 2,
    triggerKind: "event",
  } as const;
  const runs = {
    items: [eventFire, fire],
    method: "routine.runs",
    nextCursor: "cursor_01",
  } as const;
  const seen: unknown[] = [];
  const capture = (payload: unknown) => {
    seen.push(payload);
  };
  assert.deepEqual(
    await clientFor(runs, capture).listRoutineRuns({ limit: 5 }, options),
    runs,
  );
  assert.deepEqual(
    await clientFor(runs, capture).listRoutineRuns(
      { afterCursor: "cursor_00", limit: 2, routineId },
      options,
    ),
    runs,
  );
  assert.deepEqual(seen, [
    { method: "routine.runs", parameters: { limit: 5 } },
    {
      method: "routine.runs",
      parameters: { afterCursor: "cursor_00", limit: 2, routineId },
    },
  ]);
  await assert.rejects(
    clientFor({
      ...runs,
      items: [fire, { ...eventFire, routineId: other }],
    }).listRoutineRuns({ limit: 5, routineId }, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor(runs).listRoutineRuns({ limit: 1 }, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...runs,
      items: [{ ...eventFire, eventId: undefined }],
    }).listRoutineRuns({ limit: 5 }, options),
  );
  await assert.rejects(
    clientFor(listing).listRoutineRuns({ limit: 5 }, options),
  );
  await assert.rejects(clientFor(runs).listRoutineRuns({ limit: 0 }, options));
});

void test("routine SDK previews and creates an event routine with no next fire", async () => {
  const schedule = { event: "session.status.changed" } as const;
  const eventCreate = { ...create, schedule };
  const eventPreview = { ...preview, nextFires: [], schedule };
  const { nextFireAt: _fire, ...eventShape } = routine;
  const eventRoutine = { ...eventShape, schedule } as const;
  const eventConfirmed = { ...confirmed, routine: eventRoutine };
  assert.deepEqual(
    await clientFor(eventPreview).previewRoutineCreate(eventCreate, options),
    eventPreview,
  );
  assert.deepEqual(
    await clientFor(eventConfirmed).confirmRoutineCreate(
      { ...eventCreate, inputDigest: digest, proof },
      options,
    ),
    eventConfirmed,
  );
  await assert.rejects(
    clientFor({
      ...eventPreview,
      schedule: { event: "session.activity.changed" },
    }).previewRoutineCreate(eventCreate, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({ ...eventPreview, nextFires: [at] }).previewRoutineCreate(
      eventCreate,
      options,
    ),
  );
  await assert.rejects(
    createLocalNodeClient({
      request: () => Promise.reject(new Error("unreachable")),
    }).previewRoutineCreate(
      { ...create, schedule: { event: "Not A Kind" } },
      options,
    ),
  );
});

void test("routine SDK previews and creates once and interval routines", async () => {
  const once = { at: "2026-12-01T09:00:00.000Z" } as const;
  const interval = {
    everyMinutes: 90,
    startsAt: "2026-12-01T09:00:00.000Z",
  } as const;
  await Promise.all(
    [once, interval].map(async (schedule) => {
      const timedCreate = { ...create, schedule };
      const timedPreview = {
        ...preview,
        nextFires: [once.at],
        schedule,
      };
      const timedConfirmed = {
        ...confirmed,
        routine: { ...routine, nextFireAt: once.at, schedule },
      };
      assert.deepEqual(
        await clientFor(timedPreview).previewRoutineCreate(
          timedCreate,
          options,
        ),
        timedPreview,
      );
      assert.deepEqual(
        await clientFor(timedConfirmed).confirmRoutineCreate(
          { ...timedCreate, inputDigest: digest, proof },
          options,
        ),
        timedConfirmed,
      );
    }),
  );
  const unreachable = createLocalNodeClient({
    request: () => Promise.reject(new Error("unreachable")),
  });
  await Promise.all(
    [
      { ...once, at: "2026-12-01T09:00:00Z" },
      { ...once, at: "2026-12-01" },
      { ...interval, everyMinutes: 0 },
      { ...interval, everyMinutes: 1.5 },
      { ...interval, everyMinutes: 366 * 24 * 60 + 1 },
      { ...interval, startsAt: "tomorrow" },
      { ...interval, expression: "*/15 * * * *" },
    ].map((schedule) =>
      assert.rejects(
        unreachable.previewRoutineCreate({ ...create, schedule }, options),
      ),
    ),
  );
  await assert.rejects(
    clientFor({
      ...preview,
      nextFires: [once.at],
      schedule: once,
    }).previewRoutineCreate({ ...create, schedule: interval }, options),
    code("invalid_response"),
  );
});

void test("routine SDK creates a routine with a precheck and binds the precheck it echoes", async () => {
  const precheck = {
    command: ["/bin/sh", "scripts/precheck.sh"],
    timeoutSeconds: 30,
  } as const;
  const checkedCreate = { ...create, precheck };
  const checkedPreview = { ...preview, precheck, precheckDigest: digest };
  const checkedConfirmed = {
    ...confirmed,
    routine: { ...routine, precheck: { ...precheck, digest } },
  };
  const seen: unknown[] = [];
  const capture = (payload: unknown) => {
    seen.push(payload);
  };
  assert.deepEqual(
    await clientFor(checkedPreview, capture).previewRoutineCreate(
      checkedCreate,
      options,
    ),
    checkedPreview,
  );
  assert.deepEqual(
    await clientFor(checkedConfirmed, capture).confirmRoutineCreate(
      { ...checkedCreate, inputDigest: digest, proof },
      options,
    ),
    checkedConfirmed,
  );
  assert.deepEqual(seen, [
    { method: "routine.create.preview", parameters: checkedCreate },
    {
      method: "routine.create.confirm",
      parameters: { ...checkedCreate, inputDigest: digest, proof },
    },
  ]);
  await assert.rejects(
    clientFor({
      ...checkedPreview,
      precheck: { ...precheck, timeoutSeconds: 60 },
    }).previewRoutineCreate(checkedCreate, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor(confirmed).confirmRoutineCreate(
      { ...checkedCreate, inputDigest: digest, proof },
      options,
    ),
    code("outcome_unknown"),
  );
  const unreachable = createLocalNodeClient({
    request: () => Promise.reject(new Error("unreachable")),
  });
  await assert.rejects(
    unreachable.previewRoutineCreate(
      { ...create, precheck: { ...precheck, timeoutSeconds: 301 } },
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

const hourly = { expression: "0 * * * *", timezone: "UTC" } as const;
const updateInput = {
  ...transition,
  prompt: "Triage twice.",
  schedule: hourly,
};
const updateConfirmInput = { ...updateInput, inputDigest: digest, proof };
const updatePreview = {
  ...disablePreview,
  ...updateInput,
  changes: {
    prompt: { after: updateInput.prompt, before: create.template.prompt },
    schedule: {
      after: hourly,
      before: create.schedule,
      nextFireAt: "2026-10-01T01:00:00.000Z",
    },
  },
  method: "routine.update.preview",
} as const;
const updated = {
  changed: ["prompt", "schedule"],
  delivery: "new",
  method: "routine.update.confirm",
  receipt: receipt("routine.update.confirm", transition.commandId),
  routine: {
    ...routine,
    nextFireAt: "2026-10-01T01:00:00.000Z",
    revision: "2",
    schedule: hourly,
    template: { ...create.template, prompt: updateInput.prompt },
  },
} as const;
const moveInput = { ...transition, projectId: "project_02" };
const moveConfirmInput = { ...moveInput, inputDigest: digest, proof };
const movePreview = {
  ...disablePreview,
  ...moveInput,
  fromProjectId: "project_01",
  method: "routine.move.preview",
  moves: { fires: 2, triggers: 1 },
} as const;
const moved = {
  delivery: "new",
  fromProjectId: "project_01",
  method: "routine.move.confirm",
  receipt: receipt("routine.move.confirm", transition.commandId),
  routine: {
    ...routine,
    revision: "2",
    template: { ...create.template, projectId: "project_02" },
  },
} as const;

void test("routine SDK previews and confirms an update and a move losslessly", async () => {
  const seen: unknown[] = [];
  const capture = (payload: unknown) => {
    seen.push(payload);
  };
  assert.deepEqual(
    [
      await clientFor(updatePreview, capture).previewRoutineUpdate(
        updateInput,
        options,
      ),
      await clientFor(updated, capture).confirmRoutineUpdate(
        updateConfirmInput,
        options,
      ),
      await clientFor(movePreview, capture).previewRoutineMove(
        moveInput,
        options,
      ),
      await clientFor(moved, capture).confirmRoutineMove(
        moveConfirmInput,
        options,
      ),
    ],
    [updatePreview, updated, movePreview, moved],
  );
  assert.deepEqual(seen, [
    { method: "routine.update.preview", parameters: updateInput },
    { method: "routine.update.confirm", parameters: updateConfirmInput },
    { method: "routine.move.preview", parameters: moveInput },
    { method: "routine.move.confirm", parameters: moveConfirmInput },
  ]);
});

void test("routine SDK binds an update answer to the routine, revision and fields its request names", async () => {
  const forgedPreviews = [
    { ...updatePreview, routineId: `routine_${"c".repeat(32)}` },
    { ...updatePreview, expectedRevision: "2" },
    {
      ...updatePreview,
      changes: {
        ...updatePreview.changes,
        prompt: { after: "Another.", before: create.template.prompt },
      },
      prompt: "Another.",
    },
    {
      ...updatePreview,
      changes: {
        ...updatePreview.changes,
        schedule: { after: create.schedule, before: hourly },
      },
      schedule: create.schedule,
    },
  ];
  await Promise.all(
    forgedPreviews.map((forged) =>
      assert.rejects(
        clientFor(forged).previewRoutineUpdate(updateInput, options),
        code("invalid_response"),
      ),
    ),
  );
  const forgedResults = [
    { ...updated, changed: ["prompt"] },
    { ...updated, routine: { ...updated.routine, template: create.template } },
    { ...updated, routine: { ...updated.routine, schedule: create.schedule } },
    { ...updated, receipt: receipt("routine.update.confirm", "command_other") },
    {
      ...updated,
      changed: ["prompt", "schedule", "agentId"],
    },
  ];
  await Promise.all(
    forgedResults.map((forged) =>
      assert.rejects(
        clientFor(forged).confirmRoutineUpdate(updateConfirmInput, options),
        code("outcome_unknown"),
      ),
    ),
  );
  await assert.rejects(
    createLocalNodeClient({
      request: () => Promise.reject(new Error("connection reset")),
    }).confirmRoutineUpdate(updateConfirmInput, options),
    code("outcome_unknown"),
  );
});

void test("routine SDK moves a routine's target Session and binds the answer to the Session its request names", async () => {
  const targetedTemplate = {
    mode: "continue",
    projectId: "project_01",
    prompt: create.template.prompt,
    sessionId: "session_target",
  } as const;
  const input = { ...transition, sessionId: "session_next" };
  const confirmInput = { ...input, inputDigest: digest, proof };
  const previewed = {
    ...disablePreview,
    ...input,
    changes: { sessionId: { after: "session_next", before: "session_target" } },
    method: "routine.update.preview",
  } as const;
  const moved = {
    changed: ["sessionId"],
    delivery: "new",
    method: "routine.update.confirm",
    receipt: receipt("routine.update.confirm", transition.commandId),
    routine: {
      ...routine,
      revision: "2",
      template: { ...targetedTemplate, sessionId: "session_next" },
    },
  } as const;
  assert.deepEqual(
    await clientFor(previewed).previewRoutineUpdate(input, options),
    previewed,
  );
  assert.deepEqual(
    await clientFor(moved).confirmRoutineUpdate(confirmInput, options),
    moved,
  );
  await assert.rejects(
    clientFor({
      ...previewed,
      changes: {
        sessionId: { after: "session_other", before: "session_target" },
      },
      sessionId: "session_other",
    }).previewRoutineUpdate(input, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...moved,
      routine: { ...moved.routine, template: targetedTemplate },
    }).confirmRoutineUpdate(confirmInput, options),
    code("outcome_unknown"),
  );
});

void test("routine SDK binds a move answer to the routine and destination Project its request names", async () => {
  await assert.rejects(
    clientFor({ ...movePreview, projectId: "project_03" }).previewRoutineMove(
      moveInput,
      options,
    ),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({ ...movePreview, expectedRevision: "2" }).previewRoutineMove(
      moveInput,
      options,
    ),
    code("invalid_response"),
  );
  const elsewhere = { ...create.template, projectId: "project_03" };
  await assert.rejects(
    clientFor({
      ...moved,
      routine: { ...moved.routine, template: elsewhere },
    }).confirmRoutineMove(moveConfirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...moved,
      receipt: receipt("routine.move.confirm", "command_other"),
    }).confirmRoutineMove(moveConfirmInput, options),
    code("outcome_unknown"),
  );
});

void test("routine SDK refuses an update that names no field and a move without a Project before transport", async () => {
  let calls = 0;
  const client = clientFor(updatePreview, () => {
    calls += 1;
  });
  await assert.rejects(client.previewRoutineUpdate(transition, options));
  await assert.rejects(
    client.confirmRoutineUpdate(disableConfirmInput, options),
  );
  const renamed = { ...updateInput, name: "Renamed" };
  await assert.rejects(client.previewRoutineUpdate(renamed, options));
  await assert.rejects(
    client.previewRoutineMove({ ...transition, projectId: "" }, options),
  );
  const unbound = { ...moveConfirmInput, inputDigest: "sha256:short" };
  await assert.rejects(client.confirmRoutineMove(unbound, options));
  assert.equal(calls, 0);
});

const triggerId = `trigger_${"f".repeat(32)}`;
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
  ratePerMinute: triggerCreate.ratePerMinute,
  revision: "1",
  routineId,
  schemaVersion: "maia.routine-trigger/v1",
  state: "active",
  updatedAt: at,
} as const;
const triggerReceipt = (
  method: string,
  commandId: string,
  aggregateRevision = "1",
) =>
  ({
    ...receipt(method, commandId),
    aggregateRevision,
    target: { id: triggerId, type: "routine_trigger" },
  }) as const;
const triggerPreview = {
  ...triggerCreate,
  actorId: "user_01",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "routine.trigger.create.preview",
  proof,
  triggerId,
} as const;
const triggerConfirmInput = {
  ...triggerCreate,
  inputDigest: digest,
  proof,
  signingSecret,
};
const triggerConfirmed = {
  actorId: "user_01",
  commandId: triggerCreate.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "routine.trigger.create.confirm",
  receipt: triggerReceipt(
    "routine.trigger.create.confirm",
    triggerCreate.commandId,
  ),
  trigger,
} as const;
const triggerDisableInput = {
  commandId: "command_04",
  expectedRevision: "1",
  triggerId,
} as const;
const triggerDisabled = {
  delivery: "new",
  method: "routine.trigger.disable",
  receipt: triggerReceipt(
    "routine.trigger.disable",
    triggerDisableInput.commandId,
    "2",
  ),
  trigger: { ...trigger, revision: "2", state: "disabled" },
} as const;
const triggerListing = {
  method: "routine.trigger.list",
  triggers: [trigger],
} as const;

void test("routine SDK maps the four trigger operations losslessly", async () => {
  const seen: unknown[] = [];
  const capture = (payload: unknown) => {
    seen.push(payload);
  };
  const results = [
    await clientFor(triggerListing, capture).listRoutineTriggers(
      { routineId },
      options,
    ),
    await clientFor(triggerPreview, capture).previewRoutineTriggerCreate(
      triggerCreate,
      options,
    ),
    await clientFor(triggerConfirmed, capture).confirmRoutineTriggerCreate(
      triggerConfirmInput,
      options,
    ),
    await clientFor(triggerDisabled, capture).disableRoutineTrigger(
      triggerDisableInput,
      options,
    ),
  ];
  assert.deepEqual(
    results.map((result) => result.method),
    [
      "routine.trigger.list",
      "routine.trigger.create.preview",
      "routine.trigger.create.confirm",
      "routine.trigger.disable",
    ],
  );
  assert.deepEqual(seen[2], {
    method: "routine.trigger.create.confirm",
    parameters: triggerConfirmInput,
  });
  assert.equal(JSON.stringify(results).includes(signingSecret), false);
});

void test("routine SDK binds each trigger answer to its request and never echoes the secret", async () => {
  const other = `routine_${"c".repeat(32)}`;
  await assert.rejects(
    clientFor({
      ...triggerListing,
      triggers: [{ ...trigger, routineId: other }],
    }).listRoutineTriggers({ routineId }, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...triggerPreview,
      ratePerMinute: 7,
    }).previewRoutineTriggerCreate(triggerCreate, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...triggerPreview,
      filters: [{ equals: "closed", path: "action" }],
    }).previewRoutineTriggerCreate(triggerCreate, options),
    code("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...triggerConfirmed,
      inputDigest: `sha256:${"d".repeat(64)}`,
    }).confirmRoutineTriggerCreate(triggerConfirmInput, options),
    code("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...triggerDisabled,
      receipt: triggerReceipt("routine.trigger.disable", "command_other", "2"),
    }).disableRoutineTrigger(triggerDisableInput, options),
    code("outcome_unknown"),
  );
  const failure: unknown = await createLocalNodeClient({
    request: () => Promise.reject(new Error("connection reset")),
  })
    .confirmRoutineTriggerCreate(triggerConfirmInput, options)
    .catch((error: unknown) => error);
  assert.ok(failure instanceof MaiaClientError);
  assert.equal(failure.code, "outcome_unknown");
  assert.equal(JSON.stringify(failure).includes(signingSecret), false);
  assert.equal(failure.message.includes(signingSecret), false);
});

void test("routine SDK refuses a weak or malformed trigger before transport", async () => {
  let calls = 0;
  const client = clientFor(triggerConfirmed, () => {
    calls += 1;
  });
  const forged = [
    { ...triggerConfirmInput, signingSecret: "short" },
    { ...triggerConfirmInput, signingSecret: `${"s".repeat(31)}\n` },
    { ...triggerConfirmInput, ratePerMinute: 0 },
    { ...triggerConfirmInput, ratePerMinute: 61 },
    { ...triggerConfirmInput, routineId: "routine_x" },
  ];
  await Promise.all(
    forged.map((parameters) =>
      assert.rejects(client.confirmRoutineTriggerCreate(parameters, options)),
    ),
  );
  assert.equal(calls, 0);
});
