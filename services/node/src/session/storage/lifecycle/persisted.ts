import type { DatabaseSync } from "node:sqlite";

import type { Session, SessionStopParameters } from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "../projection/index.js";
import {
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../record/index.js";

/** The database handle every lifecycle module takes. */
export type LifecycleDatabase = DatabaseSync;

type LifecycleMethod = "session.resume" | "session.stop";

export type SessionLifecycleInput<
  TParameters extends SessionStopParameters = SessionStopParameters,
> = {
  readonly actorId: string;
  readonly maximumActiveSessions?: number;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

export const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

export const requireLifecycleSession = (
  database: DatabaseSync,
  parameters: SessionStopParameters,
  allowed: ReadonlySet<Session["state"]>,
): StoredSession => {
  const current = readSession(database, parameters.sessionId);
  if (!allowed.has(current.state))
    throw conflict(`The session is ${current.state}.`);
  if (current.revision !== parameters.expectedRevision)
    throw conflict(
      `The session revision changed before the command: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  return current;
};

export const lifecycleCommand = (input: {
  readonly command: SessionLifecycleInput;
  readonly eventType: "session.resume.requested" | "session.stopped";
  readonly method: LifecycleMethod;
  readonly next: StoredSession;
}): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.command.actorId,
  aggregateId: input.next.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify(sessionRuntimeProfile(input.next)),
  eventType: input.eventType,
  method: input.method,
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.next)),
  targetId: input.next.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

export const decodeLifecycle = <TResult>(decode: () => TResult): TResult => {
  try {
    return decode();
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session lifecycle result is invalid.",
    );
  }
};

export const lifecycleValue = (
  method: LifecycleMethod,
  commandId: string,
  result: PersistedCommandResult,
) => ({
  delivery: result.duplicate ? "duplicate" : "new",
  method,
  receipt: commandReceiptFromPersisted(commandId, result),
  session: projectPersistedSession(JSON.parse(result.resultJson)),
});

export const replayed = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
  method: LifecycleMethod,
) =>
  findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method,
    requestDigest: input.requestDigest,
  });
