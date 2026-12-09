import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  MAX_TRIGGER_CANCEL,
  MAX_TRIGGER_EVERY_MINUTES,
  MAX_TRIGGER_EXPIRY_MINUTES,
  MAX_TRIGGER_FIRES,
  MAX_TRIGGER_LIST,
  MAX_TRIGGER_NOTE_LENGTH,
  MIN_TRIGGER_EVERY_MINUTES,
  TRIGGER_AGGREGATE_TYPE,
  TRIGGER_DELIVERIES,
  TRIGGER_FIRE_OUTCOMES,
  TRIGGER_ID_PATTERN,
  TRIGGER_ORIGINS,
  TRIGGER_SHOW_FIRES,
  TRIGGER_STATES,
} from "./policy.js";
import {
  PULL_REQUEST_TRIGGER_TOPICS,
  SESSION_TRIGGER_TOPICS,
  TIME_TRIGGER_TOPICS,
  TRIGGER_SOURCES,
} from "./sources.js";

/** A UTC instant to the millisecond, as `Date#toISOString` writes it, so two instants compare as text. */
const instantEffectSchema = recordedAtEffectSchema.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
);

export const triggerIdEffectSchema = Schema.String.check(
  Schema.isPattern(TRIGGER_ID_PATTERN),
);

const sourceEffectSchema = Schema.Literals(TRIGGER_SOURCES);
const sessionTopicEffectSchema = Schema.Literals(SESSION_TRIGGER_TOPICS);
const pullRequestTopicEffectSchema = Schema.Literals(
  PULL_REQUEST_TRIGGER_TOPICS,
);
const topicEffectSchema = Schema.Literals([
  ...SESSION_TRIGGER_TOPICS,
  ...TIME_TRIGGER_TOPICS,
  ...PULL_REQUEST_TRIGGER_TOPICS,
]);
const stateEffectSchema = Schema.Literals(TRIGGER_STATES);
const deliveryEffectSchema = Schema.Literals(TRIGGER_DELIVERIES);
const firesEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_TRIGGER_FIRES, minimum: 1 }),
);
const everyMinutesEffectSchema = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_TRIGGER_EVERY_MINUTES,
    minimum: MIN_TRIGGER_EVERY_MINUTES,
  }),
);
const noteEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_TRIGGER_NOTE_LENGTH),
  Schema.makeFilter((note: string) => !hasControlCharacter(note), {
    expected: "a note without control characters",
  }),
);
const codeEffectSchema = Schema.String.check(Schema.isBetweenLength(1, 64));

/** What a `session` trigger watches: another Session of the same Project on this Node. */
const sessionTargetEffectSchema = Schema.Struct({ sessionId: id });

/** What a `pull_request` trigger watches: a pull request link of its Project on this Node. */
const pullRequestTargetEffectSchema = Schema.Struct({ linkId: id });

/** When a `time` trigger is due: at one instant, or every `everyMinutes` from its create. */
export const triggerScheduleEffectSchema = Schema.Union([
  Schema.Struct({ at: instantEffectSchema }),
  Schema.Struct({ everyMinutes: everyMinutesEffectSchema }),
]);

/**
 * What every create names: the Session the trigger wakes, a unique command
 * ID, and optionally how a fire reaches it, how long it stays armed and a
 * note the wake repeats.
 */
const createFields = {
  commandId: id,
  delivery: Schema.optional(deliveryEffectSchema),
  expiresInMinutes: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_TRIGGER_EXPIRY_MINUTES, minimum: 1 }),
    ),
  ),
  note: Schema.optional(noteEffectSchema),
  sessionId: id,
};

const uniqueTopics = (topics: readonly string[]) =>
  new Set(topics).size === topics.length;

/**
 * A `session` trigger fires once by default; `repeat` keeps it armed for
 * `maxFires` fires (20 when it names none). `maxFires` above one needs
 * `repeat`.
 */
const sessionCreateEffectSchema = Schema.Struct({
  ...createFields,
  maxFires: Schema.optional(firesEffectSchema),
  repeat: Schema.optional(Schema.Boolean),
  source: Schema.Literal("session"),
  target: sessionTargetEffectSchema,
  topics: Schema.Array(sessionTopicEffectSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter(uniqueTopics, { expected: "distinct topics" }),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      value.repeat === true ||
      value.maxFires === undefined ||
      value.maxFires === 1,
    { expected: "maxFires above one only with repeat" },
  ),
);

/**
 * A `time` trigger is due `at` one instant, once, or every `everyMinutes`
 * from its create, for `maxFires` slots (20 when it names none). A slot the
 * Node missed while down fires once when it starts, never once per
 * missed slot.
 */
const timeCreateEffectSchema = Schema.Struct({
  ...createFields,
  at: Schema.optional(instantEffectSchema),
  everyMinutes: Schema.optional(everyMinutesEffectSchema),
  maxFires: Schema.optional(firesEffectSchema),
  source: Schema.Literal("time"),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.at === undefined) !== (value.everyMinutes === undefined) &&
      (value.maxFires === undefined || value.everyMinutes !== undefined),
    {
      expected:
        "one of at and everyMinutes, and maxFires only with everyMinutes",
    },
  ),
);

/**
 * A `pull_request` trigger fires once by default on one of its topics;
 * `repeat` keeps it armed for `maxFires` fires (20 when it names none).
 * `until: "merged"` waits on the pull request until it merges: it repeats
 * for up to 100 fires, stays armed seven days unless it names another
 * expiry, and takes every topic unless it names some. A merge or a close
 * ends every trigger on the pull request.
 */
const pullRequestCreateEffectSchema = Schema.Struct({
  ...createFields,
  maxFires: Schema.optional(firesEffectSchema),
  repeat: Schema.optional(Schema.Boolean),
  source: Schema.Literal("pull_request"),
  target: pullRequestTargetEffectSchema,
  topics: Schema.optional(
    Schema.Array(pullRequestTopicEffectSchema).check(
      Schema.isMinLength(1),
      Schema.makeFilter(uniqueTopics, { expected: "distinct topics" }),
    ),
  ),
  until: Schema.optional(Schema.Literal("merged")),
}).check(
  Schema.makeFilter(
    (value) =>
      value.until === undefined
        ? value.topics !== undefined &&
          (value.repeat === true ||
            value.maxFires === undefined ||
            value.maxFires === 1)
        : value.maxFires === undefined,
    {
      expected:
        "topics unless until, maxFires above one only with repeat, and no maxFires with until",
    },
  ),
);

export const triggerCreateParametersEffectSchema = Schema.Union([
  sessionCreateEffectSchema,
  timeCreateEffectSchema,
  pullRequestCreateEffectSchema,
]);

/** An ID a tool lists as plain text: the Node checks its shape on each call. */
const toolIdEffectSchema = Schema.String;

/**
 * The input a Session's create tool lists: every source's fields by name in
 * one object, since a tool's input is one object, with IDs as plain text and
 * the instant's one pattern. The Node checks each call against
 * `triggerCreateParametersEffectSchema`.
 */
export const triggerCreateToolInputEffectSchema = Schema.Struct({
  ...createFields,
  at: Schema.optional(
    Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
    ),
  ),
  commandId: toolIdEffectSchema,
  everyMinutes: Schema.optional(everyMinutesEffectSchema),
  maxFires: Schema.optional(firesEffectSchema),
  repeat: Schema.optional(Schema.Boolean),
  sessionId: toolIdEffectSchema,
  source: sourceEffectSchema,
  target: Schema.optional(
    Schema.Struct({
      linkId: Schema.optional(toolIdEffectSchema),
      sessionId: Schema.optional(toolIdEffectSchema),
    }),
  ),
  topics: Schema.optional(
    Schema.Array(
      Schema.Literals([
        ...SESSION_TRIGGER_TOPICS,
        ...PULL_REQUEST_TRIGGER_TOPICS,
      ]),
    ),
  ),
  until: Schema.optional(Schema.Literal("merged")),
});

/** The input a Session's cancel tool lists, its IDs as plain text. */
export const triggerCancelToolInputEffectSchema = Schema.Struct({
  commandId: toolIdEffectSchema,
  triggerIds: Schema.Array(toolIdEffectSchema).check(
    Schema.isBetweenLength(1, MAX_TRIGGER_CANCEL),
  ),
});

/** The input a Session's list tool lists: its own Session's triggers by default, so it names no Session. */
export const triggerListToolInputEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_TRIGGER_LIST, minimum: 1 }),
    ),
  ),
  projectId: Schema.optional(toolIdEffectSchema),
  state: Schema.optional(stateEffectSchema),
});

/** One trigger as a read returns it. */
export const triggerEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  createdBy: id,
  delivery: deliveryEffectSchema,
  expiresAt: recordedAtEffectSchema,
  firesUsed: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_TRIGGER_FIRES, minimum: 0 }),
  ),
  maxFires: firesEffectSchema,
  /** When an armed `time` trigger is due next. */
  nextDueAt: Schema.optional(recordedAtEffectSchema),
  note: Schema.optional(noteEffectSchema),
  origin: Schema.Literals(TRIGGER_ORIGINS),
  projectId: Schema.optional(id),
  schedule: Schema.optional(triggerScheduleEffectSchema),
  sessionId: id,
  source: sourceEffectSchema,
  state: stateEffectSchema,
  stateReason: Schema.optional(codeEffectSchema),
  target: Schema.optional(
    Schema.Union([sessionTargetEffectSchema, pullRequestTargetEffectSchema]),
  ),
  topics: Schema.Array(topicEffectSchema).check(Schema.isBetweenLength(1, 16)),
  triggerId: triggerIdEffectSchema,
  updatedAt: recordedAtEffectSchema,
});

/** One event a trigger matched. */
export const triggerFireEffectSchema = Schema.Struct({
  /** The event's stable key: the turn, the request or the due slot. A key fires a trigger once. */
  eventKey: Schema.String.check(Schema.isBetweenLength(1, 256)),
  occurredAt: recordedAtEffectSchema,
  outcome: Schema.Literals(TRIGGER_FIRE_OUTCOMES),
  refusalCode: Schema.optional(codeEffectSchema),
  topic: topicEffectSchema,
});

/** The payload of every `trigger.*` event: identifiers, the state and the topic a fire matched. */
export const triggerChangedEffectSchema = Schema.Struct({
  sessionId: id,
  state: stateEffectSchema,
  topic: Schema.optional(topicEffectSchema),
  triggerIds: Schema.Array(triggerIdEffectSchema).check(
    Schema.isBetweenLength(1, MAX_TRIGGER_CANCEL),
  ),
});

const receiptBound = <
  TValue extends {
    readonly commandId: string;
    readonly method: string;
    readonly receipt: {
      readonly commandId: string;
      readonly method: string;
      readonly target: { readonly id: string; readonly type: string };
    };
  },
>(
  sessionIdOf: (value: TValue) => string | undefined,
) =>
  Schema.makeFilter(
    (value: TValue) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === TRIGGER_AGGREGATE_TYPE &&
      value.receipt.target.id === sessionIdOf(value),
    { expected: "a result bound to its receipt on the Session's triggers" },
  );

const commandResultFields = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};

export const triggerCreateResultEffectSchema = Schema.Struct({
  ...commandResultFields,
  method: Schema.Literal("trigger.create"),
  trigger: triggerEffectSchema,
}).check(receiptBound((value) => value.trigger.sessionId));

/** The triggers of one Session or one Project, newest first; with neither, every trigger on the Node. */
export const triggerListParametersEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_TRIGGER_LIST, minimum: 1 }),
    ),
  ),
  projectId: Schema.optional(id),
  sessionId: Schema.optional(id),
  state: Schema.optional(stateEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => value.projectId === undefined || value.sessionId === undefined,
    { expected: "at most one of projectId and sessionId" },
  ),
);

export const triggerListResultEffectSchema = Schema.Struct({
  items: Schema.Array(triggerEffectSchema).check(
    Schema.isMaxLength(MAX_TRIGGER_LIST),
  ),
  method: Schema.Literal("trigger.list"),
});

export const triggerShowParametersEffectSchema = Schema.Struct({
  triggerId: triggerIdEffectSchema,
});

export const triggerShowResultEffectSchema = Schema.Struct({
  /** The newest fires, newest first. */
  fires: Schema.Array(triggerFireEffectSchema).check(
    Schema.isMaxLength(TRIGGER_SHOW_FIRES),
  ),
  method: Schema.Literal("trigger.show"),
  trigger: triggerEffectSchema,
});

/** Cancels exact triggers of one Session; a trigger no longer armed keeps its state. */
export const triggerCancelParametersEffectSchema = Schema.Struct({
  commandId: id,
  triggerIds: Schema.Array(triggerIdEffectSchema).check(
    Schema.isBetweenLength(1, MAX_TRIGGER_CANCEL),
    Schema.makeFilter(uniqueTopics, { expected: "distinct trigger IDs" }),
  ),
});

export const triggerCancelResultEffectSchema = Schema.Struct({
  ...commandResultFields,
  method: Schema.Literal("trigger.cancel"),
  /** Each named trigger as it stands after the cancel. */
  triggers: Schema.Array(triggerEffectSchema).check(
    Schema.isBetweenLength(1, MAX_TRIGGER_CANCEL),
  ),
}).check(
  receiptBound(({ triggers }) =>
    triggers.every(({ sessionId }) => sessionId === triggers[0]?.sessionId)
      ? triggers[0]?.sessionId
      : undefined,
  ),
);

export const triggerRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("trigger.create"),
    parameters: triggerCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("trigger.list"),
    parameters: triggerListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("trigger.show"),
    parameters: triggerShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("trigger.cancel"),
    parameters: triggerCancelParametersEffectSchema,
  }),
]);

export const triggerResultEffectSchema = Schema.Union([
  triggerCreateResultEffectSchema,
  triggerListResultEffectSchema,
  triggerShowResultEffectSchema,
  triggerCancelResultEffectSchema,
]);
