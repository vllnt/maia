import type { SessionCreationOutcome, SessionCreationPlan } from "@maiaos/sdk";
import { Effect } from "effect";

import { CliArgumentError } from "../../command-line/input/index.js";
import { batchError, reportItem, withCommandId } from "../creation/index.js";

import type { MoveServices } from "./context.js";
import {
  type Done,
  labelsOf,
  type Move,
  need,
  refuse,
  seedOf,
  type Stopped,
} from "./model.js";
import { archiveCommandId, archivedBefore } from "./read.js";

type Create = (
  move: Move,
) => Effect.Effect<Done, CliArgumentError | Stopped, MoveServices>;

/** A stop after some writes still reports what those writes made. */
const stopped =
  (done: Done) =>
  ({ error, recovery }: Stopped) =>
    Effect.succeed<Done>({ ...done, error, recovery });

/** Why the new Session stopped before it held the seed, from the batch's own outcome. */
const outcomeFailure = (
  plan: SessionCreationPlan,
  outcome?: SessionCreationOutcome,
): Partial<Done> => {
  const item = outcome === undefined ? undefined : reportItem(plan, outcome);
  return {
    error: (item === undefined ? undefined : batchError([item])) ?? {
      code: "incomplete",
      message: `The new Session stopped at ${outcome?.stage ?? "an unknown step"}.`,
      retryable: true,
    },
    recovery: item?.recovery,
    sessionId: item?.sessionId,
  };
};

/**
 * Creates the Session on the target Node and stops there: it starts, and
 * gets the seed as its first turn, after the source's archive commits, so the
 * Session never runs on two Nodes.
 */
const createUnstarted = ({ commandId, plan, target }: Move) =>
  Effect.gen(function* () {
    if (target.runSessions === undefined)
      return yield* new CliArgumentError("Session creation is unavailable.");
    const [outcome] = yield* need(
      target.runSessions(withCommandId(plan, commandId), { until: "created" }),
    );
    const first: Done = { archived: false };
    if (outcome?.stage === "created" && outcome.sessionId !== undefined)
      return { ...first, sessionId: outcome.sessionId };
    return { ...first, ...outcomeFailure(plan, outcome) };
  });

/**
 * Starts the new Session and sends it the seed. The same plan and command ID
 * replay the create, so this reaches the Session `createUnstarted` made.
 */
const startSeeded = ({ commandId, plan, target }: Move, done: Done) =>
  Effect.gen(function* () {
    if (target.runSessions === undefined)
      return yield* new CliArgumentError("Session creation is unavailable.");
    const [outcome] = yield* need(
      target.runSessions(withCommandId(plan, commandId)),
    );
    if (outcome?.stage === "sent") return done;
    const { sessionId = done.sessionId, ...failure } = outcomeFailure(
      plan,
      outcome,
    );
    return { ...done, ...failure, sessionId };
  });

/**
 * Stores the seed as a Project context note, then creates the Session with
 * no turn and no start. The note's ID rides on the Session as a label.
 */
const createSeeded = (move: Move) => {
  const { commandId, plan, projectId, session, sourceNode, target } = move;
  return Effect.gen(function* () {
    const { note } = yield* need(
      target.recordProjectContext({
        body: seedOf(sourceNode, move),
        commandId: `${commandId}.seed`,
        projectId,
      }),
    );
    const seeded: Done = { archived: false, seedNoteId: note.id };
    return yield* need(
      target.createSession({
        commandId,
        executor: session.executor?.kind,
        labels: labelsOf(sourceNode, session.id, note.id),
        workspaceId: plan.workspaceId,
      }),
    ).pipe(
      Effect.map(({ session: created }): Done => ({
        ...seeded,
        revision: created.revision,
        sessionId: created.id,
      })),
      Effect.catchTag("MoveStopped", stopped(seeded)),
    );
  });
};

/**
 * Archives the source once the new Session exists. The Node stops a running
 * Session as part of the archive, and keeps a coding Session's work on its
 * branch. A retry asks the receipt first, as the archive's own digest
 * changes with the Session's revision.
 */
const archiveSource = (move: Move, done: Done, movedId: string) => {
  const { context, request, session } = move;
  const { archiveSession } = context.dependencies;
  const commandId = archiveCommandId(move.commandId);
  return Effect.gen(function* () {
    if (yield* archivedBefore(commandId, move, session.id))
      return { ...done, archived: true };
    if (archiveSession === undefined)
      return yield* refuse("Archiving a Session is unavailable.");
    const { archive } = yield* need(
      archiveSession({
        commandId,
        expectedRevision: session.revision,
        sessionId: session.id,
        summary: `Moved to ${request.toNode}:${movedId}`,
      }),
    );
    return { ...done, archived: true, kept: archive };
  });
};

/**
 * Creates the new Session on the target Node, archives the source, then starts
 * the new Session: at no step do both run. A stop leaves the source as it
 * was, or archived with the new Session waiting to start; the same command
 * finishes either. The move deletes and rolls back nothing.
 */
export const applyMove = (
  move: Move,
): Effect.Effect<Done, CliArgumentError, MoveServices> =>
  Effect.gen(function* () {
    const create: Create = move.request.noStart
      ? createSeeded
      : createUnstarted;
    const created = yield* create(move).pipe(
      Effect.catchTag("MoveStopped", stopped({ archived: false })),
    );
    const { error, sessionId } = created;
    if (error !== undefined || sessionId === undefined) return created;
    const archived = yield* archiveSource(move, created, sessionId).pipe(
      Effect.catchTag("MoveStopped", stopped(created)),
    );
    if (archived.error !== undefined || move.request.noStart) return archived;
    return yield* startSeeded(move, archived).pipe(
      Effect.catchTag("MoveStopped", stopped(archived)),
    );
  });
