"use client";

import { parseSessionCommandLine } from "@maiaos/protocol";

import {
  type HarnessCommands,
  type HarnessEntry,
  type HarnessTools,
  isRunBusy,
} from "../../../chat-tools";
import {
  heldHintOf,
  type Outcome,
  type Reach,
  resolveCommand,
} from "../../commands";
import { useFeedbackDecline } from "../../composer";
import type { SendMode } from "../../outbox";

import type { ConversationViewProps } from "./model";

/** The names of the commands a Session runs (declared and not refused): a message that starts with one shows it as a chip. */
export const runnableNamesOf = (
  list: HarnessCommands | undefined,
): ReadonlySet<string> | undefined =>
  list === undefined
    ? undefined
    : new Set(
        list.entries
          .filter((entry) => entry.class !== "refused")
          .map(({ name }) => name),
      );

const CHECKING_WORDS = "Checking this Session's commands…";
const UNCHECKED_WORDS = "Couldn't check this Session's commands. Trying again…";
const ELSEWHERE_WORDS =
  "A command on another Session is on its way. Run this one once it answers.";
const SETTLE_WORDS =
  "The last command may have run: Try again or Dismiss it first.";

/** Why the executor's commands wait right now: another Session's command is on its way, or this Session's may have run. */
export const waitOf = (harness: HarnessTools): string | undefined => {
  if (harness.busyElsewhere === true) return ELSEWHERE_WORDS;
  return harness.run.status === "unanswered" ? SETTLE_WORDS : undefined;
};

/**
 * The list the composer runs from: the Session's, where each runnable
 * command holds with why while the commands wait (`waitOf`), so a typed
 * line and a menu row hold the same way, with the same words.
 */
export const composerListOf = (
  harness: HarnessTools | undefined,
): HarnessCommands | undefined => {
  const list = harness?.list;
  const why = harness === undefined ? undefined : waitOf(harness);
  if (list === undefined || why === undefined) return list;
  return {
    ...list,
    entries: list.entries.map((entry): HarnessEntry =>
      entry.class === "refused"
        ? entry
        : { ...entry, class: "refused", summary: why },
    ),
  };
};

/**
 * Why Send waits on a line before the Session's list answered, in words:
 * it starts with a `/word` the list may declare, which never goes as text.
 * The page is checking, or could not check and reads again soon. None
 * while it may go, nor in a chat that reads no list, such as a Session's
 * without an executor.
 */
export const waitHintOf = (
  harness: HarnessTools | undefined,
  outcome: Outcome,
  text: string,
): string | undefined => {
  if (
    harness === undefined ||
    harness.list !== undefined ||
    outcome.kind !== "text" ||
    parseSessionCommandLine(text) === undefined
  )
    return undefined;
  return harness.listFailed === true ? UNCHECKED_WORDS : CHECKING_WORDS;
};

/** Whether Send holds the line: this Session's command is on its way (its bar says so), or the line waits (`waitHintOf`). */
export const holdsFor = (
  harness: HarnessTools | undefined,
  outcome: Outcome,
  text: string,
): boolean =>
  harness !== undefined &&
  (isRunBusy(harness.run) || waitHintOf(harness, outcome, text) !== undefined);

export const reachOf = ({
  onCommand,
  onOpenPanel,
  sessionGoal,
}: Pick<
  ConversationViewProps,
  "onCommand" | "onOpenPanel" | "sessionGoal"
>): Reach => ({
  command: onCommand !== undefined,
  goal: sessionGoal === true,
  panel: onOpenPanel !== undefined,
});

/** Mod+Enter's start in the background: plain text alone, unless Send holds it; a command runs as Enter runs it. */
export const inBackgroundOf = (
  { harness, isSendHeld, onSendInBackground }: ConversationViewProps,
  reach: Reach,
  send: (text: string) => void,
) =>
  onSendInBackground === undefined
    ? undefined
    : (text: string) => {
        if (isSendHeld?.() === true) return;
        const outcome = resolveCommand(text, reach, composerListOf(harness));
        if (outcome.kind === "text" && !holdsFor(harness, outcome, text))
          onSendInBackground(text);
        else send(text);
      };

const interrupting = ({ control, stopping }: ConversationViewProps) =>
  stopping === true || control?.stopping === true;

export const usageLimited = ({ subject }: ConversationViewProps) =>
  subject.usageLimit !== undefined || subject.turn.kind === "paused";

/**
 * What Send does with a line: plain text goes to `onSend`; Maia's command
 * runs or opens its tab; an executor command goes to its preview, and the
 * draft stays until the Node took it, then settles as it read at Send (a
 * menu pick sends `/clear` from a draft of `/cl`); a line that holds
 * (`heldHintOf`, `holdsFor`) sends nothing.
 */
export const sendOf =
  (
    props: ConversationViewProps,
    reach: Reach,
    decline?: (text: string) => void,
  ) =>
  (text: string, mode?: SendMode) => {
    const {
      control,
      draft,
      harness,
      onCommandSent,
      onDraftChange,
      onOpenPanel,
      onSend,
      sending,
    } = props;
    if (
      props.isSendHeld?.() === true ||
      sending === true ||
      interrupting(props) ||
      control?.resuming === true ||
      usageLimited(props)
    )
      return;
    const outcome = resolveCommand(text, reach, composerListOf(harness));
    if (holdsFor(harness, outcome, text) || heldHintOf(outcome) !== undefined)
      return;
    const typed = draft.trim();
    if (outcome.kind === "text") (decline ?? onSend)(text, mode);
    else if (outcome.kind === "harness")
      harness?.start({
        name: outcome.entry.name,
        onDone: () => {
          onCommandSent?.(typed);
        },
        ...(outcome.args === undefined ? {} : { text: outcome.args }),
      });
    else {
      onDraftChange("");
      if (outcome.kind === "panel") onOpenPanel?.(outcome.tab);
      else if (outcome.kind === "command")
        props.onCommand?.(outcome.name, outcome.args);
    }
  };

/**
 * Send and Mod+Enter's start in the background, with the feedback that
 * declines an open approval in place of a message (`useFeedbackDecline`).
 */
export const useSends = (props: ConversationViewProps, reach: Reach) => {
  const { draft, onDraftChange, subject } = props;
  const feedback = useFeedbackDecline(subject.turn, draft, onDraftChange);
  const send = sendOf(props, reach, feedback?.decline);
  return { feedback, inBackground: inBackgroundOf(props, reach, send), send };
};

export const busyOf = (props: ConversationViewProps) => {
  if (interrupting(props)) return "stopping";
  if (props.control?.resuming === true) return "resuming";
  return props.sending === true ? "sending" : undefined;
};
