import type {
  Routine,
  RoutineFire,
  RoutinePauseResult,
  RoutineResumeResult,
} from "@maiaos/sdk";

import {
  busyText,
  type CommandFailure,
  type CommandState,
} from "../../../command/index.js";
import { Meta, type MetaItem, Moment } from "../../../screens/index.js";

import type { RoutineScheduleInput } from "./operations.js";

const LATEST_RUNS = 3;

const IDLE: CommandState<TransitionReceipt> = { status: "idle" };

/** What a person asks of a Routine in the list. */
export type TransitionAction = "pause" | "resume";

/** What the Node answers a pause or a resume with. */
export type TransitionReceipt = RoutinePauseResult | RoutineResumeResult;

const LABELS: Readonly<Record<TransitionAction, string>> = {
  pause: "Pause",
  resume: "Resume",
};

/**
 * What a fire of a Routine does: the SDK's template, whose mode may also be
 * `session`, which sends the prompt to the existing Session `sessionId` of the
 * same Agent and Project. PENDING(DF-F): the SDK widens `Routine["template"]`
 * the same way when row F merges, and this type goes.
 */
export type RoutineTemplateFacts = Omit<Routine["template"], "mode"> & {
  readonly mode?: "session" | Routine["template"]["mode"];
  readonly sessionId?: string;
};

/**
 * A Routine as a row shows it. Its schedule is a cron or an event schedule,
 * and `pausedReason` is the code the Node gives when it paused the Routine
 * itself, such as `target_archived` or `target_missing`. PENDING(DF-E): the
 * SDK's `Routine` widens its schedule when row E merges. PENDING(DF-F): it
 * widens its template and gains `pausedReason` when row F merges; this type
 * then goes.
 */
export type RoutineFacts = Omit<Routine, "schedule" | "template"> & {
  readonly pausedReason?: string;
  readonly schedule: RoutineScheduleInput;
  readonly template: RoutineTemplateFacts;
};

/** The names of Agents by identifier, as far as the screen has read them. */
export type AgentNames = ReadonlyMap<string, string>;

/** The names of no Agent: a row then shows identifiers. */
export const NO_NAMES: AgentNames = new Map();

/** The schedule of a Routine in words: its one instant, its step and start, its cron expression with the time zone, or the kind of event it follows. */
export const scheduleLabel = (schedule: RoutineScheduleInput): string => {
  if ("event" in schedule) return `On event ${schedule.event}`;
  if ("at" in schedule) return `Once at ${schedule.at}`;
  if ("everyMinutes" in schedule)
    return `Every ${String(schedule.everyMinutes)} min from ${schedule.startsAt}`;
  return `${schedule.expression} (${schedule.timezone})`;
};

/**
 * The executor that runs a Routine's fires, as a fact of its row: none when an
 * Agent owns the Routine and supplies the route, since the Agent line names it.
 */
export const executorFact = ({
  agentId,
  executor,
}: Pick<RoutineTemplateFacts, "agentId" | "executor">): readonly MetaItem[] =>
  executor === undefined && agentId !== undefined
    ? []
    : [["Executor", executor ?? "Not set"]];

/** The Agent that owns a Routine: its name when known, else its identifier, else `None`. */
export const agentLabel = (
  { agentId }: Pick<RoutineTemplateFacts, "agentId">,
  names: AgentNames,
): string => (agentId === undefined ? "None" : (names.get(agentId) ?? agentId));

/** Where a fire of a Routine runs: in a new Session, in the Agent's home Session, or in one named Session. */
export const targetLabel = ({
  mode,
  sessionId,
}: Pick<RoutineTemplateFacts, "mode" | "sessionId">): string => {
  switch (mode) {
    case "continue":
      return "Agent's home Session";
    case "session":
      return sessionId === undefined
        ? "A named Session"
        : `Session ${sessionId}`;
    case "new":
    case undefined:
      return "New Session per run";
  }
};

/** Why the Node paused a Routine, in words; a code this panel does not know shows as it came. */
export const pausedReasonLabel = (code: string): string => {
  switch (code) {
    case "target_archived":
      return "Its target Session is archived.";
    case "target_missing":
      return "Its target Session is gone.";
    default:
      return code;
  }
};

/** A failed pause or resume in the words a person reads. */
export const failureText = (failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "Changed on the Node; reload and try again.";
    case "denied":
      return "This session may not change Routines.";
    case "offline":
      return "The Node did not answer. The change may have applied; check the list before trying again.";
    case "unavailable":
      return "This Node does not offer this change yet.";
    case "invalid":
    case "unknown":
      return "The Node could not make this change.";
  }
};

const LatestRuns = ({ fires }: { readonly fires?: readonly RoutineFire[] }) => {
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

/** The next fire, present while the Routine is active. */
const nextFire = ({ nextFireAt }: RoutineFacts): readonly MetaItem[] =>
  nextFireAt === undefined
    ? []
    : [["Next fire", <Moment iso={nextFireAt} key="next" />]];

/** The reason the Node gave for a paused Routine, when it gave one. */
const pausedBecause = ({
  pausedReason,
  state,
}: RoutineFacts): readonly MetaItem[] =>
  state === "paused" && pausedReason !== undefined
    ? [["Paused because", pausedReasonLabel(pausedReason)]]
    : [];

const factsOf = (
  routine: RoutineFacts,
  agentNames: AgentNames,
): readonly MetaItem[] => [
  ["State", routine.state],
  ...pausedBecause(routine),
  ["Schedule", scheduleLabel(routine.schedule)],
  ...nextFire(routine),
  ["Agent", agentLabel(routine.template, agentNames)],
  ["Target", targetLabel(routine.template)],
  ...executorFact(routine.template),
];

/** What the status line says of the last pause or resume; empty before the first. */
const statusOf = (state: CommandState<TransitionReceipt>): string => {
  switch (state.status) {
    case "done":
      return state.receipt.routine.state === "paused" ? "Paused." : "Resumed.";
    case "failed":
      return failureText(state);
    case "running":
      return "Sending the change…";
    case "idle":
      return "";
  }
};

/** Whether the list shows a revision after the one a confirmed change returned, so the receipt no longer says what the Routine is. Revisions are decimal strings. */
const superseded = (
  state: CommandState<TransitionReceipt>,
  { revision }: RoutineFacts,
): boolean =>
  state.status === "done" &&
  BigInt(state.receipt.routine.revision) < BigInt(revision);

const Toggle = ({
  name,
  onChange,
  running,
  state,
}: {
  readonly name: string;
  readonly onChange: (action: TransitionAction) => void;
  readonly running: boolean;
  readonly state: Routine["state"];
}) => {
  if (state === "disabled") return null;
  const action = state === "active" ? "pause" : "resume";
  return (
    <button
      aria-label={`${LABELS[action]} ${name}`}
      disabled={running}
      onClick={() => {
        onChange(action);
      }}
      type="button"
    >
      {LABELS[action]}
    </button>
  );
};

/** What a row of the Routines list takes: the Routine to show, the names of the Agents read so far, its latest runs, and the pause or resume command. */
export type RoutineRowProps = {
  readonly agentNames?: AgentNames;
  readonly fires?: readonly RoutineFire[];
  readonly onChange: (action: TransitionAction) => void;
  readonly routine: RoutineFacts;
  readonly state: CommandState<TransitionReceipt>;
};

/**
 * One Routine with its facts, latest runs and a pause or resume button; a
 * disabled Routine has no button. The status line words the last change until
 * the list shows a later revision: newer server state wins, so the line then
 * says nothing.
 */
export const RoutineRowView = ({
  agentNames = NO_NAMES,
  fires,
  onChange,
  routine,
  state,
}: RoutineRowProps) => {
  const shown = superseded(state, routine) ? IDLE : state;
  return (
    <li>
      <h2>{routine.name}</h2>
      <Meta items={factsOf(routine, agentNames)} />
      <LatestRuns fires={fires} />
      <div className="routine-actions">
        <Toggle
          name={routine.name}
          onChange={onChange}
          running={state.status === "running"}
          state={routine.state}
        />
        <p
          aria-live="polite"
          className="routine-status"
          data-status={shown.status}
          role="status"
        >
          {statusOf(shown)}
        </p>
      </div>
    </li>
  );
};
