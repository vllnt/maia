import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { MIN_ROUTINE_INTERVAL_MINUTES } from "@maiaos/sdk";

import {
  type PreviewConfirmRun,
  type PreviewConfirmState,
  usePreviewConfirm,
} from "../../command/index.js";
import { type HostRequest, useHost } from "../../host/index.js";
import { Heading, Meta, Moment, ProjectScope } from "../../screens/index.js";

import {
  emptyForm,
  EXECUTORS,
  type FieldErrors,
  type RoutineForm,
  type ScheduleKind,
  validateDraft,
} from "./create-draft.js";
import {
  confirmCreate,
  type Created,
  type CreatePreview,
  previewCreate,
  type RoutineDraft,
} from "./operations.js";

type CreateState = PreviewConfirmState<CreatePreview, Created>;

type FailedState = Extract<CreateState, { readonly status: "failed" }>;

type Change = (change: Partial<RoutineForm>) => void;

const SCHEDULE_KINDS: readonly {
  readonly kind: ScheduleKind;
  readonly label: string;
}[] = [
  { kind: "cron", label: "Cron" },
  { kind: "event", label: "Event" },
];

const NO_ERRORS: FieldErrors = {};

const FIX_FIELDS = "Fix the marked fields, then preview again.";

/** Words for the Node's codes, whether the command classes a refusal as `invalid` or as `unknown`. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  routine_event_unknown:
    "The Node does not know this event kind. Use a kind it records, such as session.stopped.",
  routine_interval_too_short: `The schedule fires more often than every ${MIN_ROUTINE_INTERVAL_MINUTES} minutes. Choose a longer interval.`,
  routine_limit_reached:
    "This Project holds as many live Routines as it may. Disable one, then try again.",
  routine_schedule_invalid:
    "The Node does not accept this schedule. Check the expression, time zone or event kind.",
};

const failureText = (failure: FailedState): string => {
  switch (failure.reason) {
    case "conflict":
      return failure.stage === "confirm"
        ? "The preview expired or the Project changed. Preview again."
        : "The Project changed or is gone. Pick it again, then preview.";
    case "denied":
      return "This session may not create Routines.";
    case "invalid":
      return (
        CODE_TEXT[failure.code] ??
        "The Node refused this Routine. Check its fields."
      );
    case "offline":
      return failure.stage === "confirm"
        ? "The Node did not answer, so the Routine may already exist. Try again to find out."
        : "The Node did not answer. Try again.";
    case "unavailable":
      return "This Node does not offer Routine creation yet.";
    case "unknown":
      return (
        (failure.code === undefined ? undefined : CODE_TEXT[failure.code]) ??
        "The Node could not create the Routine."
      );
  }
};

/** The preview the command holds: after a preview, during its confirmation, and after a confirmation the Node did not answer. */
const heldPreview = (state: CreateState): CreatePreview | undefined =>
  state.status === "previewed" ||
  state.status === "confirming" ||
  state.status === "failed"
    ? state.preview
    : undefined;

const statusText = (state: CreateState, invalidFields: boolean): string => {
  switch (state.status) {
    case "confirming":
      return "Creating the Routine…";
    case "done":
      return `Created ${state.receipt.routine.name} (${state.receipt.routine.state})`;
    case "failed":
      return invalidFields ? FIX_FIELDS : failureText(state);
    case "idle":
      return invalidFields ? FIX_FIELDS : "";
    case "previewed":
      return "Preview ready. Review it, then create the Routine.";
    case "previewing":
      return "Asking the Node for a preview…";
  }
};

/** The element a stage marks to take focus when it appears: its heading, or its first control. */
export type FocusTarget = (element: HTMLElement | null) => void;

/** Whether focus has dropped to the page, as when the control that held it left the page or turned disabled. */
const focusLost = (): boolean => {
  const { activeElement, body } = document;
  return (
    activeElement === null ||
    activeElement === body ||
    activeElement.matches(":disabled")
  );
};

/**
 * Keeps focus with the stage a person works in. When `stage` changes, the
 * control that held focus has left or turned disabled: this moves focus to the
 * element the returned ref marks in the new stage. It does nothing on the first
 * render, and nothing while the person has put focus elsewhere.
 */
export const useStageFocus = (stage: string): FocusTarget => {
  const target = useRef<HTMLElement | null>(null);
  const shown = useRef(stage);
  useEffect(() => {
    if (shown.current === stage) return;
    shown.current = stage;
    if (focusLost()) target.current?.focus();
  }, [stage]);
  return useCallback((element) => {
    target.current = element;
  }, []);
};

/** The two requests of a create or an import: the preview of a draft, then the confirmation that sends back what the preview bound. */
export const routineCreateRun = (
  request: HostRequest,
): PreviewConfirmRun<RoutineDraft, CreatePreview, Created> => ({
  confirm: (draft, preview, call) =>
    confirmCreate(request, { draft, preview }, call),
  preview: (draft, call) => previewCreate(request, draft, call),
});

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

const TextField = ({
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

const ScheduleFields = ({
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

const ScheduleKinds = ({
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

const ExecutorField = ({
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

const PromptField = ({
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

const RoutineFields = ({
  busy,
  errors,
  focusRef,
  form,
  onChange,
  onPreview,
}: {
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
      <ExecutorField
        error={errors.executor}
        onChange={onChange}
        value={form.executor}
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

const ScheduleSummary = ({ preview }: { readonly preview: CreatePreview }) => {
  const { schedule } = preview;
  return "event" in schedule
    ? `Fires on each ${schedule.event} event`
    : `${schedule.expression} (${schedule.timezone})`;
};

const NextFires = ({ preview }: { readonly preview: CreatePreview }) =>
  "event" in preview.schedule ? null : (
    <>
      <h3>Next fires</h3>
      {preview.nextFires.length === 0 ? (
        <p className="empty">The Node lists no upcoming fire.</p>
      ) : (
        <ol aria-label="Next fires" className="runs">
          {preview.nextFires.map((iso) => (
            <li key={iso}>
              <Moment iso={iso} />
            </li>
          ))}
        </ol>
      )}
    </>
  );

const PreviewPanel = ({
  focusRef,
  onBack,
  onConfirm,
  onRetry,
  preview,
  state,
}: {
  readonly focusRef: FocusTarget;
  readonly onBack: () => void;
  readonly onConfirm: () => void;
  readonly onRetry: () => void;
  readonly preview: CreatePreview;
  readonly state: CreateState;
}) => {
  const busy = state.status === "confirming";
  return (
    <section
      aria-labelledby="routine-preview-title"
      className="routine-preview"
    >
      <h2 id="routine-preview-title" ref={focusRef} tabIndex={-1}>
        Preview
      </h2>
      <Meta
        items={[
          ["Name", preview.name],
          ["Routine ID", preview.routineId],
          ["Schedule", <ScheduleSummary key="schedule" preview={preview} />],
          ["Expires", <Moment iso={preview.expiresAt} key="expires" />],
        ]}
      />
      <NextFires preview={preview} />
      <div className="routine-actions">
        {state.status === "failed" ? (
          <button onClick={onRetry} type="button">
            Try again
          </button>
        ) : (
          <button disabled={busy} onClick={onConfirm} type="button">
            Create routine
          </button>
        )}
        <button disabled={busy} onClick={onBack} type="button">
          Back to edit
        </button>
      </div>
    </section>
  );
};

/** What the New routine screen needs to draw a form and the state of its command. */
export type CreateRoutineViewProps = {
  readonly errors: FieldErrors;
  readonly form: RoutineForm;
  readonly onAnother: () => void;
  readonly onBack: () => void;
  readonly onChange: Change;
  readonly onConfirm: () => void;
  readonly onPreview: () => void;
  readonly onRetry: () => void;
  readonly state: CreateState;
};

type StageKind = "done" | "form" | "preview";

const stageOf = (state: CreateState): StageKind => {
  if (state.status === "done") return "done";
  return heldPreview(state) === undefined ? "form" : "preview";
};

const Stage = ({
  errors,
  focusRef,
  form,
  onAnother,
  onBack,
  onChange,
  onConfirm,
  onPreview,
  onRetry,
  state,
}: CreateRoutineViewProps & { readonly focusRef: FocusTarget }) => {
  const preview = heldPreview(state);
  if (state.status === "done")
    return (
      <div className="routine-actions">
        <button onClick={onAnother} ref={focusRef} type="button">
          Create another
        </button>
      </div>
    );
  if (preview !== undefined)
    return (
      <PreviewPanel
        focusRef={focusRef}
        onBack={onBack}
        onConfirm={onConfirm}
        onRetry={onRetry}
        preview={preview}
        state={state}
      />
    );
  return (
    <RoutineFields
      busy={state.status === "previewing"}
      errors={errors}
      focusRef={focusRef}
      form={form}
      onChange={onChange}
      onPreview={onPreview}
    />
  );
};

/**
 * The form, the Node's preview or the created Routine, by the state of the
 * command, with one polite status line that words each change. It renders and
 * moves focus to the new stage when the stage changes; the caller holds the
 * form and the command.
 */
export const CreateRoutineView = (props: CreateRoutineViewProps) => {
  const focusRef = useStageFocus(stageOf(props.state));
  return (
    <>
      <Stage {...props} focusRef={focusRef} />
      <p
        aria-live="polite"
        className="routine-status"
        data-status={props.state.status}
        role="status"
      >
        {statusText(props.state, Object.keys(props.errors).length > 0)}
      </p>
    </>
  );
};

const RoutineCreator = ({ projectId }: { readonly projectId: string }) => {
  const { request } = useHost();
  const create = usePreviewConfirm(routineCreateRun(request));
  const [form, setForm] = useState(emptyForm);
  const [attempted, setAttempted] = useState(false);
  const checked = validateDraft(form, projectId);
  return (
    <CreateRoutineView
      errors={attempted && !checked.ok ? checked.errors : NO_ERRORS}
      form={form}
      onAnother={() => {
        create.reset();
        setForm(emptyForm());
        setAttempted(false);
      }}
      onBack={() => {
        create.reset();
      }}
      onChange={(change) => {
        setForm((current) => ({ ...current, ...change }));
      }}
      onConfirm={() => {
        create.confirm();
      }}
      onPreview={() => {
        setAttempted(true);
        if (checked.ok) create.start(checked.draft);
      }}
      onRetry={() => {
        create.retry();
      }}
      state={create.state}
    />
  );
};

/**
 * The New routine screen: a form for a cron or an event Routine in a Project,
 * the Node's preview of it, and the confirmation that creates it. The preview
 * appears as the Node returned it, and the confirmation sends back its digest
 * and proof under the command ID of the preview.
 */
export const CreateRoutineScreen = () => (
  <>
    <Heading
      summary="Preview a Routine on this Node, then create it."
      title="New routine"
    />
    <ProjectScope noun="Routines">
      {(projectId) => <RoutineCreator projectId={projectId} />}
    </ProjectScope>
  </>
);
