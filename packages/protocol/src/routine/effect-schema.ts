import * as Schema from "effect/Schema";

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
  agentIdentifierEffectSchema,
  sessionExecutorKindEffectSchema,
} from "../session/effect-schema.js";
import {
  turnFailureReasonEffectSchema,
  turnInputTextEffectSchema,
} from "../turn/effect-schema.js";

import {
  MAX_ROUTINE_PAGE_SIZE,
  MAX_ROUTINE_PREVIEW_FIRES,
  MAX_ROUTINE_SHOWN_FIRES,
  MAX_ROUTINE_TRIGGER_FILTERS,
  MAX_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  MAX_ROUTINE_TRIGGERS_SHOWN,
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

export const routineScheduleEffectSchema = Schema.Struct({
  expression: cronExpressionEffectSchema,
  timezone: timezoneEffectSchema,
});

/**
 * What each fire does. By default it creates one Session of the Project, with
 * this first turn. An Agent supplies the whole route, so it excludes the
 * executor, Connection and model, as `session.create` does; such a fire runs
 * the Agent's current revision, and its Session records which one. Mode
 * `continue` sends the prompt to the Agent's home Session and creates none, so
 * it needs an Agent. That fire runs the Agent revision its home Session already
 * runs, so a new home Session is how an Agent change takes effect. An absent
 * mode is `new`.
 */
export const routineTemplateEffectSchema = Schema.Struct({
  agentId: Schema.optional(agentIdentifierEffectSchema),
  connectionId: Schema.optional(id),
  executor: Schema.optional(sessionExecutorKindEffectSchema),
  mode: Schema.optional(Schema.Literals(["new", "continue"])),
  model: Schema.optional(connectionModelIdEffectSchema),
  projectId: id,
  prompt: turnInputTextEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.agentId === undefined
        ? value.mode !== "continue" &&
          (value.connectionId !== undefined || value.executor !== undefined) &&
          (value.model === undefined || value.connectionId !== undefined)
        : value.connectionId === undefined &&
          value.executor === undefined &&
          value.model === undefined,
    {
      expected:
        "an Agent alone, or an executor or a Connection for the Session, a model only with a Connection, and the continue mode only with an Agent",
    },
  ),
);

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
  /** Present while the schedule is active. */
  nextFireAt: Schema.optional(recordedAtEffectSchema),
  revision,
  schedule: routineScheduleEffectSchema,
  schemaVersion: Schema.Literal(ROUTINE_SCHEMA_VERSION),
  state: routineStateEffectSchema,
  template: routineTemplateEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.state === "active") === (value.nextFireAt !== undefined) &&
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
    { expected: "a next fire exactly while the routine is active" },
  ),
);

/**
 * One scheduled slot, one manual run or one signed webhook call, and its outcome: `launching` while
 * the Node creates the Session, `started` after the first turn lands,
 * `skipped` for an overlap and `failed` with a typed reason. `missed` counts
 * the earlier slots a Node outage folded into this catch-up fire. A manual or
 * webhook fire's `scheduledAt` is when the Node recorded it.
 */
export const routineFireEffectSchema = Schema.Struct({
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
  triggerKind: Schema.Literals(["cron", "manual", "webhook"]),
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
      if (value.triggerKind !== "cron" && value.missed !== undefined)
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
          return value.reason === "overlap" && value.sessionId === undefined;
        case "failed":
          return value.reason !== undefined && value.reason !== "overlap";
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

const create = {
  commandId: id,
  name: displayNameEffectSchema,
  /** Creates the routine paused: it fires after a resume and not before. */
  paused: Schema.optional(Schema.Boolean),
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

/** The preview shows the id and the first fires the confirmation binds. */
export const routineCreatePreviewResultEffectSchema = Schema.Struct({
  ...create,
  ...issued,
  method: Schema.Literal("routine.create.preview"),
  nextFires: Schema.Array(recordedAtEffectSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_ROUTINE_PREVIEW_FIRES),
  ),
  routineId: routineIdentifier,
}).check(expiresAfterIssue);

const receiptMatches = (value: {
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly routine: typeof routineEffectSchema.Type;
}) =>
  value.receipt.target.type === "routine" &&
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
  routineCreatePreviewResultEffectSchema,
  routineCreateConfirmResultEffectSchema,
  routinePauseResultEffectSchema,
  routineResumeResultEffectSchema,
  routineDisablePreviewResultEffectSchema,
  routineDisableConfirmResultEffectSchema,
  routineRunPreviewResultEffectSchema,
  routineRunConfirmResultEffectSchema,
  routineTriggerListResultEffectSchema,
  routineTriggerCreatePreviewResultEffectSchema,
  routineTriggerCreateConfirmResultEffectSchema,
  routineTriggerDisableResultEffectSchema,
]);
