import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  displayNameEffectSchema,
  failureDetailEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import {
  eventIdEffectSchema,
  eventKindEffectSchema,
} from "../event/effect-schema.js";
import { sessionExecutorKindEffectSchema } from "../session/effect-schema.js";
import {
  turnFailureReasonEffectSchema,
  turnInputTextEffectSchema,
} from "../turn/effect-schema.js";

import {
  MAX_ROUTINE_INTERVAL_MINUTES,
  MAX_ROUTINE_PAGE_SIZE,
  MAX_ROUTINE_PRECHECK_ARGUMENT_LENGTH,
  MAX_ROUTINE_PRECHECK_ARGUMENTS,
  MAX_ROUTINE_PRECHECK_SECONDS,
  MAX_ROUTINE_PREVIEW_FIRES,
  MAX_ROUTINE_SHOWN_FIRES,
  MAX_ROUTINE_TRIGGER_FILTERS,
  MAX_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  MAX_ROUTINE_TRIGGERS_SHOWN,
  ROUTINE_AGGREGATE_TYPE,
  ROUTINE_FIRE_REASONS,
  ROUTINE_SCHEMA_VERSION,
  ROUTINE_TRIGGER_SCHEMA_VERSION,
} from "./policy.js";

const routineIdentifier = id.check(Schema.isPattern(/^routine_[a-f0-9]{32}$/u));
const fireIdentifier = id.check(Schema.isPattern(/^fire_[a-f0-9]{32}$/u));
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/** Five POSIX cron fields separated by single spaces; the Node parses them. */
const cronExpressionEffectSchema = Schema.String.check(
  Schema.isPattern(/^[0-9A-Za-z*/,-]{1,64}(?: [0-9A-Za-z*/,-]{1,64}){4}$/u),
);
/** An IANA time zone name such as `Europe/Paris` or `UTC`. */
const timezoneEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/u),
  Schema.isMaxLength(64),
);

/** A UTC instant to the millisecond, as `Date#toISOString` writes it, so two instants compare as text. */
const instantEffectSchema = recordedAtEffectSchema.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
);

/**
 * Fires at the slots of a cron expression in a time zone. A fixed time on some
 * weekdays is one: `30 7 * * 1-5` in `Europe/Paris` fires at 07:30 local time
 * on weekdays. A local time the zone skips fires once, shifted forward by the
 * change; one it repeats fires once, at its first pass.
 */
export const routineCronScheduleEffectSchema = Schema.Struct({
  expression: cronExpressionEffectSchema,
  timezone: timezoneEffectSchema,
});
/**
 * Fires once, at an instant. The Node refuses an instant that is not in the
 * future, records the fire and disables the routine, so the fire stays in its
 * runs and the routine frees its slot.
 */
export const routineOnceScheduleEffectSchema = Schema.Struct({
  at: instantEffectSchema,
});
/**
 * Fires every `everyMinutes` real minutes, counted from `startsAt`, the first
 * fire: the slots are `startsAt` plus a whole number of intervals, whenever a
 * run starts or ends. A `startsAt` in the past keeps the same grid. An
 * interval ignores the clock changes of a time zone.
 */
export const routineIntervalScheduleEffectSchema = Schema.Struct({
  everyMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_ROUTINE_INTERVAL_MINUTES, minimum: 1 }),
  ),
  startsAt: instantEffectSchema,
});
/**
 * Fires when the Node journals an event of this kind. The Node checks the kind
 * against its event registry and refuses a create with an unregistered one.
 */
export const routineEventScheduleEffectSchema = Schema.Struct({
  event: eventKindEffectSchema,
});
/**
 * A cron, once, interval or event schedule; narrow with `"event" in schedule`,
 * `"at" in schedule` and `"everyMinutes" in schedule`.
 */
export const routineScheduleEffectSchema = Schema.Union([
  routineCronScheduleEffectSchema,
  routineEventScheduleEffectSchema,
  routineOnceScheduleEffectSchema,
  routineIntervalScheduleEffectSchema,
]);

/**
 * What each fire does. By default it creates one Session of the Project, with
 * this first turn. An Agent supplies the whole route, so it excludes the
 * executor, Connection and model, as `session.create` does; such a fire runs
 * the Agent's current revision, and its Session records which one. Mode
 * `continue` sends the prompt to the Agent's home Session and creates none, so
 * it needs an Agent. That fire runs the Agent revision its home Session already
 * runs, so a new home Session is how an Agent change takes effect. An absent
 * mode is `new`. A `continue` routine may name its own target instead, the
 * exact `sessionId` of a Session of its Project, with or without an Agent:
 * each fire sends the prompt there as a message, and the Session's own route
 * runs it, so such a template names no executor, Connection or model.
 */
export const routineTemplateEffectSchema = Schema.Struct({
  agentId: Schema.optional(agentIdentifierEffectSchema),
  connectionId: Schema.optional(id),
  executor: Schema.optional(sessionExecutorKindEffectSchema),
  mode: Schema.optional(Schema.Literals(["new", "continue"])),
  model: Schema.optional(connectionModelIdEffectSchema),
  projectId: id,
  prompt: turnInputTextEffectSchema,
  sessionId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) => {
      if (value.sessionId !== undefined)
        return (
          value.mode === "continue" &&
          value.connectionId === undefined &&
          value.executor === undefined &&
          value.model === undefined
        );
      return value.agentId === undefined
        ? value.mode !== "continue" &&
            (value.connectionId !== undefined ||
              value.executor !== undefined) &&
            (value.model === undefined || value.connectionId !== undefined)
        : value.connectionId === undefined &&
            value.executor === undefined &&
            value.model === undefined;
    },
    {
      expected:
        "an Agent alone, or an executor or a Connection for the Session, a model only with a Connection, the continue mode only with an Agent or a target Session, and a target Session only in the continue mode with no route of its own",
    },
  ),
);

/**
 * A script that runs before each time fire and decides whether the fire runs:
 * exit 0 runs it, any other exit skips it. `command` is a program and its
 * arguments, run in the Project's Workspace, and it names a script file there,
 * for example `["/bin/sh", "scripts/precheck.sh"]`. The Node stops it after
 * `timeoutSeconds` and fails that fire.
 */
export const routinePrecheckEffectSchema = Schema.Struct({
  command: Schema.Array(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_ROUTINE_PRECHECK_ARGUMENT_LENGTH),
    ),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_ROUTINE_PRECHECK_ARGUMENTS),
  ),
  timeoutSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_ROUTINE_PRECHECK_SECONDS, minimum: 1 }),
  ),
});

export const routineStateEffectSchema = Schema.Literals([
  "active",
  "disabled",
  "paused",
]);

export const routineEffectSchema = Schema.Struct({
  confirmedBy: id,
  createdAt: recordedAtEffectSchema,
  id: routineIdentifier,
  name: displayNameEffectSchema,
  /** Present while a cron, once or interval routine is active; an event routine has none. */
  nextFireAt: Schema.optional(recordedAtEffectSchema),
  /** The precheck and the digest of its script files a person confirmed; a changed script fails each time fire until confirmed. */
  precheck: Schema.optional(
    Schema.Struct({ ...routinePrecheckEffectSchema.fields, digest }),
  ),
  revision,
  schedule: routineScheduleEffectSchema,
  schemaVersion: Schema.Literal(ROUTINE_SCHEMA_VERSION),
  state: routineStateEffectSchema,
  template: routineTemplateEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.state === "active" && !("event" in value.schedule)) ===
        (value.nextFireAt !== undefined) &&
      !(value.precheck !== undefined && "event" in value.schedule) &&
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
    {
      expected:
        "a next fire exactly while a time-scheduled routine is active, and none and no precheck for an event routine",
    },
  ),
);

/**
 * One scheduled slot, one manual run or one signed webhook call, and its outcome: `launching` while
 * the Node creates the Session, `started` after the first turn lands,
 * `skipped` for an overlap and `failed` with a typed reason. `missed` counts
 * the earlier slots a Node outage folded into this catch-up fire, or, for an
 * event fire, the earlier matching events it folded in. A manual or webhook
 * fire's `scheduledAt` is when the Node recorded it; an event fire's is when
 * the Node journaled the event it consumed. The trigger kind `cron` names a
 * slot of any time schedule: a cron expression, a once instant or an interval.
 */

/** The reasons that skip a fire rather than fail it. */
const isSkipReason = (reason: string | undefined): boolean =>
  reason === "overlap" || reason === "precheck_skipped";
export const routineFireEffectSchema = Schema.Struct({
  /** The newest journal event an event fire consumed; an event fire carries it, no other does. */
  eventId: Schema.optional(eventIdEffectSchema),
  /**
   * What the runtime reported when the first turn failed, as `turn show`
   * carries it; for a fire with no turn, why its Session failed to start, as
   * `session show` carries it.
   */
  failure: Schema.optional(failureDetailEffectSchema),
  failureReason: Schema.optional(turnFailureReasonEffectSchema),
  id: fireIdentifier,
  missed: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  outcome: Schema.Literals(["failed", "launching", "skipped", "started"]),
  reason: Schema.optional(Schema.Literals(ROUTINE_FIRE_REASONS)),
  recordedAt: recordedAtEffectSchema,
  routineId: routineIdentifier,
  scheduledAt: recordedAtEffectSchema,
  sessionId: Schema.optional(id),
  triggerKind: Schema.Literals(["cron", "event", "manual", "webhook"]),
  turnId: Schema.optional(id),
  /** The first turn's state when `show` read it. */
  turnState: Schema.optional(
    Schema.Literals([
      "completed",
      "dispatching",
      "failed",
      "interrupted",
      "outcome-unknown",
      "queued",
      "running",
    ]),
  ),
}).check(
  Schema.makeFilter(
    (value) => {
      if (
        (value.triggerKind === "manual" || value.triggerKind === "webhook") &&
        value.missed !== undefined
      )
        return false;
      if ((value.triggerKind === "event") !== (value.eventId !== undefined))
        return false;
      switch (value.outcome) {
        case "launching":
          return value.reason === undefined && value.turnId === undefined;
        case "started":
          return (
            value.reason === undefined &&
            value.sessionId !== undefined &&
            value.turnId !== undefined
          );
        case "skipped":
          return isSkipReason(value.reason) && value.sessionId === undefined;
        case "failed":
          return value.reason !== undefined && !isSkipReason(value.reason);
      }
    },
    { expected: "a fire whose outcome matches its reason, Session and turn" },
  ),
);

export const routineListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_ROUTINE_PAGE_SIZE, minimum: 1 }),
  ),
  projectId: Schema.optional(id),
  state: Schema.optional(routineStateEffectSchema),
});
export const routineListResultEffectSchema = Schema.Struct({
  items: Schema.Array(routineEffectSchema).check(
    Schema.isMaxLength(MAX_ROUTINE_PAGE_SIZE),
  ),
  method: Schema.Literal("routine.list"),
  nextCursor: Schema.optional(id),
});

export const routineShowParametersEffectSchema = Schema.Struct({
  routineId: routineIdentifier,
});
export const routineShowResultEffectSchema = Schema.Struct({
  /** Newest first. */
  fires: Schema.Array(routineFireEffectSchema).check(
    Schema.isMaxLength(MAX_ROUTINE_SHOWN_FIRES),
  ),
  method: Schema.Literal("routine.show"),
  routine: routineEffectSchema,
});

/** Every routine's fires, or one routine's, newest first. */
export const routineRunsParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_ROUTINE_PAGE_SIZE, minimum: 1 }),
  ),
  routineId: Schema.optional(routineIdentifier),
});
export const routineRunsResultEffectSchema = Schema.Struct({
  /** Newest first. */
  items: Schema.Array(routineFireEffectSchema).check(
    Schema.isMaxLength(MAX_ROUTINE_PAGE_SIZE),
  ),
  method: Schema.Literal("routine.runs"),
  nextCursor: Schema.optional(id),
});

const create = {
  commandId: id,
  name: displayNameEffectSchema,
  /** Creates the routine paused: it fires after a resume and not before. */
  paused: Schema.optional(Schema.Boolean),
  /** Runs before each time fire; an event schedule takes none. */
  precheck: Schema.optional(routinePrecheckEffectSchema),
  schedule: routineScheduleEffectSchema,
  template: routineTemplateEffectSchema,
};
const confirmation = { inputDigest: digest, proof };

export const routineCreatePreviewParametersEffectSchema = Schema.Struct(create);
export const routineCreateConfirmParametersEffectSchema = Schema.Struct({
  ...create,
  ...confirmation,
});

const issued = {
  ...confirmation,
  actorId: id,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
};

const expiresAfterIssue = Schema.makeFilter(
  (value: { readonly expiresAt: string; readonly issuedAt: string }) =>
    Date.parse(value.issuedAt) < Date.parse(value.expiresAt),
  { expected: "a preview that expires after it was issued" },
);

/**
 * The preview shows the id and the first fires the confirmation binds: one to
 * three for a time schedule (one for a once schedule), none for an event
 * schedule.
 */
export const routineCreatePreviewResultEffectSchema = Schema.Struct({
  ...create,
  ...issued,
  method: Schema.Literal("routine.create.preview"),
  nextFires: Schema.Array(recordedAtEffectSchema).check(
    Schema.isMaxLength(MAX_ROUTINE_PREVIEW_FIRES),
  ),
  /** The digest of the precheck's script files as the Workspace holds them; the confirmation binds it. */
  precheckDigest: Schema.optional(digest),
  routineId: routineIdentifier,
}).check(
  expiresAfterIssue,
  Schema.makeFilter(
    (value) =>
      (value.precheck === undefined) === (value.precheckDigest === undefined),
    { expected: "a precheck digest exactly when the routine has a precheck" },
  ),
  Schema.makeFilter(
    (value) => "event" in value.schedule === (value.nextFires.length === 0),
    {
      expected:
        "one to three next fires for a time schedule and none for an event schedule",
    },
  ),
);

const receiptMatches = (value: {
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly routine: typeof routineEffectSchema.Type;
}) =>
  value.receipt.target.type === ROUTINE_AGGREGATE_TYPE &&
  value.receipt.target.id === value.routine.id &&
  value.receipt.aggregateRevision === value.routine.revision;

export const routineCreateConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  method: Schema.Literal("routine.create.confirm"),
  receipt: commandReceiptEffectSchema,
  routine: routineEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.receipt.method === value.method &&
      value.routine.revision === "1",
    { expected: "a created routine matching its receipt" },
  ),
);

/** Pause, resume and the disable and run previews take the same compare-and-set input. */
const transitionFields = {
  commandId: id,
  expectedRevision: revision,
  routineId: routineIdentifier,
};
export const routineTransitionParametersEffectSchema =
  Schema.Struct(transitionFields);

/**
 * Disable ends the schedule for good and a run starts a Session, so the Node
 * previews either one and a person confirms.
 */
export const routineDisablePreviewParametersEffectSchema =
  routineTransitionParametersEffectSchema;
export const routineDisableConfirmParametersEffectSchema = Schema.Struct({
  ...transitionFields,
  ...confirmation,
});
export const routineRunConfirmParametersEffectSchema =
  routineDisableConfirmParametersEffectSchema;
/** The preview names the routine a person is about to disable or run. */
const transitionPreview = <TMethod extends string>(method: TMethod) =>
  Schema.Struct({
    ...transitionFields,
    ...issued,
    method: Schema.Literal(method),
    name: displayNameEffectSchema,
  }).check(expiresAfterIssue);
export const routineDisablePreviewResultEffectSchema = transitionPreview(
  "routine.disable.preview",
);
export const routineRunPreviewResultEffectSchema = transitionPreview(
  "routine.run.preview",
);
const transitionResult = <TMethod extends string>(
  method: TMethod,
  state: typeof routineStateEffectSchema.Type,
) =>
  Schema.Struct({
    delivery: Schema.Literals(["new", "duplicate"]),
    method: Schema.Literal(method),
    receipt: commandReceiptEffectSchema,
    routine: routineEffectSchema,
  }).check(
    Schema.makeFilter(
      (value) =>
        receiptMatches(value) &&
        value.receipt.method === method &&
        value.routine.state === state,
      { expected: `a ${state} routine matching its receipt` },
    ),
  );
export const routinePauseResultEffectSchema = transitionResult(
  "routine.pause",
  "paused",
);
export const routineResumeResultEffectSchema = transitionResult(
  "routine.resume",
  "active",
);
export const routineDisableConfirmResultEffectSchema = transitionResult(
  "routine.disable.confirm",
  "disabled",
);

/** The manual fire a confirmed run recorded; the scheduler's next tick launches it. */
export const routineRunConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  fire: routineFireEffectSchema,
  method: Schema.Literal("routine.run.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    ({ fire, receipt }) =>
      fire.triggerKind === "manual" &&
      fire.outcome === "launching" &&
      receipt.method === "routine.run.confirm" &&
      receipt.target.type === "routine_fire" &&
      receipt.target.id === fire.id,
    { expected: "a launching manual fire matching its receipt" },
  ),
);

/**
 * What an update may change on one routine: the prompt of its fires, its
 * schedule, its Agent and, for a routine that targets a Session, that target.
 * An absent field keeps its value, and a given one names a new value: the
 * Node refuses a value the routine already holds.
 */
const updateFields = {
  ...transitionFields,
  agentId: Schema.optional(agentIdentifierEffectSchema),
  prompt: Schema.optional(turnInputTextEffectSchema),
  schedule: Schema.optional(routineScheduleEffectSchema),
  sessionId: Schema.optional(id),
};
/** The fields an update names, in the order every result lists them. */
const UPDATE_FIELDS = ["agentId", "prompt", "schedule", "sessionId"] as const;
const namesOneField = Schema.makeFilter(
  (value: Readonly<Partial<Record<(typeof UPDATE_FIELDS)[number], unknown>>>) =>
    UPDATE_FIELDS.some((field) => value[field] !== undefined),
  {
    expected:
      "at least one of a prompt, a schedule, an Agent and a target Session",
  },
);
export const routineUpdatePreviewParametersEffectSchema =
  Schema.Struct(updateFields).check(namesOneField);
export const routineUpdateConfirmParametersEffectSchema = Schema.Struct({
  ...updateFields,
  ...confirmation,
}).check(namesOneField);

/**
 * The preview shows each field an update changes, before and after, and
 * changes nothing. A schedule change on an active routine also shows the next
 * fire it arms: the first slot of the new schedule after the preview, absent
 * for an event schedule and for a paused or disabled routine.
 */
export const routineUpdatePreviewResultEffectSchema = Schema.Struct({
  ...updateFields,
  ...issued,
  changes: Schema.Struct({
    agentId: Schema.optional(
      Schema.Struct({
        after: agentIdentifierEffectSchema,
        before: agentIdentifierEffectSchema,
      }),
    ),
    prompt: Schema.optional(
      Schema.Struct({
        after: turnInputTextEffectSchema,
        before: turnInputTextEffectSchema,
      }),
    ),
    schedule: Schema.optional(
      Schema.Struct({
        after: routineScheduleEffectSchema,
        before: routineScheduleEffectSchema,
        nextFireAt: Schema.optional(recordedAtEffectSchema),
      }),
    ),
    sessionId: Schema.optional(Schema.Struct({ after: id, before: id })),
  }),
  method: Schema.Literal("routine.update.preview"),
  name: displayNameEffectSchema,
}).check(
  expiresAfterIssue,
  Schema.makeFilter(
    (value) =>
      UPDATE_FIELDS.every(
        (field) =>
          (value[field] === undefined) === (value.changes[field] === undefined),
      ),
    { expected: "one change for each field the update names, and no other" },
  ),
);

/**
 * The updated routine, the fields the update changed and its receipt. The
 * result names the fields and never repeats a prompt beside the receipt.
 */
export const routineUpdateConfirmResultEffectSchema = Schema.Struct({
  changed: Schema.Array(Schema.Literals(UPDATE_FIELDS)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(UPDATE_FIELDS.length),
  ),
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("routine.update.confirm"),
  receipt: commandReceiptEffectSchema,
  routine: routineEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => receiptMatches(value) && value.receipt.method === value.method,
    { expected: "an updated routine matching its receipt" },
  ),
);

/** A move names the routine and the Project, of the same container, it goes to. */
const moveFields = { ...transitionFields, projectId: id };
export const routineMovePreviewParametersEffectSchema =
  Schema.Struct(moveFields);
export const routineMoveConfirmParametersEffectSchema = Schema.Struct({
  ...moveFields,
  ...confirmation,
});

/**
 * The preview names the Project a routine leaves and the one it goes to, and
 * what stays attached to it: its webhook triggers and the fires of its run
 * history. It changes nothing.
 */
export const routineMovePreviewResultEffectSchema = Schema.Struct({
  ...moveFields,
  ...issued,
  fromProjectId: id,
  method: Schema.Literal("routine.move.preview"),
  moves: Schema.Struct({
    fires: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    triggers: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  name: displayNameEffectSchema,
}).check(
  expiresAfterIssue,
  Schema.makeFilter((value) => value.fromProjectId !== value.projectId, {
    expected: "a destination Project other than the routine's own",
  }),
);

/** The moved routine, the Project it left and its receipt. */
export const routineMoveConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  fromProjectId: id,
  method: Schema.Literal("routine.move.confirm"),
  receipt: commandReceiptEffectSchema,
  routine: routineEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.receipt.method === value.method &&
      value.routine.template.projectId !== value.fromProjectId,
    { expected: "a routine moved to another Project, matching its receipt" },
  ),
);

const triggerIdentifier = id.check(Schema.isPattern(/^trigger_[a-f0-9]{32}$/u));

/**
 * A call fires when the value at `path` in its JSON body equals `equals`:
 * dot-separated object keys, no array indexes. Every filter of a trigger must
 * match.
 */
export const routineTriggerFilterEffectSchema = Schema.Struct({
  equals: Schema.Union([
    Schema.String.check(Schema.isMaxLength(128)),
    Schema.Int,
    Schema.Boolean,
  ]),
  path: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]{1,32}(?:\.[A-Za-z0-9_-]{1,32}){0,3}$/u),
  ),
});

const triggerFilters = Schema.Array(routineTriggerFilterEffectSchema).check(
  Schema.isMaxLength(MAX_ROUTINE_TRIGGER_FILTERS),
);
const triggerRate = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_ROUTINE_TRIGGER_RATE_PER_MINUTE,
    minimum: 1,
  }),
);

/**
 * A signed ingress for one Routine. The record names no secret: the Node keeps
 * the signing secret in its secret store and no operation returns it.
 */
export const routineTriggerEffectSchema = Schema.Struct({
  confirmedBy: id,
  createdAt: recordedAtEffectSchema,
  filters: triggerFilters,
  id: triggerIdentifier,
  ratePerMinute: triggerRate,
  revision,
  routineId: routineIdentifier,
  schemaVersion: Schema.Literal(ROUTINE_TRIGGER_SCHEMA_VERSION),
  state: Schema.Literals(["active", "disabled"]),
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
    { expected: "a trigger not updated before it was created" },
  ),
);

export const routineTriggerListParametersEffectSchema = Schema.Struct({
  routineId: routineIdentifier,
});
export const routineTriggerListResultEffectSchema = Schema.Struct({
  method: Schema.Literal("routine.trigger.list"),
  /** Newest first. */
  triggers: Schema.Array(routineTriggerEffectSchema).check(
    Schema.isMaxLength(MAX_ROUTINE_TRIGGERS_SHOWN),
  ),
});

const triggerCreate = {
  commandId: id,
  filters: triggerFilters,
  ratePerMinute: triggerRate,
  routineId: routineIdentifier,
};
export const routineTriggerCreatePreviewParametersEffectSchema =
  Schema.Struct(triggerCreate);
/** The secret rides the confirmation alone, so no preview or stored preview holds it. */
export const routineTriggerCreateConfirmParametersEffectSchema = Schema.Struct({
  ...triggerCreate,
  ...confirmation,
  /** One line of 32 to 256 printable ASCII characters. */
  signingSecret: Schema.String.check(Schema.isPattern(/^[!-~]{32,256}$/u)),
});
export const routineTriggerCreatePreviewResultEffectSchema = Schema.Struct({
  ...triggerCreate,
  ...issued,
  method: Schema.Literal("routine.trigger.create.preview"),
  triggerId: triggerIdentifier,
}).check(expiresAfterIssue);

const triggerReceiptMatches = (value: {
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly trigger: typeof routineTriggerEffectSchema.Type;
}) =>
  value.receipt.target.type === "routine_trigger" &&
  value.receipt.target.id === value.trigger.id &&
  value.receipt.aggregateRevision === value.trigger.revision;

export const routineTriggerCreateConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  method: Schema.Literal("routine.trigger.create.confirm"),
  receipt: commandReceiptEffectSchema,
  trigger: routineTriggerEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      triggerReceiptMatches(value) &&
      value.receipt.method === value.method &&
      value.trigger.revision === "1" &&
      value.trigger.state === "active",
    { expected: "a created trigger matching its receipt" },
  ),
);

export const routineTriggerDisableParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  triggerId: triggerIdentifier,
});
export const routineTriggerDisableResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("routine.trigger.disable"),
  receipt: commandReceiptEffectSchema,
  trigger: routineTriggerEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      triggerReceiptMatches(value) &&
      value.receipt.method === value.method &&
      value.trigger.state === "disabled",
    { expected: "a disabled trigger matching its receipt" },
  ),
);

export const routineRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("routine.list"),
    parameters: routineListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.show"),
    parameters: routineShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.runs"),
    parameters: routineRunsParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.create.preview"),
    parameters: routineCreatePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.create.confirm"),
    parameters: routineCreateConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.pause"),
    parameters: routineTransitionParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.resume"),
    parameters: routineTransitionParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.disable.preview"),
    parameters: routineDisablePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.disable.confirm"),
    parameters: routineDisableConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.run.preview"),
    parameters: routineTransitionParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.run.confirm"),
    parameters: routineRunConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.update.preview"),
    parameters: routineUpdatePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.update.confirm"),
    parameters: routineUpdateConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.move.preview"),
    parameters: routineMovePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.move.confirm"),
    parameters: routineMoveConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.trigger.list"),
    parameters: routineTriggerListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.trigger.create.preview"),
    parameters: routineTriggerCreatePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.trigger.create.confirm"),
    parameters: routineTriggerCreateConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("routine.trigger.disable"),
    parameters: routineTriggerDisableParametersEffectSchema,
  }),
]);
export const routineResultEffectSchema = Schema.Union([
  routineListResultEffectSchema,
  routineShowResultEffectSchema,
  routineRunsResultEffectSchema,
  routineCreatePreviewResultEffectSchema,
  routineCreateConfirmResultEffectSchema,
  routinePauseResultEffectSchema,
  routineResumeResultEffectSchema,
  routineDisablePreviewResultEffectSchema,
  routineDisableConfirmResultEffectSchema,
  routineRunPreviewResultEffectSchema,
  routineRunConfirmResultEffectSchema,
  routineUpdatePreviewResultEffectSchema,
  routineUpdateConfirmResultEffectSchema,
  routineMovePreviewResultEffectSchema,
  routineMoveConfirmResultEffectSchema,
  routineTriggerListResultEffectSchema,
  routineTriggerCreatePreviewResultEffectSchema,
  routineTriggerCreateConfirmResultEffectSchema,
  routineTriggerDisableResultEffectSchema,
]);
