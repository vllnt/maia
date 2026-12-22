import { Effect } from "effect";

import { hash } from "../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { queueGoalMirrorTurn } from "../turn/application/index.js";
import { confirmedCommandText } from "../turn/storage/index.js";

import { declaredFor, type SessionCommandServices } from "./declared/index.js";

/** What the goal mirror reads besides a command: the Session's goal record. */
export type GoalMirrorServices = SessionCommandServices & {
  readonly database: Pick<NodeDatabaseResource, "readSessionGoal">;
};

/**
 * A person's change of a Session's goal: its command ID, the person, the
 * goal revision it made and the new text, or none for a clear.
 */
type GoalChange = {
  readonly actorId: string;
  readonly commandId: string;
  readonly revision: string;
  readonly sessionId: string;
  readonly text?: string;
};

/** The native command lines that replace the harness's goal: clear it, then set the text when there is one. */
const mirrorLines = (text?: string): readonly string[] =>
  text === undefined ? ["clear"] : ["clear", text];

/** A send between the revision read and the queue moves the Session on: read it again, up to this number of times. */
const MIRROR_ATTEMPTS = 3;

/** Stops a mirror whose goal a newer change moved on: that change mirrors itself. */
const STALE_CHANGE = makeNodeRuntimeError(
  "storage_conflict",
  "A newer change moved the goal on.",
);

/** Whether the goal still stands at the change's revision: a newer change mirrors itself, so this one stops. */
const stillCurrent = (services: GoalMirrorServices, change: GoalChange) =>
  services.database
    .readSessionGoal(change.sessionId)
    .pipe(Effect.map((record) => record?.revision === change.revision));

/** Queues `/goal <text>` as the `at`-th line of the mirror, at the Session's revision now. */
const queueGoalLine = (
  services: GoalMirrorServices,
  change: GoalChange,
  line: { readonly at: number; readonly text: string },
) =>
  services.database.showSession(change.sessionId).pipe(
    Effect.flatMap(({ session }) =>
      queueGoalMirrorTurn(
        services,
        {
          method: "turn.send",
          parameters: {
            commandId: `goal_mirror_${String(line.at)}_${hash(change.commandId)}`,
            expectedRevision: session.revision,
            input: {
              text: confirmedCommandText("goal", line.text),
              type: "text",
            },
            sessionId: change.sessionId,
          },
        },
        change.actorId,
      ),
    ),
    Effect.retry({
      times: MIRROR_ATTEMPTS - 1,
      while: ({ code }) => code === "storage_conflict",
    }),
  );

/** Queues each line in order, while the goal still stands at the change's revision. */
const queueLines = (
  services: GoalMirrorServices,
  change: GoalChange,
  lines: readonly string[],
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.forEach(
    lines,
    (text, at) =>
      Effect.flatMap(stillCurrent(services, change), (current) =>
        current
          ? queueGoalLine(services, change, { at, text })
          : Effect.fail(STALE_CHANGE),
      ),
    { discard: true },
  ).pipe(
    Effect.catchIf(
      (error) => error === STALE_CHANGE,
      () => Effect.void,
    ),
  );

/** Whether the Session's executor declares a runnable `/goal` at its harness version; a repository command of that name is not it. */
const declaresGoal = Effect.fn("SessionCommand.declaresGoal")(function* (
  services: GoalMirrorServices,
  sessionId: string,
) {
  const { session } = yield* services.database.showSession(sessionId);
  if (session.executor === undefined) return false;
  const { listed, repository } = yield* declaredFor(services, sessionId);
  const goal = listed.commands.find(({ name }) => name === "goal");
  return (
    goal !== undefined && goal.class !== "refused" && !repository.has("goal")
  );
});

/**
 * Replaces the harness's own goal after a person changed Maia's: `/goal
 * clear`, then `/goal <text>`, as two command turns queued in that order
 * behind any running turn, as that person. The person's save is the
 * confirmation, and neither turn spends the goal's budget. Before each line
 * it checks the goal still stands at the change's revision, so a slower
 * mirror of an older change never lands after a newer one's. A Session
 * whose executor declares no runnable `/goal` at its harness version gets
 * nothing. Maia's stored goal stays the authority (D-235).
 */
export const mirrorGoalCommands = Effect.fn("SessionCommand.mirrorGoal")(
  function* (services: GoalMirrorServices, change: GoalChange) {
    if (!(yield* declaresGoal(services, change.sessionId))) return;
    yield* queueLines(services, change, mirrorLines(change.text));
  },
);
