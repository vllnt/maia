import type { LocalNodeRequestPayload, SessionResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  type SessionTriageDatabaseOperations,
  sessionTriageRequestDigest,
} from "../../storage/triage/index.js";

/** The one person a Node serves: their marks are the ones a person's list and show carry. */
export const PERSON_ACTOR_ID = "actor_local_user";

type TriageMethod =
  "session.read.mark" | "session.snooze.clear" | "session.snooze.set";

export type SessionTriageRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: TriageMethod }
>;

export const isSessionTriageRequest = (request: {
  readonly method: string;
}): request is SessionTriageRequest =>
  request.method === "session.read.mark" ||
  request.method === "session.snooze.clear" ||
  request.method === "session.snooze.set";

/** The person's own triage input, under the digest a retry must match. */
const triageInput = <TParameters extends SessionTriageRequest["parameters"]>(
  method: TriageMethod,
  parameters: TParameters,
) => ({
  actorId: PERSON_ACTOR_ID,
  parameters,
  requestDigest: sessionTriageRequestDigest(method, parameters),
});

/** A person's own read mark or snooze of a Session; it moves no Session revision. */
export const triageSessionRequest = (
  database: SessionTriageDatabaseOperations,
  { method, parameters }: SessionTriageRequest,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  if (method === "session.read.mark")
    return database.markSessionRead(triageInput(method, parameters));
  return method === "session.snooze.set"
    ? database.setSessionSnooze(triageInput(method, parameters))
    : database.clearSessionSnooze(triageInput(method, parameters));
};

/** A person's `session.show` answer with their unread mark and snooze; any other answer as it came. */
export const withPersonTriage = (
  database: SessionTriageDatabaseOperations,
  result: SessionResult,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  if (result.method !== "session.show") return Effect.succeed(result);
  const { session } = result;
  return Effect.map(
    database.readSessionTriage(PERSON_ACTOR_ID, [session.id]),
    (triage) => {
      const { sessionId: _id, ...fields } = triage.get(session.id) ?? {};
      return { ...result, session: { ...session, ...fields } };
    },
  );
};
