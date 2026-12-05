import { Clock, Effect } from "effect";

import {
  Connection,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import { hasExpired } from "../../host";
import type { HarnessCommands } from "../../preview-shell/chat-tools";

import {
  type CommandPreview,
  failureWordsOf,
  harnessOf,
  isConflict,
} from "./map";

/** The commands a Session's executor declares (`session.command.list`). */
export const readCommandList = (sessionId: string) =>
  readNode((client, options) =>
    client.call("session.command.list", { sessionId }, options),
  ).pipe(Effect.map(harnessOf));

/** The command list of each Session, read side by side; a Session whose read fails lists nothing this time. */
export const readCommandLists = (sessionIds: readonly string[]) =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      readCommandList(sessionId).pipe(
        Effect.map((list) => [[sessionId, list] as const]),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, HarnessCommands> =>
        new Map(entries.flat()),
    ),
  );

/** The Session's revision as the Node holds it now, past the answers the page shares for a moment. */
const freshRevision = (sessionId: string) =>
  Effect.gen(function* () {
    const { forgetReadsOf } = yield* Connection;
    yield* forgetReadsOf("session.show");
    const { session } = yield* readNode((client, options) =>
      client.showSession({ sessionId }, options),
    );
    return session.revision;
  }).pipe(
    Effect.mapError((fault): WriteFailure => ({ text: FAULT_MESSAGES[fault] })),
  );

/** A failure as the person reads it: plain words, never an operation ID. */
const inWords = (failure: WriteFailure): WriteFailure => ({
  text: failureWordsOf(failure),
});

/**
 * Asks the Node to seal the command a person asked for at the Session's
 * current revision (`session.command.preview`); nothing runs yet. A
 * refusal comes back in plain words.
 */
export const offerOf = ({
  name,
  sessionId,
  text,
}: {
  readonly name: string;
  readonly sessionId: string;
  readonly text?: string;
}): Effect.Effect<CommandPreview, WriteFailure, Connection> =>
  freshRevision(sessionId).pipe(
    Effect.flatMap((expectedRevision) =>
      writeNode((client, { commandId, options }) =>
        client.call(
          "session.command.preview",
          {
            ...(text === undefined ? {} : { arguments: text }),
            command: name,
            commandId,
            expectedRevision,
            sessionId,
          },
          options,
        ),
      ),
    ),
    Effect.mapError(inWords),
  );

/**
 * Confirms the preview the person read (`session.command.confirm`), under
 * the preview's own command ID: a retry reconciles with the first answer
 * and never sends the command twice.
 */
export const confirmCommand = (preview: CommandPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.command.confirm",
        {
          ...(preview.arguments === undefined
            ? {}
            : { arguments: preview.arguments }),
          command: preview.command,
          commandId,
          expectedRevision: preview.expectedRevision,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          sessionId: preview.sessionId,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

/** What a confirmation came to: the Node took the command, or its offer no longer held and nothing went. */
export type Confirmed = "expired" | "sent";

/**
 * Confirms the offer while it holds. An offer that ran out sends nothing;
 * one the Node refused with a conflict (the Session moved on) comes back
 * `expired` too; any other refusal in plain words.
 */
export const sendOffer = (
  preview: CommandPreview,
): Effect.Effect<Confirmed, WriteFailure, Connection> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      hasExpired(preview, now)
        ? Effect.succeed("expired" as const)
        : confirmCommand(preview).pipe(Effect.as("sent" as const)),
    ),
    Effect.catchIf(isConflict, () => Effect.succeed("expired" as const)),
    Effect.mapError(inWords),
  );
