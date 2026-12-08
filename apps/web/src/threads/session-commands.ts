import { nextCompactId } from "@maiaos/client-core/id-generator";
import {
  EXECUTOR_IDS,
  SESSION_EFFORT_LEVELS,
  type SessionUsageLimitSetParameters,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  readNode,
  type WriteFailure,
  writeNode,
} from "../connection";

/** What a command on one Session names: the Session and the revision the page read. */
export type SessionTarget = {
  readonly revision: string;
  readonly sessionId: string;
};

/** Renames a Session: `session.rename`, compare-and-set on the Session revision. */
export const renameSession = (
  { revision, sessionId }: SessionTarget,
  title: string,
) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.rename",
      { commandId, expectedRevision: revision, sessionId, title },
      options,
    ),
  );

/** Stops a Session's runtime: `session.stop`. The Session keeps its record and worktree. */
export const stopSession = ({ revision, sessionId }: SessionTarget) =>
  writeNode((client, { commandId, options }) =>
    client.stopSession(
      { commandId, expectedRevision: revision, sessionId },
      options,
    ),
  );

/**
 * Archives a Session: `session.archive` stops it, keeps its work on its branch
 * and has the Node remove the worktree after its own grace period.
 */
export const archiveSession = ({ revision, sessionId }: SessionTarget) =>
  writeNode((client, { commandId, options }) =>
    client.archiveSession(
      { commandId, expectedRevision: revision, sessionId },
      options,
    ),
  );

/** The Session's revision the Node holds now (`session.show`), so a turn that ran since the page's last read never turns a command into a revision conflict. */
const atCurrent = <TValue>(
  sessionId: string,
  refused: string,
  command: (
    target: SessionTarget,
  ) => Effect.Effect<TValue, WriteFailure, Connection>,
) =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.mapError((): WriteFailure => ({
      text: `The Node did not say where the Session stands, so it was not ${refused}.`,
    })),
    Effect.flatMap(({ session }) =>
      command({ revision: session.revision, sessionId }),
    ),
  );

/** Archives a Session at the revision the Node holds now. */
export const archiveCurrent = (sessionId: string) =>
  atCurrent(sessionId, "archived", archiveSession);

/** Renames a Session at the revision the Node holds now. */
export const renameCurrent = (sessionId: string, title: string) =>
  atCurrent(sessionId, "renamed", (target) => renameSession(target, title));

/**
 * Restores an archived Session (`session.unarchive`) at the revision the Node
 * holds now: it comes back stopped, with its worktree while the Node keeps it.
 */
export const unarchiveCurrent = (sessionId: string) =>
  atCurrent(sessionId, "restored", ({ revision }) =>
    writeNode((client, { commandId, options }) =>
      client.call(
        "session.unarchive",
        { commandId, expectedRevision: revision, sessionId },
        options,
      ),
    ),
  );

/** The model, the effort or both a running Session's next turn takes, as the picker names them. */
export type SessionSettings = {
  readonly effort?: null | string;
  readonly expectedRevision?: string;
  readonly model?: string;
};

/** An effort level the protocol names; another reaches the Node as no effort. */
const effortOf = (value: string | undefined) =>
  SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex].find((level) => level === value);

/** The Node holds a newer revision than the command named: a turn ran, or another client changed the Session. */
const movedOn = ({ code }: WriteFailure) => code === "storage_conflict";

/** A revision conflict in a person's words; the Node's own text stays in `detail`. */
const plainConflict = (failure: WriteFailure): WriteFailure =>
  movedOn(failure)
    ? {
        ...failure,
        detail: failure.text,
        text: "The Session changed while the model and effort were saved.",
      }
    : failure;

/** One `session.settings.set` write of a pick at a revision, under one command ID. */
const settingsWrite =
  (sessionId: string, commandId: string, { effort, model }: SessionSettings) =>
  ({ revision }: SessionTarget) => {
    const level = effort === null ? effort : effortOf(effort);
    return writeNode(
      (client, call) =>
        client.call(
          "session.settings.set",
          {
            commandId: call.commandId,
            expectedRevision: revision,
            sessionId,
            ...(level === undefined ? {} : { effort: level }),
            ...(model === undefined ? {} : { model }),
          },
          call.options,
        ),
      commandId,
    );
  };

/**
 * Sets the model or effort a running Claude Code or Codex Session's next
 * turn takes (`session.settings.set`). A picker names the revision it
 * shows; when a turn has moved the Session on since, the page sends the
 * same command once more at the revision the Node holds now, so the pick
 * still lands. Without a revision, the page reads the Node's first.
 */
export const settingsCurrent = (sessionId: string, settings: SessionSettings) =>
  Effect.gen(function* () {
    const command = yield* nextCompactId("command");
    const write = settingsWrite(sessionId, command, settings);
    const current = atCurrent(sessionId, "changed", write);
    const { expectedRevision } = settings;
    return yield* (
      expectedRevision === undefined
        ? current
        : write({ revision: expectedRevision, sessionId }).pipe(
            Effect.catchIf(movedOn, () => current),
          )
    ).pipe(Effect.mapError(plainConflict));
  });

/** Pins or unpins a Session (`session.pin`) at the revision the Node holds now. */
export const pinCurrent = (sessionId: string, pinned: boolean) =>
  atCurrent(sessionId, pinned ? "pinned" : "unpinned", ({ revision }) =>
    writeNode((client, { commandId, options }) =>
      client.call(
        "session.pin",
        { commandId, expectedRevision: revision, pinned, sessionId },
        options,
      ),
    ),
  );

/** Marks a Session read for the person (`session.read.mark`); it moves no Session revision. */
export const markRead = (sessionId: string) =>
  writeNode((client, { commandId, options }) =>
    client.call("session.read.mark", { commandId, sessionId }, options),
  );

/**
 * Snoozes a Session for the person until an exact time
 * (`session.snooze.set`), or ends the snooze (`session.snooze.clear`) with
 * no time.
 */
export const snoozeSession = (sessionId: string, until?: string) =>
  until === undefined
    ? writeNode((client, { commandId, options }) =>
        client.call("session.snooze.clear", { commandId, sessionId }, options),
      )
    : writeNode((client, { commandId, options }) =>
        client.call(
          "session.snooze.set",
          { commandId, sessionId, until },
          options,
        ),
      );

/** Updates the failed turn the person saw in the composer. */
export const setUsageLimit = (
  sessionId: string,
  turnId: string,
  action: SessionUsageLimitSetParameters["action"],
) =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.mapError((): WriteFailure => ({
      text: "Could not read the Session's usage limit. Try again.",
    })),
    Effect.flatMap(({ session }) =>
      session.usageLimit?.turnId === turnId
        ? writeNode((client, { commandId, options }) =>
            client.setSessionUsageLimit(
              {
                action,
                commandId,
                expectedRevision: session.revision,
                sessionId,
              },
              options,
            ),
          )
        : Effect.fail<WriteFailure>({
            text: "The Session's usage limit changed. Try again.",
          }),
    ),
  );
