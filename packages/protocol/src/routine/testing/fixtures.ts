export const at = "2026-10-01T00:00:00.000Z";
export const routineId = `routine_${"a".repeat(32)}`;
export const digest = `sha256:${"b".repeat(64)}`;
export const proof = "p".repeat(43);
export const create = {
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
export const routine = {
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
export const { nextFireAt, ...withoutNext } = routine;
export const eventSchedule = { event: "session.status.changed" } as const;
export const eventRoutine = {
  ...withoutNext,
  schedule: eventSchedule,
} as const;
export const eventId = "event_01ARZ3NDEKTSV4RRFFQ69G5FAV";
export const receipt = (method: string, revision = "1") =>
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
export const started = {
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
export const eventFire = {
  ...started,
  eventId,
  triggerKind: "event",
} as const;
export const fireId = `fire_${"e".repeat(32)}`;
export const ran = {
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
export const preview = {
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
export const confirmed = {
  actorId: "user_01",
  commandId: create.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "routine.create.confirm",
  receipt: receipt("routine.create.confirm"),
  routine,
} as const;
export const disablePreview = {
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
export const runs = {
  items: [eventFire, started],
  method: "routine.runs",
  nextCursor: "cursor_01",
} as const;
export const paused = {
  delivery: "new",
  method: "routine.pause",
  receipt: receipt("routine.pause", "2"),
  routine: { ...withoutNext, revision: "2", state: "paused" },
} as const;

export const accepts = (
  schema: { readonly safeParse: (input: unknown) => { success: boolean } },
  inputs: readonly unknown[],
) => inputs.map((input) => schema.safeParse(input).success);
