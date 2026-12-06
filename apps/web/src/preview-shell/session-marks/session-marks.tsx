import { Bot, Target } from "lucide-react";

/** A listed Session's open goal: its state and the start of its text. */
export type SessionGoalMark = {
  readonly state: "active" | "blocked" | "paused";
  readonly text: string;
};

/** What a goal marker says: the goal's text, with its state unless active. */
const goalLabelOf = ({ state, text }: SessionGoalMark): string =>
  state === "active" ? `Goal: ${text}` : `Goal (${state}): ${text}`;

/** What a sub-agent count says, in words. */
const childrenLabelOf = (count: number): string =>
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
  readonly session: {
    readonly goal?: SessionGoalMark;
    readonly runningChildren?: number;
  };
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
