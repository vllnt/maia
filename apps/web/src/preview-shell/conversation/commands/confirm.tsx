"use client";

import { type ReactNode, useEffect, useRef } from "react";

import type { CommandRun, HarnessTools } from "../../chat-tools";
import { TONE_TEXT } from "../../settings";

export type CommandConfirmProps = Pick<
  HarnessTools,
  "askAgain" | "cancel" | "confirm" | "run"
>;

const BAR =
  "mb-[var(--shell-composer-gap)] flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const BUTTON =
  "min-h-7 rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const MONO = "font-mono text-[oklch(var(--shell-text-primary))]";

/** What the bar shows for one step: its words, how they read out, and its buttons, the first of them focused when it asks. */
type Step = {
  readonly asks?: true;
  readonly buttons: readonly (readonly [string, () => void])[];
  readonly role?: "alert" | "status";
  readonly words: ReactNode;
};

const Line = ({ line }: { readonly line: string }) => (
  <span className={MONO}>{line}</span>
);

/** The step of a run that shows; none while idle. */
const stepOf = (
  run: Exclude<CommandRun, { status: "idle" }>,
  { askAgain, cancel, confirm }: Omit<CommandConfirmProps, "run">,
): Step => {
  const line = <Line line={run.line} />;
  switch (run.status) {
    case "ready":
      return {
        asks: true,
        buttons: [
          ["Run", confirm],
          ["Cancel", cancel],
        ],
        words: (
          <>
            <span className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
              Run {line}?
            </span>{" "}
            {run.does} It runs as the next turn, after any running one.
          </>
        ),
      };
    case "expired":
      return {
        buttons: [
          ["Ask again", askAgain],
          ["Cancel", cancel],
        ],
        role: "status",
        words: (
          <>
            The offer to run {line} no longer holds: it ran out, or the Session
            changed. Nothing went to the Session.
          </>
        ),
      };
    case "failed":
      return {
        buttons: [["Dismiss", cancel]],
        role: "alert",
        words: (
          <span className={TONE_TEXT.broken}>
            {line} did not run. {run.text}
          </span>
        ),
      };
    case "previewing":
      return {
        buttons: [],
        role: "status",
        words: <>Asking the Node about {line}…</>,
      };
    case "confirming":
      return { buttons: [], role: "status", words: <>Running {line}…</> };
    case "done":
      return {
        buttons: [["Dismiss", cancel]],
        role: "status",
        words: <>{line} sent. It runs as the next turn.</>,
      };
  }
};

/**
 * Over the composer, in the page and not in a dialog: where running one
 * executor command stands. A mutating command asks first, with Run (which
 * takes the focus) and Cancel; one that reads shows a status line while it
 * goes; an offer that ran out offers to ask again; a refusal says what
 * happened in plain words. Esc on any button cancels.
 */
export const CommandConfirm = ({ run, ...presses }: CommandConfirmProps) => {
  const bar = useRef<HTMLDivElement>(null);
  const asking = run.status === "ready" ? run.line : undefined;
  useEffect(() => {
    if (asking !== undefined)
      bar.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [asking]);
  if (run.status === "idle") return null;
  const { asks, buttons, role, words } = stepOf(run, presses);
  const grouped = asks === true || run.status === "expired";
  /** A press, then the focus back in the message box under the bar. */
  const pressing = (press: () => void) => {
    const field = bar.current?.parentElement?.querySelector("textarea");
    press();
    field?.focus();
  };
  return (
    <div
      className={BAR}
      ref={bar}
      {...(grouped ? { "aria-label": `Run ${run.line}`, role: "group" } : {})}
    >
      <p className="m-0 min-w-0 flex-1" role={role}>
        {words}
      </p>
      {buttons.map(([label, press]) => (
        <button
          className={BUTTON}
          key={label}
          onClick={() => {
            pressing(press);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            pressing(presses.cancel);
          }}
          type="button"
        >
          {label}
        </button>
      ))}
    </div>
  );
};
