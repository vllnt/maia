import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_BACKGROUND_TARGET_TYPE,
  type SessionBackgroundJob,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { markSessionActivity } from "../activity/index.js";
import type { PreviewProofs } from "../preview-proof/index.js";

type Parameters<TMethod extends string> = Extract<
  LocalNodeRequestPayload,
  { readonly method: TMethod }
>["parameters"];
type Result<TMethod extends string> = Extract<
  LocalNodeSuccessResult,
  { readonly method: TMethod }
>;
export type MarkParameters = Parameters<"session.background.mark">;
export type MarkResult = Result<"session.background.mark">;
export type CancelPreviewParameters =
  Parameters<"session.background.cancel.preview">;
export type CancelPreviewResult = Result<"session.background.cancel.preview">;
export type CancelConfirmParameters =
  Parameters<"session.background.cancel.confirm">;
export type CancelConfirmResult = Result<"session.background.cancel.confirm">;

const MARK_METHOD = "session.background.mark";
const CANCEL_METHOD = "session.background.cancel.confirm";

/** A preview stays confirmable this long; a person confirms within it. */
const PREVIEW_TTL_MS = 30_000;

/** The job IDs a Session marked itself as waiting on. */
export const readBackgroundMarks = (
  database: DatabaseSync,
  sessionId: string,
): ReadonlySet<string> =>
  new Set(
    database
      .prepare(
        "SELECT job_id AS jobId FROM session_background_marks WHERE session_id = ?",
      )
      .all(sessionId)
      .flatMap(({ jobId }) => (typeof jobId === "string" ? [jobId] : [])),
  );

/**
 * Drops the Session's marks on every job but `keep`, the jobs that still
 * hold its wait, and settles its status when one went.
 */
export const keepBackgroundMarks = (
  { database, now }: { readonly database: DatabaseSync; readonly now: string },
  sessionId: string,
  keep: readonly string[],
): void => {
  const kept = new Set(keep);
  const spent = [...readBackgroundMarks(database, sessionId)].filter(
    (jobId) => !kept.has(jobId),
  );
  if (spent.length === 0) return;
  inImmediateTransaction(database, () => {
    const drop = database.prepare(
      "DELETE FROM session_background_marks WHERE session_id = ? AND job_id = ?",
    );
    spent.forEach((jobId) => {
      drop.run(sessionId, jobId);
    });
    markSessionActivity(database, sessionId, now);
  });
};

/**
 * Drops every mark the previous Node left: no harness outlived it, so no job
 * holds a Session's wait, and each marked Session settles its status.
 */
export const clearBackgroundMarks = (
  database: DatabaseSync,
  now: string,
): void => {
  const sessionIds = database
    .prepare(
      "SELECT DISTINCT session_id AS sessionId FROM session_background_marks",
    )
    .all()
    .flatMap(({ sessionId }) =>
      typeof sessionId === "string" ? [sessionId] : [],
    );
  if (sessionIds.length === 0) return;
  inImmediateTransaction(database, () => {
    database.exec("DELETE FROM session_background_marks");
    sessionIds.forEach((sessionId) => {
      markSessionActivity(database, sessionId, now);
    });
  });
};

/** What names one job command: its command, Session and job. */
type JobCommand = {
  readonly commandId: string;
  readonly jobId: string;
  readonly sessionId: string;
};

/** The receipt identity of one job command: the operation, actor, command, Session and job. */
const identityOf = (method: string, actorId: string, input: JobCommand) => ({
  actorId,
  commandId: input.commandId,
  method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-background/command/v1",
        actorId,
        method,
        input.commandId,
        input.sessionId,
        input.jobId,
      ]),
    )
    .digest("hex"),
});

/** The event each job command records. */
const EVENT_OF = {
  [CANCEL_METHOD]: "session.background.cancelled",
  [MARK_METHOD]: "session.background.marked",
} as const;

/** Who writes a job command, through which connection, and when. */
type Writer = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};

/** Commits one job command's receipt and event on the Session's background stream, in the open transaction. */
const commitJobCommand = <
  TMethod extends typeof CANCEL_METHOD | typeof MARK_METHOD,
>(
  { actorId, database, now }: Writer,
  method: TMethod,
  input: JobCommand,
) =>
  answerOf(
    method,
    input,
    commitCommandInCurrentTransaction(
      database,
      {
        ...identityOf(method, actorId, input),
        aggregateId: input.sessionId,
        aggregateType: SESSION_BACKGROUND_TARGET_TYPE,
        eventPayloadJson: JSON.stringify({ jobId: input.jobId }),
        eventType: EVENT_OF[method],
        resultJson: JSON.stringify({ jobId: input.jobId }),
        targetId: input.sessionId,
        targetType: SESSION_BACKGROUND_TARGET_TYPE,
      },
      now,
    ),
  );

const answerOf = <TMethod extends typeof CANCEL_METHOD | typeof MARK_METHOD>(
  method: TMethod,
  input: JobCommand,
  persisted: PersistedCommandResult,
) => ({
  commandId: input.commandId,
  delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
  jobId: input.jobId,
  method,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
  sessionId: input.sessionId,
});

const sessionExists = (database: DatabaseSync, sessionId: string): boolean =>
  database
    .prepare("SELECT 1 AS found FROM sessions WHERE session_id = ?")
    .get(sessionId) !== undefined;

/**
 * Marks the Session as waiting on one of its running jobs, under a receipt
 * on its background stream, and settles its status to working. A command ID
 * already used returns its first receipt, even once the job ended.
 */
export const markBackgroundJob = (
  writer: Writer,
  parameters: MarkParameters,
  running: boolean,
): MarkResult =>
  inImmediateTransaction(writer.database, () => {
    const { actorId, database, now } = writer;
    const existing = findPersistedCommand(
      database,
      identityOf(MARK_METHOD, actorId, parameters),
    );
    if (existing !== undefined)
      return answerOf(MARK_METHOD, parameters, existing);
    if (!running || !sessionExists(database, parameters.sessionId))
      throw makeNodeRuntimeError(
        "resource_not_found",
        "This Session runs no such background job now.",
      );
    database
      .prepare(
        `INSERT INTO session_background_marks(session_id, job_id, command_id, marked_at)
         VALUES (?, ?, ?, ?) ON CONFLICT(session_id, job_id) DO NOTHING`,
      )
      .run(parameters.sessionId, parameters.jobId, parameters.commandId, now);
    markSessionActivity(database, parameters.sessionId, now);
    return commitJobCommand(writer, MARK_METHOD, parameters);
  });

/** What a cancel preview binds and its confirmation repeats: the operation, actor, command, Session and job. */
const cancelDigest = (actorId: string, input: JobCommand): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      jobId: input.jobId,
      method: CANCEL_METHOD,
      sessionId: input.sessionId,
    }),
  );

const proofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;

/** The job a confirmation would stop, sealed for that actor and command; nothing changes. */
export const previewBackgroundCancel = (
  context: {
    readonly actorId: string;
    readonly now: string;
    readonly previewProofs: PreviewProofs;
  },
  input: CancelPreviewParameters,
  job: SessionBackgroundJob,
): CancelPreviewResult => {
  const validUntil = new Date(
    Date.parse(context.now) + PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = cancelDigest(context.actorId, input);
  return {
    ...input,
    inputDigest,
    job,
    method: "session.background.cancel.preview",
    proof: context.previewProofs.seal(proofBinding(inputDigest, validUntil)),
    validUntil,
  };
};

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The stop confirmation no longer matches its preview or has expired.",
  );

/**
 * The first answer of a confirmation already taken, or undefined when this
 * one is new and repeats a live preview this Node minted; anything else is
 * refused before the Node asks the harness to stop the job.
 */
export const admitBackgroundCancel = (
  context: {
    readonly actorId: string;
    readonly database: DatabaseSync;
    readonly now: string;
    readonly previewProofs: PreviewProofs;
  },
  input: CancelConfirmParameters,
): CancelConfirmResult | undefined => {
  if (input.inputDigest !== cancelDigest(context.actorId, input))
    throw noMatch();
  const existing = findPersistedCommand(
    context.database,
    identityOf(CANCEL_METHOD, context.actorId, input),
  );
  if (existing !== undefined) return answerOf(CANCEL_METHOD, input, existing);
  const minted = context.previewProofs.matches(
    proofBinding(input.inputDigest, input.validUntil),
    input.proof,
  );
  if (!minted || Date.parse(context.now) >= Date.parse(input.validUntil))
    throw noMatch();
  return undefined;
};

/** The receipt of a stop the harness took, with its `session.background.cancelled` event. */
export const recordBackgroundCancel = (
  writer: Writer,
  input: CancelConfirmParameters,
): CancelConfirmResult =>
  inImmediateTransaction(writer.database, () =>
    commitJobCommand(writer, CANCEL_METHOD, input),
  );
