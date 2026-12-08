import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";

/**
 * The receipt target of a Session's background-job command: the Session's
 * own background stream, apart from its revision, so a mark or a stop never
 * moves the revision a person's settings change compares.
 */
export const SESSION_BACKGROUND_TARGET_TYPE = "session-background" as const;

/** The most jobs one `session.background.list` returns: running ones first, then the newest ended ones. */
export const MAX_SESSION_BACKGROUND_JOBS = 32;

/** The most characters a job's label keeps; the Node cuts a longer one. */
export const MAX_SESSION_BACKGROUND_LABEL_LENGTH = 200;

/**
 * What a background job is: a shell command, a watch that reports on
 * something, or any other task the harness runs on its own
 * (a subagent, a workflow).
 */
export const SESSION_BACKGROUND_JOB_KINDS = [
  "shell",
  "monitor",
  "task",
] as const;

/** Where a job stands; a `running` job alone keeps its Session working. */
export const SESSION_BACKGROUND_JOB_STATES = [
  "running",
  "completed",
  "failed",
  "stopped",
] as const;

const label = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      value.length <= MAX_SESSION_BACKGROUND_LABEL_LENGTH &&
      !hasControlCharacter(value),
    {
      expected: `a label of 1 to ${String(MAX_SESSION_BACKGROUND_LABEL_LENGTH)} characters without control characters`,
    },
  ),
);

/**
 * One job a Session's harness started that outlives the turn that started
 * it. `marked` says the Session waits on it (`session.background.mark`);
 * `stoppable` says this harness can stop this one job alone.
 */
export const sessionBackgroundJobEffectSchema = Schema.Struct({
  endedAt: Schema.optional(at),
  id,
  kind: Schema.Literals(SESSION_BACKGROUND_JOB_KINDS),
  label,
  marked: Schema.Boolean,
  startedAt: at,
  state: Schema.Literals(SESSION_BACKGROUND_JOB_STATES),
  stoppable: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (job) =>
      (job.state === "running") === (job.endedAt === undefined) &&
      (job.state === "running" || !job.stoppable),
    {
      expected:
        "an end time on an ended job alone, and a stop offered on a running job alone",
    },
  ),
);

export const sessionBackgroundListParametersEffectSchema = Schema.Struct({
  sessionId: id,
});

/**
 * A Session's background jobs as its live harness reports them now.
 * `observed` is false when no harness of this Session runs on this Node, so
 * the Node sees no job; that never claims none runs.
 */
export const sessionBackgroundListResultEffectSchema = Schema.Struct({
  jobs: Schema.Array(sessionBackgroundJobEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_BACKGROUND_JOBS),
  ),
  method: Schema.Literal("session.background.list"),
  observed: Schema.Boolean,
  observedAt: at,
  sessionId: id,
}).check(
  Schema.makeFilter((result) => result.observed || result.jobs.length === 0, {
    expected: "no job when the Node observes no harness of the Session",
  }),
);

const jobCommand = { commandId: id, jobId: id, sessionId: id };

const receiptOf = (method: string) =>
  Schema.makeFilter(
    (result: {
      readonly receipt: typeof commandReceiptEffectSchema.Type;
      readonly sessionId: string;
    }) =>
      result.receipt.method === method &&
      result.receipt.target.type === SESSION_BACKGROUND_TARGET_TYPE &&
      result.receipt.target.id === result.sessionId,
    { expected: `a ${method} receipt for the Session's background jobs` },
  );

/** A Session marks itself as waiting on one of its own running jobs. */
export const sessionBackgroundMarkParametersEffectSchema =
  Schema.Struct(jobCommand);

export const sessionBackgroundMarkResultEffectSchema = Schema.Struct({
  ...jobCommand,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.background.mark"),
  receipt: commandReceiptEffectSchema,
}).check(receiptOf("session.background.mark"));

/** What a cancel preview seals and its confirmation repeats. */
const cancelConfirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: at,
};

/** A person previews the stop of one running job, then confirms that exact preview. */
export const sessionBackgroundCancelPreviewParametersEffectSchema =
  Schema.Struct(jobCommand);

/** The job a confirmation would stop, sealed for it. */
export const sessionBackgroundCancelPreviewResultEffectSchema = Schema.Struct({
  ...jobCommand,
  ...cancelConfirmation,
  job: sessionBackgroundJobEffectSchema,
  method: Schema.Literal("session.background.cancel.preview"),
}).check(
  Schema.makeFilter(
    (result) =>
      result.job.id === result.jobId &&
      result.job.state === "running" &&
      result.job.stoppable,
    { expected: "the running, stoppable job the preview names" },
  ),
);

export const sessionBackgroundCancelConfirmParametersEffectSchema =
  Schema.Struct({ ...jobCommand, ...cancelConfirmation });

/**
 * The harness took the stop of that one job. The job's end reaches the
 * list once the harness reports it.
 */
export const sessionBackgroundCancelConfirmResultEffectSchema = Schema.Struct({
  ...jobCommand,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.background.cancel.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(receiptOf("session.background.cancel.confirm"));

/** The four background-job requests a Node takes. */
export const sessionBackgroundRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.background.list"),
    parameters: sessionBackgroundListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.background.mark"),
    parameters: sessionBackgroundMarkParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.background.cancel.preview"),
    parameters: sessionBackgroundCancelPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.background.cancel.confirm"),
    parameters: sessionBackgroundCancelConfirmParametersEffectSchema,
  }),
]);

/** Their results. */
export const sessionBackgroundResultEffectSchema = Schema.Union([
  sessionBackgroundListResultEffectSchema,
  sessionBackgroundMarkResultEffectSchema,
  sessionBackgroundCancelPreviewResultEffectSchema,
  sessionBackgroundCancelConfirmResultEffectSchema,
]);
