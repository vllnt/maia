import {
  busyText,
  type CommandFailure,
  type PreviewConfirmHandle,
  usePreviewConfirm,
} from "../../../command/index.js";
import { useHost } from "../../../host/index.js";
import { Moment } from "../../../screens/index.js";
import type {
  Created,
  CreatePreview,
  RoutineDraft,
} from "../operations/index.js";
import { routineCreateRun, useStageFocus } from "../operations/index.js";

/** What one routine import holds: a preview of the draft, then its confirmation. */
export type ImportHandle = PreviewConfirmHandle<
  RoutineDraft,
  CreatePreview,
  Created
>;

const CODE_TEXT: ReadonlyMap<string, string> = new Map([
  ["internal_error", "The Node failed while importing."],
  ["routine_event_unknown", "The Node does not know this event."],
  [
    "routine_interval_too_short",
    "The schedule fires more often than the Node allows.",
  ],
  ["routine_schedule_invalid", "The Node does not accept this schedule."],
  ["storage_failed", "The Node could not store the Routine."],
]);

const failureText = (name: string, failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return `${name} changed, is gone, or its preview expired. Import it again.`;
    case "denied":
      return `This session may not import ${name}.`;
    case "invalid":
      return (
        CODE_TEXT.get(failure.code) ??
        failure.message ??
        `The Node refused ${name}.`
      );
    case "offline":
      return `The Node did not answer, so ${name} may or may not be imported. Retrying is safe.`;
    case "unavailable":
      return "Not on this Node yet: it does not offer routine import.";
    case "unknown":
      return (
        (failure.code === undefined
          ? undefined
          : CODE_TEXT.get(failure.code)) ?? `The Node could not import ${name}.`
      );
  }
};

const statusText = (name: string, state: ImportHandle["state"]): string => {
  switch (state.status) {
    case "confirming":
      return `Importing ${name}…`;
    case "done":
      return `Imported ${state.receipt.routine.name} (${state.receipt.routine.state})`;
    case "failed":
      return failureText(name, state);
    case "idle":
      return "";
    case "previewed":
      return `Preview ready for ${name}. Check the next fires, then confirm.`;
    case "previewing":
      return `Previewing ${name}…`;
  }
};

/** When the Routine would fire: the next times of a cron schedule, or the event of an event schedule. */
const NextFires = ({ preview }: { readonly preview: CreatePreview }) =>
  "event" in preview.schedule ? (
    <p className="excerpt">
      Fires each time the Node journals a {preview.schedule.event} event.
    </p>
  ) : (
    <ol aria-label="Next fires" className="runs">
      {preview.nextFires.map((iso) => (
        <li key={iso}>
          <Moment iso={iso} />
        </li>
      ))}
    </ol>
  );

/** The one button a routine import offers in its state, and none when the state offers nothing more to press. */
type Control = {
  readonly disabled: boolean;
  readonly handleClick: () => void;
  readonly label: string;
};

const controlOf = (
  draft: RoutineDraft,
  { confirm, retry, start, state }: ImportHandle,
): Control | undefined => {
  const { name } = draft;
  if (state.status === "done") return undefined;
  if (state.status === "previewed" || state.status === "confirming")
    return {
      disabled: state.status === "confirming",
      handleClick: confirm,
      label: `Confirm import of ${name}`,
    };
  if (state.status === "failed" && state.reason === "offline")
    return {
      disabled: false,
      handleClick: retry,
      label: `Retry import of ${name}`,
    };
  if (
    state.status === "failed" &&
    (state.reason === "denied" || state.reason === "unavailable")
  )
    return undefined;
  return {
    disabled: state.status === "previewing",
    handleClick: () => {
      start(draft);
    },
    label: `Import ${name}`,
  };
};

/**
 * The control and the outcome of one routine import, for a handle in any
 * state: the import button, the next fires and the confirm button, and a
 * polite status line for what the Node answered. When the state changes, focus
 * moves to the button of the new state, or to the status line when the state
 * offers no button.
 */
export const ImportControls = ({
  draft,
  handle,
}: {
  readonly draft: RoutineDraft;
  readonly handle: ImportHandle;
}) => {
  const focusRef = useStageFocus(handle.state.status);
  const control = controlOf(draft, handle);
  return (
    <>
      {handle.state.status === "previewed" ||
      handle.state.status === "confirming" ? (
        <NextFires preview={handle.state.preview} />
      ) : null}
      <div className="routine-actions">
        {control === undefined ? null : (
          <button
            disabled={control.disabled}
            onClick={control.handleClick}
            ref={focusRef}
            type="button"
          >
            {control.label}
          </button>
        )}
        <p
          aria-live="polite"
          className="routine-status"
          data-status={handle.state.status}
          ref={control === undefined ? focusRef : undefined}
          role="status"
          tabIndex={control === undefined ? -1 : undefined}
        >
          {statusText(draft.name, handle.state)}
        </p>
      </div>
    </>
  );
};

/**
 * Imports one routine: previews it, shows the next fires, and creates it on a
 * confirmation and not before. One component per plan row owns the hook, so
 * each row holds its own command.
 */
export const ImportAction = ({ draft }: { readonly draft: RoutineDraft }) => {
  const { request } = useHost();
  const handle = usePreviewConfirm(routineCreateRun(request));
  return <ImportControls draft={draft} handle={handle} />;
};
