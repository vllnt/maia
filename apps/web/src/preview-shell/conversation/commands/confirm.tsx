"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";

import type { CommandRun, HarnessTools } from "../../chat-tools";

export type CommandConfirmProps = Pick<
  HarnessTools,
  "askAgain" | "cancel" | "confirm" | "run"
>;

const BAR =
  "mb-[var(--shell-composer-gap)] flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const BUTTON =
  "min-h-7 rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const MONO = "font-mono text-[oklch(var(--shell-text-primary))]";

/** What the status line says while the Node works on a command, or once it took it. */
const statusLineOf = (
  run: Extract<CommandRun, { status: "confirming" | "done" | "previewing" }>,
): string => {
  if (run.status === "previewing") return `Asking the Node about ${run.line}…`;
  if (run.status === "confirming") return `Running ${run.line}…`;
  return `${run.line} sent. It runs as the next turn.`;
};

/** One button of the bar; Esc on any of them cancels. */
const BarButton = ({
  buttonRef,
  children,
  onEscape,
  onPress,
}: {
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
  readonly children: ReactNode;
  readonly onEscape: () => void;
  readonly onPress: () => void;
}) => (
  <button
    className={BUTTON}
    onClick={onPress}
    onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    }}
    ref={buttonRef}
    type="button"
  >
    {children}
  </button>
);

/**
 * A mutating command waiting for the person: what it does, Run and Cancel.
 * The person asked for it a moment ago, so Run takes the focus, and Esc
 * cancels.
 */
const Ready = ({
  cancel: handleCancel,
  confirm: handleConfirm,
  run,
}: Pick<CommandConfirmProps, "cancel" | "confirm"> & {
  readonly run: Extract<CommandRun, { status: "ready" }>;
}) => {
  const runButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    runButton.current?.focus({ preventScroll: true });
  }, [run.line]);
  return (
    <div aria-label={`Run ${run.line}`} className={BAR} role="group">
      <p className="m-0 min-w-0 flex-1">
        <span className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
          Run <span className={MONO}>{run.line}</span>?
        </span>{" "}
        {run.does} It runs as the next turn, after any running one.
      </p>
      <BarButton
        buttonRef={runButton}
        onEscape={handleCancel}
        onPress={handleConfirm}
      >
        Run
      </BarButton>
      <BarButton onEscape={handleCancel} onPress={handleCancel}>
        Cancel
      </BarButton>
    </div>
  );
};

/** An offer that ran out or that a change of the Session voided: nothing went, and the person can ask again. */
const Expired = ({
  askAgain: handleAskAgain,
  cancel: handleCancel,
  line,
}: Pick<CommandConfirmProps, "askAgain" | "cancel"> & {
  readonly line: string;
}) => (
  <div aria-label={`Run ${line}`} className={BAR} role="group">
    <p className="m-0 min-w-0 flex-1" role="status">
      The offer to run <span className={MONO}>{line}</span> no longer holds: it
      ran out, or the Session changed. Nothing went to the Session.
    </p>
    <BarButton onEscape={handleCancel} onPress={handleAskAgain}>
      Ask again
    </BarButton>
    <BarButton onEscape={handleCancel} onPress={handleCancel}>
      Cancel
    </BarButton>
  </div>
);

/**
 * Over the composer, in the page and not in a dialog: where running one
 * executor command stands. A mutating command asks first, with Run and
 * Cancel; one that reads shows a status line while it goes; an offer that
 * ran out offers to ask again; a refusal says what to do in plain words.
 */
export const CommandConfirm = ({
  askAgain,
  cancel: handleCancel,
  confirm,
  run,
}: CommandConfirmProps) => {
  switch (run.status) {
    case "idle":
      return null;
    case "ready":
      return <Ready cancel={handleCancel} confirm={confirm} run={run} />;
    case "expired":
      return (
        <Expired askAgain={askAgain} cancel={handleCancel} line={run.line} />
      );
    case "failed":
      return (
        <div className={BAR}>
          <p
            className="m-0 min-w-0 flex-1 text-[oklch(var(--status-failed))]"
            role="alert"
          >
            <span className={MONO}>{run.line}</span> did not run. {run.text}
          </p>
          <BarButton onEscape={handleCancel} onPress={handleCancel}>
            Dismiss
          </BarButton>
        </div>
      );
    case "confirming":
    case "done":
    case "previewing":
      return (
        <div className={BAR}>
          <p className="m-0 min-w-0 flex-1" role="status">
            {statusLineOf(run)}
          </p>
          {run.status === "done" ? (
            <BarButton onEscape={handleCancel} onPress={handleCancel}>
              Dismiss
            </BarButton>
          ) : null}
        </div>
      );
  }
};
