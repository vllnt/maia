import { useState } from "react";

import { FaultNotice, Loading, useRoutines } from "../../../records/index.js";
import {
  Heading,
  Meta,
  type MetaItem,
  Moment,
} from "../../../screens/index.js";
import type { RoutineRun } from "../operations/index.js";

import {
  RUNS_LIMIT,
  RUNS_POLL_SECONDS,
  type RunsState,
  useRuns,
} from "./use-runs.js";

/** The filter value of "All Routines": the select holds a Routine id, and no id is empty. */
const ALL_ROUTINES = "";

/** Where the time of day, `HH:MM:SS`, sits in an ISO timestamp such as `2026-10-02T12:05:30.000Z`. */
const TIME_OF_DAY_START = 11;
const TIME_OF_DAY_END = 19;

/** The fact of a run when the Node recorded it, and none when it did not. */
const recorded = (
  label: string,
  value: number | string | undefined,
): readonly MetaItem[] => (value === undefined ? [] : [[label, String(value)]]);

const factsOf = (run: RoutineRun): readonly MetaItem[] => [
  ["Outcome", run.outcome],
  ["Trigger", run.triggerKind],
  ...recorded("Turn", run.turnState),
  ...recorded("Reason", run.reason),
  ...recorded("Failure", run.failureReason),
  ...recorded("Missed slots", run.missed),
  ["Scheduled", <Moment iso={run.scheduledAt} key="scheduled" />],
  ["Recorded", <Moment iso={run.recordedAt} key="recorded" />],
  ...recorded("Session", run.sessionId),
];

const RunRow = ({
  name,
  run,
}: {
  /** The Routine's name, or its id when the list does not hold it. */
  readonly name: string;
  readonly run: RoutineRun;
}) => (
  <li className="run" data-outcome={run.outcome}>
    <p className="run-routine">{name}</p>
    <Meta items={factsOf(run)} />
  </li>
);

/** A Routine a person can filter the runs by. */
export type RoutineChoice = {
  readonly id: string;
  readonly name: string;
};

const RoutineFilter = ({
  choices,
  onChange,
  value,
}: {
  readonly choices: readonly RoutineChoice[];
  readonly onChange: (routineId: string) => void;
  readonly value: string;
}) => (
  <div className="scope">
    <label className="scope-choice">
      <span>Routine</span>
      <select
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        value={value}
      >
        <option value={ALL_ROUTINES}>All Routines</option>
        {choices.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  </div>
);

/** The line that says when the Node last answered; empty before the first answer and after a failed read. It changes on every read, so a live region would announce it on each poll. */
const UpdatedStatus = ({ state }: { readonly state: RunsState }) => (
  <p className="runs-status">
    {state.status === "ready"
      ? `Updated ${state.value.updatedAt.slice(TIME_OF_DAY_START, TIME_OF_DAY_END)} UTC`
      : ""}
  </p>
);

const RunList = ({
  choices,
  state,
}: {
  readonly choices: readonly RoutineChoice[];
  readonly state: RunsState;
}) => {
  if (state.status === "loading") return <Loading what="runs" />;
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve routine.runs."
      />
    );
  const { items, truncated } = state.value;
  const names = new Map(choices.map(({ id, name }) => [id, name]));
  return (
    <>
      {truncated ? (
        <p className="notice" data-state="truncated" role="status">
          Showing the newest {RUNS_LIMIT} runs. The Node holds more.
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : (
        <ul className="run-list">
          {items.map((run) => (
            <RunRow
              key={run.id}
              name={names.get(run.routineId) ?? run.routineId}
              run={run}
            />
          ))}
        </ul>
      )}
    </>
  );
};

/** The runs of a state under a Routine filter: the filter, when the Node last answered, and the runs, an empty state, or why there are none. */
export const RunsView = ({
  choices,
  onFilter,
  routineId,
  state,
}: {
  readonly choices: readonly RoutineChoice[];
  readonly onFilter: (routineId: string) => void;
  /** The Routine the runs are of, or the empty string for every Routine. */
  readonly routineId: string;
  readonly state: RunsState;
}) => (
  <>
    <RoutineFilter choices={choices} onChange={onFilter} value={routineId} />
    <UpdatedStatus state={state} />
    <RunList choices={choices} state={state} />
  </>
);

/** The runs screen: the newest runs of every Routine or of one, read again on a timer. */
export const RoutineRunsScreen = () => {
  const [routineId, setRoutineId] = useState(ALL_ROUTINES);
  const routines = useRoutines();
  const runs = useRuns(routineId === ALL_ROUTINES ? undefined : routineId);
  const choices =
    routines.capability === "available"
      ? routines.records.map(({ routine: { id, name } }) => ({ id, name }))
      : [];
  return (
    <>
      <Heading
        summary={`The newest runs of the Routines on this Node, read again every ${String(RUNS_POLL_SECONDS)} seconds.`}
        title="Runs"
      />
      <RunsView
        choices={choices}
        onFilter={setRoutineId}
        routineId={routineId}
        state={runs}
      />
    </>
  );
};
