import { MAX_NOTE_ACTION_CHARACTERS, MAX_NOTE_ACTIONS } from "./policy.js";

/** A request of the cut turn: approved before the stop, so it may or may not have run, or answered after it. */
export type UncertainAction = {
  readonly kind: string;
  readonly summary: string;
};

/**
 * What cut the turn: an update restart that went ahead with the Session busy,
 * any other Node stop, or the end of the agent's process while the Node ran.
 */
export type ResumeStop = "agentExited" | "unplanned" | "update";

export type ResumeNoteInput = {
  /** The actions approved before the stop, at most one more than the note lists. */
  readonly actions: readonly UncertainAction[];
  /** Requests a person answered after the stop, at most one more than the note lists. */
  readonly answered: readonly UncertainAction[];
  /** The cap in force, so the agent and the person see the resumes that remain. */
  readonly limit: number;
  /** This resume's place in the rolling hour, from 1. */
  readonly resumeNumber: number;
  /** What cut the turn: an update that restarted the busy Node, a stop nobody planned, or the agent's process ending. */
  readonly stop: ResumeStop;
};

const oneLine = (text: string): string => {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  const characters = Array.from(
    new Intl.Segmenter().segment(flat),
    ({ segment }) => segment,
  );
  return characters.length <= MAX_NOTE_ACTION_CHARACTERS
    ? flat
    : `${characters.slice(0, MAX_NOTE_ACTION_CHARACTERS).join("")}...`;
};

const listLines = (
  heading: string,
  actions: readonly UncertainAction[],
  more: string,
): readonly string[] => [
  heading,
  ...actions
    .slice(0, MAX_NOTE_ACTIONS)
    .map((action) => `- ${action.kind}: ${oneLine(action.summary)}`),
  ...(actions.length > MAX_NOTE_ACTIONS ? [more] : []),
];

const actionLines = (actions: readonly UncertainAction[]): readonly string[] =>
  actions.length === 0
    ? [
        "Maia has no record of an approved action in that turn. Actions that needed no approval are not recorded, so check those too.",
      ]
    : listLines(
        "Approved actions that may or may not have finished:",
        actions,
        "- and more approved actions in that turn",
      );

const answeredLines = (
  answered: readonly UncertainAction[],
): readonly string[] =>
  answered.length === 0
    ? []
    : [
        "",
        ...listLines(
          "A person answered these requests after the stop:",
          answered,
          "- and more answered requests in that turn",
        ),
        "If you still need one of them, request the same action again, unchanged, and Maia gives you the person's answer without asking again. Any change makes it a new request.",
        "An answered question you do not ask again still reaches you: Maia sends you its answer as a message.",
      ];

const STOP_LINES: Readonly<Record<ResumeStop, string>> = {
  agentExited: "The agent's process ended while your turn was running.",
  unplanned: "The Maia Node stopped while your turn was running.",
  update:
    "An update restarted the Maia Node while this Session was busy with your turn.",
};

/** Who restarted: the agent alone, or the Maia Node with it. */
const restarted = (stop: ResumeStop): string =>
  stop === "agentExited" ? "Agent restarted" : "Maia Node restarted";

/**
 * What a cut turn gives its runtime when it continues: what happened, what is
 * unknown and what not to repeat. Its first line is the marker the transcript
 * shows where the turn resumed.
 */
export const resumeNote = (input: ResumeNoteInput): string =>
  [
    `${restarted(input.stop)}, turn resumed: automatic resume ${String(input.resumeNumber)} of ${String(input.limit)} allowed in the last hour.`,
    "",
    `${STOP_LINES[input.stop]} Your work on it was cut off, so the result of what was running is unknown. Nobody has written to this Session since.`,
    "",
    "Before you continue:",
    "- Check the current state of the files, the repository and anything else you were changing. Some of your work may be done and some may be lost.",
    "- Do not repeat an action that changes something outside this Session, such as a push, a deploy, a message or a payment, until you have confirmed that it did not already happen.",
    "",
    ...actionLines(input.actions),
    ...answeredLines(input.answered),
    "",
    "Then continue the work of this turn.",
  ].join("\n");
