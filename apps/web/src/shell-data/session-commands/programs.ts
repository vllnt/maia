import { Clock, Effect } from "effect";

import {
  Connection,
  type Fault,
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

/** A Session whose executor takes no command, or a Node that does not list them: nothing to hold for. */
export const NO_COMMANDS: HarnessCommands = { entries: [], executor: "" };

/** A read the Node answered for good: it has no command for this Session (`unavailable`), or lets this page read none (`denied`). */
const listsNone = (fault: Fault): boolean =>
  fault === "unavailable" || fault === "denied";

/**
 * The command list of each Session, read side by side: its list, or none
 * to run (`NO_COMMANDS`) when the Node answers it has none for it. Any
 * other fault (offline, busy, a store that failed) fails the read, so the
 * page reads again soon and keeps what it showed.
 */
export const readCommandLists = (sessionIds: readonly string[]) =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      readCommandList(sessionId).pipe(
        Effect.catchIf(listsNone, () => Effect.succeed(NO_COMMANDS)),
        Effect.map((list) => [sessionId, list] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, HarnessCommands> => new Map(entries),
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

/** A failure as the person reads it: plain words, never an operation ID; one the Node never answered stays marked so. */
const inWords = (failure: WriteFailure): WriteFailure => ({
  text: failureWordsOf(failure),
  ...(failure.unanswered === true ? { unanswered: true } : {}),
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

/**
 * What a confirmation came to: the Node took the command; its offer no
 * longer held and nothing went; or the Node never answered, so it may have
 * run.
 */
export type Confirmed = "expired" | "sent" | "unanswered";

/**
 * Confirms an offer, under its own command ID: the Node answers a retry
 * with the turn the first one queued and never runs the command twice. A
 * conflict comes back as `onConflict`; no answer, `unanswered`; any other
 * refusal in plain words.
 */
const confirmed =
  (onConflict: "expired" | "unanswered") =>
  (
    preview: CommandPreview,
  ): Effect.Effect<Confirmed, WriteFailure, Connection> =>
    confirmCommand(preview).pipe(
      Effect.as("sent" as const),
      Effect.catchIf(isConflict, () => Effect.succeed(onConflict)),
      Effect.catchIf(
        ({ unanswered }) => unanswered === true,
        () => Effect.succeed("unanswered" as const),
      ),
      Effect.mapError(inWords),
    );

/**
 * Confirms the offer again after the Node did not answer, even past its
 * end: the Node answers with the turn the first one queued. A conflict
 * stays `unanswered`, since an older Node or a repository command may have
 * run without a turn the retry finds.
 */
export const confirmAgain = confirmed("unanswered");

/** Confirms the offer while it holds; one that ran out sends nothing and comes back `expired`. */
export const sendOffer = (
  preview: CommandPreview,
): Effect.Effect<Confirmed, WriteFailure, Connection> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      hasExpired(preview, now)
        ? Effect.succeed("expired" as const)
        : confirmed("expired")(preview),
    ),
  );
