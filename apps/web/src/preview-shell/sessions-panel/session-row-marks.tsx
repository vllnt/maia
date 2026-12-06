import { Badge } from "@vllnt/ui";
import { Bot, Target } from "lucide-react";

import { STATE_WORDS } from "../../words";
import { AsciiSpinner } from "../ascii";
import { TONE_TEXT } from "../settings";

import type { RowDot } from "./session-row";

import type { SessionRow } from "..";

const BOX = "h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0";
const DOT = `block ${BOX}`;

/**
 * The status mark of a row: a filled yellow dot (needs you), the ASCII
 * spinner (working), a hollow ring (idle and unread), a filled green dot
 * (done) or a small red triangle (failed), so the shape says the state as well
 * as the colour. The spinner stays neutral: colour is for a status.
 */
export const StatusDot = ({ dot }: { readonly dot: RowDot }) => {
  switch (dot) {
    case "attention":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full bg-current ${TONE_TEXT["needs-you"]}`}
        />
      );

    case "done":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full bg-current ${TONE_TEXT.ok}`}
        />
      );

    case "failed":
      return (
        <svg
          aria-hidden="true"
          className={`${DOT} ${TONE_TEXT.broken}`}
          fill="currentColor"
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth={1}
          viewBox="0 0 8 8"
        >
          <path d="M4 1.1 7 6.9H1z" />
        </svg>
      );

    case "running":
      return (
        <span
          aria-hidden="true"
          className={`flex items-center justify-center ${BOX} text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]`}
        >
          <AsciiSpinner label={STATE_WORDS.working} motion="run" />
        </span>
      );

    case "open":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full border-[1.5px] border-current ${TONE_TEXT.off}`}
        />
      );
  }
};

/**
 * The word beside the cause of a failed Session, on @vllnt/ui's danger
 * tint: the list says "Failed" in words, not by colour alone. The text
 * keeps the foreground role, since red text on its own red tint falls
 * below 4.5:1 at this size.
 */
export const ErrorPill = () => (
  <Badge className="shrink-0" size="inline" tone="danger-tint">
    {STATE_WORDS.failed}
  </Badge>
);

/** What a goal marker says: the goal's text, with its state unless active. */
export const goalLabelOf = ({
  state,
  text,
}: NonNullable<SessionRow["goal"]>): string =>
  state === "active" ? `Goal: ${text}` : `Goal (${state}): ${text}`;

/** What a sub-agent count says, in words. */
export const childrenLabelOf = (count: number): string =>
  `${String(count)} sub-agent${count === 1 ? "" : "s"} working`;

/**
 * A listed Session's open goal and its working sub-agents, before its
 * title, where a row's hover actions never cover them: a target whose hover
 * names the goal (opening the Session shows the whole goal over its
 * composer), and a count of the child Sessions that work now. A Session
 * with neither shows nothing.
 */
export const SessionMarks = ({
  session: { goal, runningChildren },
}: {
  readonly session: Pick<SessionRow, "goal" | "runningChildren">;
}) =>
  goal === undefined && runningChildren === undefined ? null : (
    <span className="inline-flex shrink-0 items-center gap-x-1.5 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
      {goal === undefined ? null : (
        <span
          aria-label={goalLabelOf(goal)}
          className="inline-flex"
          role="img"
          title={goalLabelOf(goal)}
        >
          <Target aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
        </span>
      )}
      {runningChildren === undefined ? null : (
        <span
          aria-label={childrenLabelOf(runningChildren)}
          className="inline-flex items-center gap-x-0.5 tabular-nums"
          role="img"
          title={childrenLabelOf(runningChildren)}
        >
          <Bot aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
          <span aria-hidden="true">{runningChildren}</span>
        </span>
      )}
    </span>
  );
