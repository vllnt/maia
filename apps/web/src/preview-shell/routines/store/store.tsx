"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";

import type { RoutineBoard, RoutineEntry } from "../model";

/** What the Node answered for a Routine change: its state at the new revision. */
export type ConfirmedRoutine = Pick<
  RoutineEntry,
  "id" | "nextRunAt" | "state"
> & { readonly revision: string };

type RoutineStore = {
  readonly board: RoutineBoard;
  /** Shows the Node's answer to a change until a read holds that revision. */
  readonly confirmed: (routine: ConfirmedRoutine) => void;
  /** Reads the Node again now. */
  readonly refresh: () => void;
};

const RoutineContext = createContext<RoutineStore | undefined>(undefined);

/** No Routines and no runs, at the epoch: what shows before the Node answers. */
export const EMPTY_ROUTINES: RoutineBoard = {
  now: new Date(0).toISOString(),
  routines: [],
  runs: [],
};

const NO_REFRESH = () => {
  // Outside the live shell there is no Node to read.
};

const withConfirmed = (
  routine: RoutineEntry,
  confirmed: ConfirmedRoutine | undefined,
): RoutineEntry => {
  if (
    confirmed === undefined ||
    (routine.revision !== undefined &&
      Number(routine.revision) >= Number(confirmed.revision))
  )
    return routine;
  const { nextRunAt: _next, pausedReason: _reason, ...rest } = routine;
  return {
    ...rest,
    ...(confirmed.nextRunAt === undefined
      ? {}
      : { nextRunAt: confirmed.nextRunAt }),
    revision: confirmed.revision,
    state: confirmed.state,
  };
};

/**
 * The Node's Routines and runs, with the Node's own answer to a change this
 * page made until the next read lists that revision. Nothing here marks a
 * Routine changed without the Node's answer.
 */
const useStore = (base: RoutineBoard, refresh: () => void): RoutineStore => {
  const [answers, setAnswers] = useState<ReadonlyMap<string, ConfirmedRoutine>>(
    () => new Map(),
  );
  const board = useMemo(
    () => ({
      ...base,
      routines: base.routines.map((routine) =>
        withConfirmed(routine, answers.get(routine.id)),
      ),
    }),
    [answers, base],
  );
  return useMemo(
    () => ({
      board,
      confirmed: (routine: ConfirmedRoutine) => {
        setAnswers((before) => new Map(before).set(routine.id, routine));
      },
      refresh,
    }),
    [board, refresh],
  );
};

/** Holds the Routines for every page under it; `base` is what the Node listed. */
export const RoutineBoardProvider = ({
  base = EMPTY_ROUTINES,
  children,
  refresh = NO_REFRESH,
}: {
  readonly base?: RoutineBoard;
  readonly children: ReactNode;
  readonly refresh?: () => void;
}) => {
  const store = useStore(base, refresh);
  return (
    <RoutineContext.Provider value={store}>{children}</RoutineContext.Provider>
  );
};

/** The nearest provider's Routines; without one, an empty board of its own. */
export const useRoutineBoard = (): RoutineStore => {
  const shared = useContext(RoutineContext);
  const own = useStore(EMPTY_ROUTINES, NO_REFRESH);
  return shared ?? own;
};
