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
 * Over the composer: whether the Session runs, holds under a pause or
 * stopped, its
 * Pause or Resume, the pause's one confirm, and the Node's words when it
 * refused.
 */
export const ControlBar = (props: ControlBarProps) => {
  const {
    action,
    busy,
    confirm,
    label,
    onCancel,
    onConfirm,
    onPause,
    onResume,
    problem,
  } = props;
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
