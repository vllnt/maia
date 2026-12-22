import type { LocalNodeRequestOptions } from "@maiaos/sdk";
import { Schema } from "effect";

import type { HostRequest } from "../../../host/index.js";

/*
 * PENDING(DF-E): the Routine operations row E changes, sent through
 * `host.request` with the result schemas of its published contract
 * (dogfood contracts, 22 Nov: `routine.runs`, cron or event schedules). The
 * SDK on main knows no event schedule and has no `listRoutineRuns`, so these
 * go through the host's request until row E merges; then each function calls
 * its typed SDK method and these schemas go.
 *
 * Each schema decodes what the screens show; the Node checks the full shape
 * against its registry.
 */

/** A cron schedule: the slots of a five-field expression in a time zone. */
export type CronSchedule = {
  readonly expression: string;
  readonly timezone: string;
};
/** An event schedule: a fire each time the Node journals an event of this kind. */
export type EventSchedule = { readonly event: string };
/** A once schedule: one fire at an instant. */
export type OnceSchedule = { readonly at: string };
/** An interval schedule: a fire at its start and every number of minutes after it. */
export type IntervalSchedule = {
  readonly everyMinutes: number;
  readonly startsAt: string;
};
/** A cron, event, once or interval schedule; narrow with `"event" in schedule`, `"at" in schedule` and `"everyMinutes" in schedule`. */
export type RoutineScheduleInput =
  CronSchedule | EventSchedule | IntervalSchedule | OnceSchedule;

const cronSchedule = Schema.Struct({
  expression: Schema.String,
  timezone: Schema.String,
});
const eventSchedule = Schema.Struct({ event: Schema.String });
const onceSchedule = Schema.Struct({ at: Schema.String });
const intervalSchedule = Schema.Struct({
  everyMinutes: Schema.Number,
  startsAt: Schema.String,
});
const scheduleSchema = Schema.Union([
  cronSchedule,
  eventSchedule,
  onceSchedule,
  intervalSchedule,
]);

/** One fire (run) of a Routine, as `routine.runs` lists it. */
export const routineRunSchema = Schema.Struct({
  eventId: Schema.optional(Schema.String),
  failureReason: Schema.optional(Schema.String),
  id: Schema.String,
  missed: Schema.optional(Schema.Number),
  outcome: Schema.Literals(["failed", "launching", "skipped", "started"]),
  reason: Schema.optional(Schema.String),
  recordedAt: Schema.String,
  routineId: Schema.String,
  scheduledAt: Schema.String,
  sessionId: Schema.optional(Schema.String),
  triggerKind: Schema.Literals(["cron", "event", "manual", "webhook"]),
  turnId: Schema.optional(Schema.String),
  turnState: Schema.optional(Schema.String),
});
export type RoutineRun = typeof routineRunSchema.Type;

const runsPage = Schema.Struct({
  items: Schema.Array(routineRunSchema),
  method: Schema.Literal("routine.runs"),
  nextCursor: Schema.optional(Schema.String),
});
export type RunsPage = typeof runsPage.Type;

/** The newest runs of every Routine, or of one: `routine.runs`. */
export const listRuns = (
  request: HostRequest,
  query: { readonly limit: number; readonly routineId?: string },
  options: LocalNodeRequestOptions,
): Promise<RunsPage> =>
  request(
    { method: "routine.runs", parameters: query, result: runsPage },
    options,
  );

/** Where each fire of an Agent's Routine runs: in a new Session, or in the Agent's home Session. */
export type RoutineMode = "continue" | "new";

/** What a person gives to create a Routine. */
export type RoutineDraft = {
  readonly name: string;
  /** Created paused: it fires after a resume and not before. */
  readonly paused?: boolean;
  readonly schedule: RoutineScheduleInput;
  readonly template: {
    /** The owning Agent. An Agent's Routine carries no executor. */
    readonly agentId?: string;
    readonly connectionId?: string;
    readonly executor?: string;
    readonly mode?: RoutineMode;
    readonly model?: string;
    readonly projectId: string;
    readonly prompt: string;
  };
};

const createPreview = Schema.Struct({
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  method: Schema.Literal("routine.create.preview"),
  name: Schema.String,
  /** One to three for a cron or interval schedule, one for a once schedule, none for an event schedule. */
  nextFires: Schema.Array(Schema.String),
  proof: Schema.String,
  routineId: Schema.String,
  schedule: scheduleSchema,
});
/** What the Node previews of a create: the id, the next fires, and the proof the confirmation sends back. */
export type CreatePreview = typeof createPreview.Type;

const created = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("routine.create.confirm"),
  routine: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    state: Schema.Literals(["active", "disabled", "paused"]),
  }),
});
/** The confirmed create: the Routine the Node holds now. */
export type Created = typeof created.Type;

/** `routine.create.preview` of a draft under one command ID. */
export const previewCreate = (
  request: HostRequest,
  draft: RoutineDraft,
  call: {
    readonly commandId: string;
    readonly options: LocalNodeRequestOptions;
  },
): Promise<CreatePreview> =>
  request(
    {
      method: "routine.create.preview",
      parameters: { ...draft, commandId: call.commandId },
      result: createPreview,
    },
    call.options,
  );

/** `routine.create.confirm` of the draft the preview bound, with its digest and proof. */
export const confirmCreate = (
  request: HostRequest,
  {
    draft,
    preview,
  }: {
    readonly draft: RoutineDraft;
    readonly preview: Pick<CreatePreview, "inputDigest" | "proof">;
  },
  call: {
    readonly commandId: string;
    readonly options: LocalNodeRequestOptions;
  },
): Promise<Created> =>
  request(
    {
      method: "routine.create.confirm",
      parameters: {
        ...draft,
        commandId: call.commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
      result: created,
    },
    call.options,
  );
