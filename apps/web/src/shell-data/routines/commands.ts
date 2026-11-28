import {
  classifyClientError,
  type Routine,
  type RoutineDisableConfirmResult,
  type RoutineDisablePreviewResult,
  type RoutinePauseResult,
  type RoutineResumeResult,
  type RoutineRunConfirmResult,
  type RoutineRunPreviewResult,
  type RoutineShowResult,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import {
  attemptNode,
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  faultOf,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";

/** The Routine as the Node holds it now (`routine.show`), with its newest fires. */
export const showRoutine = (routineId: string) =>
  readNode((client, options) => client.showRoutine({ routineId }, options));

/**
 * Whether a read failed because no Routine has the id: the Node holds none
 * (`not_found`), or the id is not one a Routine can have, so the SDK sends
 * nothing (`invalid_request`).
 */
const isMissing = (error: unknown): boolean => {
  const { code, kind } = classifyClientError(error, { mutation: false });
  return kind === "not_found" || code === "invalid_request";
};

/**
 * The Routine the page's address names (`routine.show`), or none when no
 * Routine has that id: a missing Routine is an answer, not a Node that did
 * not answer.
 */
export const findRoutine = (
  routineId: string,
): Effect.Effect<Option.Option<RoutineShowResult>, Fault, Connection> =>
  attemptNode((client, options) =>
    client.showRoutine({ routineId }, options),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        isMissing(error)
          ? Effect.succeed(Option.none())
          : Effect.fail(faultOf(error)),
      onSuccess: (shown) => Effect.succeed(Option.some(shown)),
    }),
  );

/** The Routine's current revision: every change binds to it, never to a stale list. */
const currentRoutine = (
  routineId: string,
): Effect.Effect<Routine, WriteFailure, Connection> =>
  showRoutine(routineId).pipe(
    Effect.map(({ routine }) => routine),
    Effect.mapError((fault: Fault): WriteFailure => ({
      text: FAULT_MESSAGES[fault],
    })),
  );

/** Pauses (`routine.pause`) or resumes (`routine.resume`) at the Routine's current revision. */
export const toggleRoutine = (routineId: string, kind: "pause" | "resume") =>
  Effect.flatMap(currentRoutine(routineId), (routine) =>
    writeNode<RoutinePauseResult | RoutineResumeResult>(
      (client, { commandId, options }) => {
        const input = {
          commandId,
          expectedRevision: routine.revision,
          routineId: routine.id,
        };
        return kind === "pause"
          ? client.pauseRoutine(input, options)
          : client.resumeRoutine(input, options);
      },
    ),
  );

/** A preview of disabling for good or of a run now; nothing changes yet. */
export type RoutinePreview =
  RoutineDisablePreviewResult | RoutineRunPreviewResult;

export type RoutineConfirmed =
  RoutineDisableConfirmResult | RoutineRunConfirmResult;

/** Asks the Node what disabling or running the Routine would do. */
export const previewRoutine = (routineId: string, kind: "disable" | "run") =>
  Effect.flatMap(currentRoutine(routineId), (routine) =>
    writeNode<RoutinePreview>((client, { commandId, options }) => {
      const input = {
        commandId,
        expectedRevision: routine.revision,
        routineId: routine.id,
      };
      return kind === "disable"
        ? client.previewRoutineDisable(input, options)
        : client.previewRoutineRun(input, options);
    }),
  );

/** Confirms a previewed disable or run under the preview's command ID, so a retry gets the same receipt. */
export const confirmRoutine = (preview: RoutinePreview) =>
  writeNode<RoutineConfirmed>((client, { commandId, options }) => {
    const input = {
      commandId,
      expectedRevision: preview.expectedRevision,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      routineId: preview.routineId,
    };
    return preview.method === "routine.disable.preview"
      ? client.confirmRoutineDisable(input, options)
      : client.confirmRoutineRun(input, options);
  }, preview.commandId);
