import {
  type FieldErrors,
  NO_AGENT,
  type RoutineForm,
} from "../operations/index.js";

import type { AgentChoices } from "./agent-choices.js";
import {
  AgentField,
  type Change,
  ExecutorField,
  PromptField,
  ScheduleFields,
  ScheduleKinds,
  TargetChoices,
  TextField,
} from "./controls.js";
import type { FocusTarget } from "./focus.js";

/** Who runs the Routine: an Agent and the Session it fires into, or, with no Agent, an executor. */
const OwnerFields = ({
  agents,
  errors,
  form,
  onChange,
}: {
  readonly agents: AgentChoices;
  readonly errors: FieldErrors;
  readonly form: RoutineForm;
  readonly onChange: Change;
}) => (
  <>
    <AgentField agents={agents} onChange={onChange} value={form.agentId} />
    {form.agentId === NO_AGENT ? (
      <ExecutorField
        error={errors.executor}
        onChange={onChange}
        value={form.executor}
      />
    ) : (
      <TargetChoices onChange={onChange} value={form.mode} />
    )}
  </>
);

export const RoutineFields = ({
  agents,
  busy,
  errors,
  focusRef,
  form,
  onChange,
  onPreview,
}: {
  readonly agents: AgentChoices;
  readonly busy: boolean;
  readonly errors: FieldErrors;
  readonly focusRef: FocusTarget;
  readonly form: RoutineForm;
  readonly onChange: Change;
  readonly onPreview: () => void;
}) => (
  <form
    className="routine-form"
    noValidate
    onSubmit={(event) => {
      event.preventDefault();
      onPreview();
    }}
  >
    <fieldset className="routine-group" disabled={busy}>
      <legend className="visually-hidden">Routine details</legend>
      <TextField
        error={errors.name}
        id="routine-name"
        inputRef={focusRef}
        label="Name"
        onChange={(name) => {
          onChange({ name });
        }}
        value={form.name}
      />
      <OwnerFields
        agents={agents}
        errors={errors}
        form={form}
        onChange={onChange}
      />
      <PromptField
        error={errors.prompt}
        onChange={onChange}
        value={form.prompt}
      />
      <ScheduleKinds onChange={onChange} value={form.scheduleKind} />
      <ScheduleFields errors={errors} form={form} onChange={onChange} />
      <label className="routine-choice">
        <input
          checked={form.paused}
          onChange={(event) => {
            onChange({ paused: event.currentTarget.checked });
          }}
          type="checkbox"
        />
        <span>Create paused</span>
      </label>
    </fieldset>
    <div className="routine-actions">
      <button disabled={busy} type="submit">
        Preview
      </button>
    </div>
  </form>
);
