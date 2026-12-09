import { TONE_TEXT } from "../../settings";

import { type ControlView, pauseLineOf } from "./control";

/** The bar with what each of its buttons does. */
export type ControlBarProps = ControlView & {
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
};

const BAR =
  "mb-[var(--shell-composer-gap)] flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const BUTTON =
  "rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-50";

/** The pause the person confirms here, in the page: the one confirm, no dialog over it. */
const PauseConfirm = ({
  busy,
  onCancel,
  onConfirm,
  turns,
}: {
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly turns: number;
}) => (
  <div
    aria-label="Pause this Session"
    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1"
    role="group"
  >
    <p className="m-0 min-w-0 flex-1">{pauseLineOf(turns)}</p>
    <button
      className={BUTTON}
      disabled={busy}
      onClick={onConfirm}
      type="button"
    >
      Pause Session
    </button>
    <button className={BUTTON} disabled={busy} onClick={onCancel} type="button">
      Cancel
    </button>
  </div>
);

/**
 * Goal pause and its confirmation above the composer. A stopped Session
 * resumes inside the composer; failures of either operation stay here. A
 * running turn with nothing to pause or answer draws no bar, since the
 * transcript shows it; its state stays for a screen reader.
 */
export const ControlBar = (props: ControlBarProps) => {
  const {
    action: controlAction,
    busy,
    confirm,
    label: controlLabel,
    onCancel,
    onConfirm,
    onPause,
    onResume,
    problem,
  } = props;
  const stopped = controlLabel === "Stopped";
  const label = stopped ? undefined : controlLabel;
  const action = stopped ? undefined : controlAction;
  if (
    label === undefined &&
    action === undefined &&
    confirm === undefined &&
    problem === undefined
  )
    return null;
  if (action === undefined && confirm === undefined && problem === undefined)
    return (
      <span aria-label="Session state" className="sr-only" role="status">
        {label}
      </span>
    );
  return (
    <div className={BAR}>
      {label === undefined ? null : (
        <span
          aria-label="Session state"
          className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]"
          role="status"
        >
          {label}
        </span>
      )}
      {confirm === undefined ? (
        action === undefined ? null : (
          <button
            className={BUTTON}
            disabled={busy}
            onClick={action === "pause" ? onPause : onResume}
            type="button"
          >
            {action === "pause" ? "Pause" : "Resume"}
          </button>
        )
      ) : (
        <PauseConfirm
          busy={busy}
          onCancel={onCancel}
          onConfirm={onConfirm}
          turns={confirm}
        />
      )}
      {problem === undefined ? null : (
        <p className={`m-0 w-full ${TONE_TEXT.broken}`} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
};
