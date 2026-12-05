"use client";

import { type ReactNode, useEffect, useRef } from "react";

import type { CommandRun, HarnessTools } from "../../chat-tools";
import { TONE_TEXT } from "../../settings";

export type CommandConfirmProps = Pick<
  HarnessTools,
  "askAgain" | "cancel" | "confirm" | "retry" | "run"
>;

const BAR =
  "mb-[var(--shell-composer-gap)] flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const BUTTON =
  "min-h-7 rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const MONO = "font-mono text-[oklch(var(--shell-text-primary))]";

/** What the bar shows for one step: its words, how they read out, and its buttons. */
type Step = {
  readonly buttons: readonly (readonly [string, () => void])[];
  readonly role?: "alert" | "status";
  readonly words: ReactNode;
};

const Line = ({ line }: { readonly line: string }) => (
  <span className={MONO}>{line}</span>
);

/** What Run asks: the command, what it does, and when it runs. */
const Question = ({
  does,
  line,
}: {
  readonly does: string;
  readonly line: ReactNode;
}) => (
  <>
    <span className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
      Run {line}?
    </span>{" "}
    {does} It runs as the next turn, after any running one.
  </>
);

/** The step of a run that shows; none while idle. */
const stepOf = (
  run: Exclude<CommandRun, { status: "idle" }>,
  { askAgain, cancel, confirm, retry }: Omit<CommandConfirmProps, "run">,
): Step => {
  const line = <Line line={run.line} />;
  switch (run.status) {
    case "ready":
      return {
        buttons: [
          ["Run", confirm],
          ["Cancel", cancel],
        ],
        words: <Question does={run.does} line={line} />,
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
    case "unanswered":
      return {
        buttons: [
          ["Try again", retry],
          ["Dismiss", cancel],
        ],
        role: "alert",
        words: (
          <>
            The Node did not answer, so {line} may have run. Try again asks for
            the same run: the Node runs it once.
          </>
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
 * goes; an offer that ran out offers to ask again; no answer says it may
 * have run and offers the same run again; a refusal says what happened in
 * plain words. Esc on any button cancels.
 */
export const CommandConfirm = ({ run, ...presses }: CommandConfirmProps) => {
  const bar = useRef<HTMLDivElement>(null);
  const asking = run.status === "ready" ? run.line : undefined;
  useEffect(() => {
    if (asking !== undefined)
      bar.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [asking]);
  if (run.status === "idle") return null;
  const { buttons, role, words } = stepOf(run, presses);
  /** A step that offers a choice (Run, Ask again or Try again, and Cancel) reads as one group. */
  const grouped = buttons.length > 1;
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
