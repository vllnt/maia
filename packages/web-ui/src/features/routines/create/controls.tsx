import type { ReactNode, Ref } from "react";

import {
  EXECUTORS,
  type FieldErrors,
  NO_AGENT,
  type RoutineForm,
  type RoutineMode,
  type ScheduleKind,
} from "../operations/index.js";

import type { AgentChoices } from "./agent-choices.js";

export type Change = (change: Partial<RoutineForm>) => void;

const SCHEDULE_KINDS: readonly {
  readonly kind: ScheduleKind;
  readonly label: string;
}[] = [
  { kind: "cron", label: "Cron" },
  { kind: "event", label: "Event" },
];

const TARGETS: readonly {
  readonly label: string;
  readonly mode: RoutineMode;
}[] = [
  { label: "New Session per run", mode: "new" },
  { label: "Agent's home Session", mode: "continue" },
];

type ControlProps = {
  readonly "aria-describedby"?: string;
  readonly "aria-invalid": boolean;
  readonly id: string;
};

const Field = ({
  children,
  error,
  hint,
  id,
  label,
}: {
  readonly children: (control: ControlProps) => ReactNode;
  readonly error?: string;
  readonly hint?: string;
  readonly id: string;
  readonly label: string;
}) => {
  const described = [
    hint === undefined ? undefined : `${id}-hint`,
    error === undefined ? undefined : `${id}-error`,
  ].filter((part) => part !== undefined);
  return (
    <div className="routine-field">
      <label htmlFor={id}>{label}</label>
      {children({
        ...(described.length === 0
          ? {}
          : { "aria-describedby": described.join(" ") }),
        "aria-invalid": error !== undefined,
        id,
      })}
      {hint === undefined ? null : (
        <p className="routine-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p className="routine-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
};

export const TextField = ({
  error,
  hint,
  id,
  inputRef,
  label,
  onChange,
  value,
}: {
  readonly error?: string;
  readonly hint?: string;
  readonly id: string;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => (
  <Field error={error} hint={hint} id={id} label={label}>
    {(control) => (
      <input
        {...control}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        ref={inputRef}
        required
        type="text"
        value={value}
      />
    )}
  </Field>
);

export const ScheduleFields = ({
  errors,
  form,
  onChange,
}: {
  readonly errors: FieldErrors;
  readonly form: RoutineForm;
  readonly onChange: Change;
}) =>
  form.scheduleKind === "cron" ? (
    <>
      <TextField
        error={errors.expression}
        hint="Five fields: minute, hour, day, month, weekday. For example 0 9 * * 1-5."
        id="routine-expression"
        label="Cron expression"
        onChange={(expression) => {
          onChange({ expression });
        }}
        value={form.expression}
      />
      <TextField
        error={errors.timezone}
        hint="An IANA time zone name, such as Europe/Paris or UTC."
        id="routine-timezone"
        label="Time zone"
        onChange={(timezone) => {
          onChange({ timezone });
        }}
        value={form.timezone}
      />
    </>
  ) : (
    <TextField
      error={errors.eventKind}
      hint="The kind of event that fires the Routine each time the Node records one, such as session.stopped."
      id="routine-event-kind"
      label="Event kind"
      onChange={(eventKind) => {
        onChange({ eventKind });
      }}
      value={form.eventKind}
    />
  );

export const ScheduleKinds = ({
  onChange,
  value,
}: {
  readonly onChange: Change;
  readonly value: ScheduleKind;
}) => (
  <fieldset className="routine-group">
    <legend>Schedule</legend>
    {SCHEDULE_KINDS.map(({ kind, label }) => (
      <label className="routine-choice" key={kind}>
        <input
          checked={value === kind}
          name="routine-schedule-kind"
          onChange={() => {
            onChange({ scheduleKind: kind });
          }}
          type="radio"
          value={kind}
        />
        <span>{label}</span>
      </label>
    ))}
  </fieldset>
);

/**
 * The executor of a Routine with no Agent.
 *
 * PENDING(DF-F): the executor path goes with row F, when every Routine has an
 * owning Agent.
 */
export const ExecutorField = ({
  error,
  onChange,
  value,
}: {
  readonly error?: string;
  readonly onChange: Change;
  readonly value: string;
}) => (
  <Field error={error} id="routine-executor" label="Executor">
    {(control) => (
      <select
        {...control}
        onChange={(event) => {
          onChange({ executor: event.currentTarget.value });
        }}
        value={value}
      >
        {EXECUTORS.map((executor) => (
          <option key={executor} value={executor}>
            {executor}
          </option>
        ))}
      </select>
    )}
  </Field>
);

/**
 * The Agent that owns the Routine, chosen from the Agents the Node listed for
 * the Project. The first option is no Agent, which keeps the executor path.
 *
 * PENDING(DF-F): row F makes the Agent required, and the "No Agent" option goes.
 */
export const AgentField = ({
  agents,
  onChange,
  value,
}: {
  readonly agents: AgentChoices;
  readonly onChange: Change;
  readonly value: string;
}) => (
  <Field
    hint={
      agents.failed
        ? "The Agents of this Project could not be read."
        : undefined
    }
    id="routine-agent"
    label="Owning Agent"
  >
    {(control) => (
      <select
        {...control}
        onChange={(event) => {
          onChange({ agentId: event.currentTarget.value });
        }}
        value={value}
      >
        <option value={NO_AGENT}>No Agent (runs an executor)</option>
        {agents.agents.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    )}
  </Field>
);

export const TargetChoices = ({
  onChange,
  value,
}: {
  readonly onChange: Change;
  readonly value: RoutineMode;
}) => (
  <fieldset className="routine-group">
    <legend>Target</legend>
    {TARGETS.map(({ label, mode }) => (
      <label className="routine-choice" key={mode}>
        <input
          checked={value === mode}
          name="routine-target"
          onChange={() => {
            onChange({ mode });
          }}
          type="radio"
          value={mode}
        />
        <span>{label}</span>
      </label>
    ))}
  </fieldset>
);

export const PromptField = ({
  error,
  onChange,
  value,
}: {
  readonly error?: string;
  readonly onChange: Change;
  readonly value: string;
}) => (
  <Field error={error} id="routine-prompt" label="Prompt">
    {(control) => (
      <textarea
        {...control}
        onChange={(event) => {
          onChange({ prompt: event.currentTarget.value });
        }}
        required
        rows={6}
        value={value}
      />
    )}
  </Field>
);
