import { createHash } from "node:crypto";

import {
  type LocalNodeRequestPayload,
  type Session,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  type TurnSendParameters,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import type { ResumeForSend } from "../../session/turn/application/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

/** The resume or start a send runs, as a client would call it. */
export type SessionWakeRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.resume" | "session.start" }
>;

/**
 * Runs `session.resume` or `session.start` through the Node's own handler,
 * with its guards and receipt, as `actorId`.
 */
export type SessionWake = (
  request: SessionWakeRequest,
  actorId: string,
  usageLimitTurnId?: string,
) => Effect.Effect<void, NodeRuntimeError>;

type WakeDatabase = Pick<
  NodeDatabaseResource,
  "findCommand" | "readSessionStopRevision" | "showSession"
>;

const MAX_COMMAND_ID_LENGTH = 128;

/**
 * The command ID of a send's resume or start: `<send>.resume` or
 * `<send>.start`, or the send ID's digest in place of an ID too long to
 * carry the suffix. A retry of the send derives the same one.
 */
const derivedCommandId = (commandId: string, suffix: string): string =>
  commandId.length + suffix.length < MAX_COMMAND_ID_LENGTH
    ? `${commandId}.${suffix}`
    : `${createHash("sha256").update(commandId).digest("hex")}.${suffix}`;

const derivedWake = (
  method: SessionWakeRequest["method"],
  { commandId, expectedRevision, sessionId }: TurnSendParameters,
): SessionWakeRequest => {
  const suffix = method === "session.resume" ? "resume" : "start";
  const parameters = {
    commandId: derivedCommandId(commandId, suffix),
    expectedRevision,
    sessionId,
  };
  return { method, parameters };
};

const digestOf = (request: SessionWakeRequest): string =>
  request.method === "session.resume"
    ? sessionLifecycleRequestDigest(request.method, request.parameters)
    : sessionStartRequestDigest(request.parameters);

/** What brings a Session back to take a turn: a resume once it ended, a start when it never ran. */
const wakeOf = (session: Session): SessionWakeRequest["method"] | undefined => {
  if (session.state === "idle") return "session.start";
  const ended =
    session.state === "stopped" ||
    session.state === "failed" ||
    (session.state === "recovering" && session.recovery !== undefined);
  return ended ? "session.resume" : undefined;
};

const decodeWake = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ revision: Schema.BigIntFromString })),
);

/** A wake receipt relaxes the send's revision until the next stop. */
const wakeProof = (resultJson: string, stopRevision: string) =>
  decodeWake(resultJson).pipe(
    Effect.map(({ revision }) => revision >= BigInt(stopRevision)),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted Session wake result is invalid.",
      ),
    ),
  );

const wokeBefore = (
  database: WakeDatabase,
  parameters: TurnSendParameters,
  {
    actorId,
    stopRevision,
  }: { readonly actorId: string; readonly stopRevision: string },
) =>
  Effect.forEach(["session.resume", "session.start"] as const, (method) => {
    const request = derivedWake(method, parameters);
    return database
      .findCommand({
        actorId,
        commandId: request.parameters.commandId,
        method,
        requestDigest: digestOf(request),
      })
      .pipe(
        Effect.flatMap((receipt) =>
          receipt === undefined
            ? Effect.succeed(false)
            : wakeProof(receipt.resultJson, stopRevision),
        ),
      );
  }).pipe(
    Effect.map((found) => (found.some(Boolean) ? stopRevision : undefined)),
  );

const archivedRefusal = () =>
  makeNodeRuntimeError(
    SESSION_RESUME_REFUSED_ERROR_CODES.archived,
    "The Session is archived, so the send cannot resume it: unarchive it (maia session unarchive), then send again.",
  );

/** A Node that runs no runtime for the Session's harness answers `command_not_implemented`; the send names it. */
const harnessRefusal = (error: NodeRuntimeError): NodeRuntimeError =>
  error.code === "command_not_implemented"
    ? makeNodeRuntimeError(
        SESSION_RESUME_REFUSED_ERROR_CODES.harness,
        `The send cannot resume the Session: ${error.message.replace(/\.$/u, "")}. Enable its harness on this Node, then send again.`,
      )
    : error;

/**
 * Brings a Session that does not run back before a send queues its turn:
 * `session.resume` for a stopped, failed or exhausted recovering Session (on
 * its harness's own thread, or a fresh launch with its history), and
 * `session.start` for an idle one. Each goes under a command ID derived from
 * the send's, so a retry replays the receipt and never resumes twice.
 *
 * A resume moves the revision, so such a send holds at the revision the
 * client sent before it, and storage commits it at the Session's revision
 * now. A stale revision with no resume of this send stays a refusal.
 */
export const sendResume =
  (database: WakeDatabase, wake: SessionWake): ResumeForSend =>
  (parameters, { actorId, requireHarness, usageLimitTurnId }) =>
    Effect.gen(function* () {
      const { session } = yield* database.showSession(parameters.sessionId);
      const stopRevision =
        (yield* database.readSessionStopRevision(parameters.sessionId)) ?? "0";
      if (session.revision !== parameters.expectedRevision)
        return yield* wokeBefore(database, parameters, {
          actorId,
          stopRevision,
        });
      const method = wakeOf(session);
      if (method === undefined) return;
      if (session.archivedAt !== undefined)
        return yield* Effect.fail(archivedRefusal());
      yield* requireHarness.pipe(Effect.mapError(harnessRefusal));
      const request = derivedWake(method, parameters);
      yield* usageLimitTurnId === undefined
        ? wake(request, actorId)
        : wake(request, actorId, usageLimitTurnId);
      return stopRevision;
    }).pipe(Effect.withSpan("Turn.resumeForSend"));
