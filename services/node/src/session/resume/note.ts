import { MAX_NOTE_ACTION_CHARACTERS, MAX_NOTE_ACTIONS } from "./policy.js";

/** A request of the cut turn: approved, so it may or may not have run, or still waiting for a person. */
export type UncertainAction = {
  readonly kind: string;
  readonly summary: string;
};

/** An update restart that went ahead with the Session busy, or any other stop. */
export type ResumeStop = "unplanned" | "update";

export type ResumeNoteInput = {
  /** The approved actions of the cut turn, at most one more than the note lists. */
  readonly actions: readonly UncertainAction[];
  /** The cap in force, so the agent and the person see the resumes that remain. */
  readonly limit: number;
  /** This resume's place in the rolling hour, from 1. */
  readonly resumeNumber: number;
  /** What cut the turn: an update that restarted the busy Node, or a stop nobody planned. */
  readonly stop: ResumeStop;
  /** Requests of the cut turn that still wait for a person, at most one more than the note lists. */
  readonly waiting: readonly UncertainAction[];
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

const waitingLines = (
  waiting: readonly UncertainAction[],
): readonly string[] =>
  waiting.length === 0
    ? []
    : [
        "",
        ...listLines(
          "Actions you asked a person about that are still waiting for the answer:",
          waiting,
          "- and more actions waiting for an answer in that turn",
        ),
        "If you still need one of them, request the same action again, unchanged. Maia connects your request to the one that is already open, so the person is not asked twice. Any change makes it a new request.",
        "A question you do not ask again still reaches you: when it is answered, Maia sends you the answer as a message.",
      ];

const STOP_LINES: Readonly<Record<ResumeStop, string>> = {
  unplanned:
    "Maia stopped without warning while your previous turn was running.",
  update:
    "An update restarted the Maia Node while this Session was busy with your previous turn.",
};

/**
 * The first message of an automatic resume: what happened, what is unknown and
 * what not to repeat. The resumed turn takes it as input, so the agent and
 * anyone reading the Session see the same text.
 */
export const resumeNote = (input: ResumeNoteInput): string =>
  [
    `Maia automatic resume ${String(input.resumeNumber)} of ${String(input.limit)} allowed in the last hour.`,
    "",
    `${STOP_LINES[input.stop]} That turn was cut off, so its result is unknown. Nobody has written to this Session since.`,
    "",
    "Before you continue:",
    "- Check the current state of the files, the repository and anything else you were changing. Some of your work may be done and some may be lost.",
    "- Do not repeat an action that changes something outside this Session, such as a push, a deploy, a message or a payment, until you have confirmed that it did not already happen.",
    "",
    ...actionLines(input.actions),
    ...waitingLines(input.waiting),
    "",
    "Then continue the work of your previous turn.",
  ].join("\n");
