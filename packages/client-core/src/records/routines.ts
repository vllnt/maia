import type { Routine, RoutineFire } from "@maiaos/sdk";
import { Effect, Option } from "effect";

import { pageOf, type RecordsKind } from "./kind.js";
import { makeRecordsView } from "./records.js";
import type { RecordsState } from "./state.js";

const ROUTINE_AGGREGATE_TYPE = "routine";

/**
 * A Routine with its fire history, newest first, as of the last
 * `routine.show` of it. The list carries no history, so a Routine that a view
 * merely listed has none, and a later list row keeps the history the Routine
 * had.
 */
export type RoutineRecord = {
  readonly fires?: readonly RoutineFire[];
  readonly routine: Routine;
};

/** The Project whose Routines a view holds; without one, the Node's every Routine. */
export type RoutinesScope = { readonly projectId?: string };

/** The state of a Routines view. */
export type RoutinesState = RecordsState<RoutineRecord>;

type Kind = RecordsKind<RoutineRecord>;

/** A list row has no history, so the row keeps the history it replaces. */
const carry: NonNullable<Kind["carry"]> = (held, read) =>
  read.fires === undefined && held.fires !== undefined
    ? { ...read, fires: held.fires }
    : read;

const list =
  (projectId: string | undefined): Kind["list"] =>
  (api, page) =>
    api
      .listRoutines({
        ...page,
        ...(projectId === undefined ? {} : { projectId }),
      })
      .pipe(
        Effect.map((result) =>
          pageOf(
            result.items.map((routine): RoutineRecord => ({ routine })),
            result.nextCursor,
          ),
        ),
      );

const show: Kind["show"] = (api, id) =>
  api
    .showRoutine(id)
    .pipe(
      Effect.map(
        Option.map(({ fires, routine }): RoutineRecord => ({ fires, routine })),
      ),
    );

const routinesKind = ({ projectId }: RoutinesScope): Kind => ({
  aggregateType: ROUTINE_AGGREGATE_TYPE,
  carry,
  id: ({ routine }) => routine.id,
  inScope: ({ routine }) =>
    projectId === undefined || routine.template.projectId === projectId,
  list: list(projectId),
  revision: ({ routine }) => routine.revision,
  show,
});

/**
 * The Routines of one Project, or of the whole Node, live: `routine.list`
 * fills the snapshot and `routine.show`, which carries the fire history, reads
 * each Routine a committed change names. The Node reports no committed change
 * for a scheduled fire or for the outcome of a fire, so the history moves when
 * a `show` reads it: `reread` the Routine a person opens.
 */
export const makeRoutinesView = (
  scope: RoutinesScope,
  emit: (state: RoutinesState) => void,
) => makeRecordsView(routinesKind(scope), emit);
