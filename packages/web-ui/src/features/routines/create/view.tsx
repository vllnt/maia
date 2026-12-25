import { MIN_ROUTINE_INTERVAL_MINUTES } from "@maiaos/sdk";

import { busyText, type PreviewConfirmState } from "../../../command/index.js";
import { Meta, Moment } from "../../../screens/index.js";
import {
  type Created,
  type CreatePreview,
  type FieldErrors,
  type RoutineForm,
  scheduleLabel,
} from "../operations/index.js";

import type { AgentChoices } from "./agent-choices.js";
import type { Change } from "./controls.js";
import { type FocusTarget, useStageFocus } from "./focus.js";
import { RoutineFields } from "./form.js";

type CreateState = PreviewConfirmState<CreatePreview, Created>;

type FailedState = Extract<CreateState, { readonly status: "failed" }>;

const FIX_FIELDS = "Fix the marked fields, then preview again.";

/** Words for the Node's codes, whether the command classes a refusal as `invalid` or as `unknown`. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  agent_disabled:
    "This Agent is disabled. Choose another Agent, or enable it first.",
  home_session_unavailable:
    "This Agent has no home Session yet. Choose New Session per run, or start the Agent first.",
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
    case "busy":
      return busyText(failure);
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

const ScheduleSummary = ({ preview }: { readonly preview: CreatePreview }) => {
  const { schedule } = preview;
  return "event" in schedule
    ? `Fires on each ${schedule.event} event`
    : scheduleLabel(schedule);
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
  readonly agents: AgentChoices;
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

/** What moves focus: a new stage, or a request of the same stage that failed, since its button turned disabled while it ran. */
const focusKeyOf = (state: CreateState): string =>
  state.status === "failed" ? `${stageOf(state)} failed` : stageOf(state);

const Stage = ({
  agents,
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
      agents={agents}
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
  const focusRef = useStageFocus(focusKeyOf(props.state));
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
