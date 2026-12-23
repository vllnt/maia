"use client";

import { cn } from "@vllnt/ui";

import { FOCUS, META_TEXT, SECONDARY } from "../../settings";
import {
  agentsForProject,
  type DraftRunner,
  type DraftScheduleKind,
  draftScheduleWordsOf,
  type Runners,
  withProject,
} from "../model";

import {
  Check,
  DraftInput,
  type Edit,
  FIELD_INPUT,
  FIELD_SELECT,
  LABEL,
  Labelled,
  type Named,
  ROW,
} from "./inputs";

const SCHEDULE_KINDS: readonly {
  readonly label: string;
  readonly value: DraftScheduleKind;
}[] = [
  { label: "On a calendar (cron)", value: "cron" },
  { label: "Every few minutes", value: "interval" },
  { label: "Once", value: "once" },
  { label: "When an event happens", value: "event" },
];

/** A runner as one select value: `agent:<id>` or `executor:<id>`. */
const runnerValueOf = (runner: DraftRunner | undefined) => {
  if (runner === undefined) return "";
  return runner.kind === "agent"
    ? `agent:${runner.agentId}`
    : `executor:${runner.executor}`;
};

const runnerOf = (value: string): DraftRunner | undefined => {
  const [kind, ...rest] = value.split(":");
  const id = rest.join(":");
  if (id === "") return undefined;
  if (kind === "agent") return { agentId: id, kind: "agent" };
  return kind === "executor" ? { executor: id, kind: "executor" } : undefined;
};

type FieldsProps = Edit & {
  readonly projects: readonly Named[];
  readonly runners: Runners;
};

/** The Project the Routine runs in; at the Workspace's level it starts unpicked. */
export const ProjectField = ({
  draft,
  onChange,
  projects,
  runners,
}: FieldsProps) => (
  <Labelled label="Project">
    {(id) => (
      <select
        className={FIELD_SELECT}
        id={id}
        onChange={(event) => {
          onChange(withProject(draft, event.target.value, runners));
        }}
        required
        value={draft.projectId}
      >
        {draft.projectId === "" ? (
          <option disabled value="">
            Pick a Project
          </option>
        ) : null}
        {projects.map(({ id: projectId, name }) => (
          <option key={projectId} value={projectId}>
            {name}
          </option>
        ))}
      </select>
    )}
  </Labelled>
);

/** Who runs each fire: the Project's Agents first, then a new Session on an executor. */
export const RunnerField = ({ draft, onChange, runners }: FieldsProps) => {
  const served = agentsForProject(runners.agents, draft.projectId);
  return (
    <Labelled label="Runs">
      {(id) => (
        <select
          className={FIELD_SELECT}
          id={id}
          onChange={(event) => {
            const runner = runnerOf(event.target.value);
            if (runner !== undefined)
              onChange({
                ...draft,
                mode: runner.kind === "agent" ? draft.mode : "new",
                runner,
              });
          }}
          value={runnerValueOf(draft.runner)}
        >
          {draft.runner === undefined ? (
            <option disabled value="">
              Pick an Agent or executor
            </option>
          ) : null}
          {served.length === 0 ? null : (
            <optgroup label="Agents">
              {served.map(({ id: agentId, name }) => (
                <option key={agentId} value={`agent:${agentId}`}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
          {runners.executors.length === 0 ? null : (
            <optgroup label="New Session on">
              {runners.executors.map(({ id: executor, label }) => (
                <option key={executor} value={`executor:${executor}`}>
                  {label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
    </Labelled>
  );
};

/** The inputs of the picked schedule kind. */
const KindFields = (edit: Edit) => {
  switch (edit.draft.scheduleKind) {
    case "cron":
      return (
        <div className={ROW}>
          <DraftInput
            {...edit}
            field="cron"
            hint="Minute, hour, day, month, weekday"
            label="Cron"
            mono
          />
          <DraftInput {...edit} field="timezone" label="Time zone" />
        </div>
      );
    case "interval":
      return (
        <DraftInput
          {...edit}
          field="everyMinutes"
          label="Minutes between fires"
          type="number"
        />
      );
    case "once":
      return (
        <DraftInput {...edit} field="at" label="On" type="datetime-local" />
      );
    case "event":
      return (
        <DraftInput
          {...edit}
          field="event"
          hint="The kind of event, as the Node's journal names it"
          label="Event"
          mono
          placeholder="session.completed"
        />
      );
  }
};

/** How it fires: the kind, its inputs and the schedule in words beside them. */
export const ScheduleFields = (edit: Edit) => (
  <div className="flex flex-col gap-y-3">
    <Labelled label="Schedule">
      {(id) => (
        <select
          className={FIELD_SELECT}
          id={id}
          onChange={(event) => {
            const kind = SCHEDULE_KINDS.find(
              ({ value }) => value === event.target.value,
            );
            if (kind !== undefined)
              edit.onChange({ ...edit.draft, scheduleKind: kind.value });
          }}
          value={edit.draft.scheduleKind}
        >
          {SCHEDULE_KINDS.map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
    <KindFields {...edit} />
    <p
      aria-live="polite"
      className={cn(META_TEXT, SECONDARY)}
      data-testid="routine-schedule-words"
    >
      {draftScheduleWordsOf(edit.draft)}
    </p>
  </div>
);

/** The fields the Node does not need: paused, carry on in the Agent's chat, an interval's start, a precheck. */
export const MoreFields = (edit: Edit) => {
  const { draft, onChange } = edit;
  return (
    <details>
      <summary className={cn(LABEL, "w-fit cursor-pointer select-none", FOCUS)}>
        More
      </summary>
      <div className="mt-3 flex flex-col gap-y-3">
        <Check
          checked={draft.paused}
          label="Create it paused: it fires after you resume it"
          onChange={(paused) => {
            onChange({ ...draft, paused });
          }}
        />
        {draft.runner?.kind === "agent" ? (
          <Check
            checked={draft.mode === "continue"}
            label="Carry on in the Agent's chat instead of a new Session each run"
            onChange={(on) => {
              onChange({ ...draft, mode: on ? "continue" : "new" });
            }}
          />
        ) : null}
        {draft.scheduleKind === "interval" ? (
          <DraftInput
            {...edit}
            field="startsAt"
            hint="Empty starts it now"
            label="First fire"
            type="datetime-local"
          />
        ) : null}
        {draft.scheduleKind === "event" ? null : (
          <div className={ROW}>
            <DraftInput
              {...edit}
              field="precheck"
              hint="A script in the Project that decides each run: exit 0 runs it"
              label="Precheck command"
              mono
              placeholder="/bin/sh scripts/precheck.sh"
            />
            <DraftInput
              {...edit}
              field="precheckSeconds"
              label="Seconds it may run"
              type="number"
            />
          </div>
        )}
      </div>
    </details>
  );
};

/** Name and the prompt each fire sends. */
export const TextFields = ({ draft, onChange }: Edit) => (
  <>
    <DraftInput
      draft={draft}
      field="name"
      label="Name"
      onChange={onChange}
      placeholder="Nightly triage"
    />
    <Labelled label="Prompt">
      {(id) => (
        <textarea
          className={cn(
            FIELD_INPUT,
            "h-auto min-h-28 py-2 leading-[var(--shell-lh-row)]",
          )}
          id={id}
          onChange={(event) => {
            onChange({ ...draft, prompt: event.target.value });
          }}
          placeholder="What each run asks, as you would write the first message."
          value={draft.prompt}
        />
      )}
    </Labelled>
  </>
);
