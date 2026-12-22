import type { RoutineView } from "../..";

const STATE_WORDS: Readonly<Record<RoutineView["state"], string>> = {
  active: "Active",
  disabled: "Disabled",
  paused: "Paused",
};

export const routineStateWordsOf = (routine: RoutineView) =>
  STATE_WORDS[routine.state];

/** The line under a Routine's name: schedule, Agent and the next fire, or why it does not fire. */
export const routineDetailOf = (routine: RoutineView, agent?: string) =>
  [
    routine.schedule.summary,
    agent,
    routine.state === "active" && routine.nextRun !== undefined
      ? `next ${routine.nextRun}`
      : undefined,
    routine.state === "active" ? undefined : STATE_WORDS[routine.state],
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
