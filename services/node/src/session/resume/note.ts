import { MAX_NOTE_ACTION_CHARACTERS, MAX_NOTE_ACTIONS } from "./policy.js";

/** An action a person approved in the cut turn: it may or may not have run. */
export type UncertainAction = {
  readonly kind: string;
  readonly summary: string;
};

export type ResumeNoteInput = {
  /** The approved actions of the cut turn, at most one more than the note lists. */
  readonly actions: readonly UncertainAction[];
  /** The cap in force, so the agent and the person see the resumes that remain. */
  readonly limit: number;
  /** This resume's place in the rolling hour, from 1. */
  readonly resumeNumber: number;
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

const actionLines = (actions: readonly UncertainAction[]): readonly string[] =>
  actions.length === 0
    ? [
        "Maia has no record of an approved action in that turn. Actions that needed no approval are not recorded, so check those too.",
      ]
    : [
        "Approved actions that may or may not have finished:",
        ...actions
          .slice(0, MAX_NOTE_ACTIONS)
          .map((action) => `- ${action.kind}: ${oneLine(action.summary)}`),
        ...(actions.length > MAX_NOTE_ACTIONS
          ? ["- and more approved actions in that turn"]
          : []),
      ];

/**
 * The first message of an automatic resume: what happened, what is unknown and
 * what not to repeat. The resumed turn takes it as input, so the agent and
 * anyone reading the Session see the same text.
 */
export const resumeNote = (input: ResumeNoteInput): string =>
  [
    `Maia automatic resume ${String(input.resumeNumber)} of ${String(input.limit)} allowed in the last hour.`,
    "",
    "Maia stopped without warning while your previous turn was running. That turn was cut off, so its result is unknown. Nobody has written to this Session since.",
    "",
    "Before you continue:",
    "- Check the current state of the files, the repository and anything else you were changing. Some of your work may be done and some may be lost.",
    "- Do not repeat an action that changes something outside this Session, such as a push, a deploy, a message or a payment, until you have confirmed that it did not already happen.",
    "",
    ...actionLines(input.actions),
    "",
    "Then continue the work of your previous turn.",
  ].join("\n");
