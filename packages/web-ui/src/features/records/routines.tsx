import type { RoutineRecord, RoutinesState } from "@maiaos/client-core/records";

import {
  type AvailableRecords,
  RecordsPanel,
  useRoutines,
} from "../../records/index.js";
import { Heading, Meta, Moment } from "../../screens/index.js";

const LATEST_RUNS = 3;

const Runs = ({ record }: { readonly record: RoutineRecord }) => {
  const { fires } = record;
  if (fires === undefined)
    return <p className="excerpt">Runs not loaded yet.</p>;
  if (fires.length === 0) return <p className="excerpt">No runs yet.</p>;
  return (
    <ol aria-label="Latest runs" className="runs">
      {fires.slice(0, LATEST_RUNS).map((fire) => (
        <li key={fire.id}>
          <span>{fire.outcome}</span> <span>{fire.triggerKind}</span>{" "}
          <Moment iso={fire.recordedAt} />
        </li>
      ))}
    </ol>
  );
};

/** A Routine's schedule in words: a cron expression with its time zone, or the kind of event it follows. */
const scheduleLabel = (schedule: RoutineRecord["routine"]["schedule"]) =>
  "event" in schedule
    ? `On event ${schedule.event}`
    : `${schedule.expression} (${schedule.timezone})`;

const RoutineRow = ({ record }: { readonly record: RoutineRecord }) => {
  const { routine } = record;
  return (
    <li>
      <h2>{routine.name}</h2>
      <Meta
        items={[
          ["State", routine.state],
          ["Schedule", scheduleLabel(routine.schedule)],
          ["Executor", routine.template.executor],
        ]}
      />
      <Runs record={record} />
    </li>
  );
};

const RoutineRows = ({ records }: AvailableRecords<RoutineRecord>) =>
  records.length === 0 ? (
    <p className="empty">No Routines on this Node yet.</p>
  ) : (
    <ul className="records">
      {records.map((record) => (
        <RoutineRow key={record.routine.id} record={record} />
      ))}
    </ul>
  );

/** The Routines of a view state, each with its latest runs: a list, an empty state, or why there is none. */
export const RoutineList = ({ state }: { readonly state: RoutinesState }) => (
  <RecordsPanel label="routines" state={state} surface="routines">
    {RoutineRows}
  </RecordsPanel>
);

const NodeRoutines = () => <RoutineList state={useRoutines()} />;

/** The Routines screen: every Routine of the Node, live, with its latest runs. */
export const RoutinesScreen = () => (
  <>
    <Heading
      summary="The Routines of this Node and their latest runs."
      title="Routines"
    />
    <NodeRoutines />
  </>
);
