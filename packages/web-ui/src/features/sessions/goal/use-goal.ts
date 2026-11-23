import { useEffect, useState } from "react";

import type { LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CommandHandle,
  type CommandState,
  useCommand,
} from "../../../command/index.js";
import {
  type Fault,
  launchEffect,
  readOnce,
  useHost,
} from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";

import {
  changeGoal,
  type Goal,
  type GoalChange,
  type GoalChanged,
  MAX_GOAL_TEXT_BYTES,
  showGoal,
  type ShownGoal,
} from "./operations.js";

/** One read of a Session's goal, as a screen shows it: the goal, or the fault of the read. */
export const readGoal = (
  client: LocalNodeClient,
  sessionId: string,
): Effect.Effect<ShownGoal, Fault> =>
  readOnce((options) => showGoal(client, sessionId, options));

/** The change a person's text means: a set when the Session has no goal, else an update of the revision shown. */
export const goalChange = (goal: Goal | null, text: string): GoalChange =>
  goal === null
    ? { kind: "set", text }
    : { expectedRevision: goal.revision, kind: "update", text };

/** Why the Node would refuse this goal text, in the person's words, or `undefined` when it takes it. */
export const goalProblem = (text: string): string | undefined => {
  if (text.trim() === "") return "Enter the goal text.";
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > MAX_GOAL_TEXT_BYTES
    ? `The goal is ${String(bytes)} bytes. The limit is ${String(MAX_GOAL_TEXT_BYTES)}.`
    : undefined;
};

type Change = CommandState<GoalChanged>;

/** What the Node answered to the read of one round. */
type Answer = {
  readonly goal: Loaded<ShownGoal>;
  readonly round: number;
};

const LOADING: Loaded<never> = { status: "loading" };

/**
 * The number of changes the command has completed, counted as the screen
 * renders them, so no render shows a completed change without its count. A
 * reset does not count, and neither does a change that is already done on the
 * first render.
 */
export const useCompletions = (state: Change): number => {
  const [seen, setSeen] = useState(state);
  const [completed, setCompleted] = useState(0);
  if (state !== seen) {
    setSeen(state);
    if (state.status === "done") setCompleted(completed + 1);
  }
  return completed;
};

/**
 * The goal as the Node answered the read of `round`. A new round starts a new
 * read and shows `loading` from that render until it answers, so a goal read
 * before a change never shows after it. The read starts here, in an effect.
 */
const useGoalRead = (sessionId: string, round: number): Loaded<ShownGoal> => {
  const { client } = useHost();
  const [answer, setAnswer] = useState<Answer>();
  useEffect(
    () =>
      launchEffect(
        readGoal(client, sessionId).pipe(
          Effect.match({
            onFailure: (status): Loaded<ShownGoal> => ({ status }),
            onSuccess: (value): Loaded<ShownGoal> => ({
              status: "ready",
              value,
            }),
          }),
          Effect.flatMap((goal) =>
            Effect.sync(() => {
              setAnswer({ goal, round });
            }),
          ),
        ),
      ),
    [client, round, sessionId],
  );
  return answer?.round === round ? answer.goal : LOADING;
};

/** What a screen holds of one Session's goal. */
export type GoalHandle = {
  /** The goal change command: set, update or clear. */
  readonly change: CommandHandle<GoalChange, GoalChanged>;
  /** The goal as the Node last answered, or why it did not. */
  readonly goal: Loaded<ShownGoal>;
  /** Reads the goal again. */
  readonly reload: () => void;
};

/**
 * One Session's goal and the command that changes it. The goal reads when the
 * screen mounts, after a change completes, and on `reload`, and is `loading`
 * from the moment of each until the Node answers; it never shows a goal the
 * Node did not answer. Keep the Session fixed per mount: a different Session is
 * a different component.
 */
export const useGoal = (sessionId: string): GoalHandle => {
  const { client } = useHost();
  const change = useCommand((input: GoalChange, call) =>
    changeGoal(client, { change: input, sessionId }, call),
  );
  const [reloads, setReloads] = useState(0);
  const goal = useGoalRead(sessionId, useCompletions(change.state) + reloads);
  return {
    change,
    goal,
    reload: () => {
      setReloads(reloads + 1);
    },
  };
};
