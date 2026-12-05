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

import { type CommandPreview, harnessOf } from "./map";

/** The commands a Session's executor declares, and the Project's own (`session.command.list`). */
export const readCommandList = (sessionId: string) =>
  readNode((client, options) =>
    client.call("session.command.list", { sessionId }, options),
  ).pipe(Effect.map(harnessOf));

/** The last good list of each Session: a read that fails keeps it. */
export type CommandCache = Map<string, HarnessCommands>;

export const makeCommandCache = (): CommandCache => new Map();

/**
 * The command list of each Session, read side by side. A read that fails
 * keeps the Session's last good list from `cache`, and a Session with none
 * yet lists nothing.
 */
export const readCommandLists = (
  sessionIds: readonly string[],
  cache: CommandCache,
) =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      readCommandList(sessionId).pipe(
        Effect.tap((list) =>
          Effect.sync(() => {
            cache.set(sessionId, list);
          }),
        ),
        Effect.orElseSucceed(() => cache.get(sessionId)),
        Effect.map((list) => [sessionId, list] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, HarnessCommands> =>
        new Map(
          entries.flatMap(([sessionId, list]) =>
            list === undefined ? [] : [[sessionId, list] as const],
          ),
        ),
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

/**
 * Asks the Node to seal one command at the Session's current revision
 * (`session.command.preview`). Nothing runs yet.
 */
export const previewCommand = (
  sessionId: string,
  name: string,
  arguments_?: string,
): Effect.Effect<CommandPreview, WriteFailure, Connection> =>
  freshRevision(sessionId).pipe(
    Effect.flatMap((expectedRevision) =>
      writeNode((client, { commandId, options }) =>
        client.call(
          "session.command.preview",
          {
            ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
            command: name,
            commandId,
            expectedRevision,
            sessionId,
          },
          options,
        ),
      ),
    ),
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

/** What a confirmation came to: the Node took the command, or its offer ran out first and nothing went. */
export type Confirmed = "expired" | "sent";

/** Confirms the preview while its offer holds; once it ran out, sends nothing and says so. */
export const confirmUnlessExpired = (
  preview: CommandPreview,
): Effect.Effect<Confirmed, WriteFailure, Connection> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      hasExpired(preview, now)
        ? Effect.succeed("expired" as const)
        : confirmCommand(preview).pipe(Effect.as("sent" as const)),
    ),
  );
