import type { SendMode, TurnState } from "../../..";

import { DECLINE_PLACEHOLDER } from "./decline";

export type ComposerBusy = "resuming" | "sending" | "stopping";

export type ComposerAction =
  "idle" | "limited" | "resume" | "send" | "stop" | ComposerBusy;

/** The part of a key event that decides what Enter means. */
export type KeyPress = {
  /** The person holds Ctrl: Mod on Windows and Linux. */
  readonly ctrlKey?: boolean;
  readonly isComposing: boolean;
  readonly key: string;
  /** The person holds Cmd: Mod on macOS. */
  readonly metaKey?: boolean;
  readonly shiftKey: boolean;
};

export const DEFAULT_PLACEHOLDER = "Ask a question or start a task...";
export const ANSWER_PLACEHOLDER = "Answer the question...";

/** What the field invites while a turn runs, by the mode Enter sends with. */
export const RUNNING_PLACEHOLDERS: Readonly<Record<SendMode, string>> = {
  queue:
    "A turn is running. Enter queues your message; Ctrl or ⌘ Enter steers it.",
  steer: "A turn is running. Enter steers it; Ctrl or ⌘ Enter queues instead.",
};

/** The other mode: Mod+Enter sends with it once while a turn runs. */
export const otherMode = (mode: SendMode): SendMode =>
  mode === "queue" ? "steer" : "queue";

/** The draft chooses between Send and the action the Node state offers. */
export const actionOf = (
  draft: string,
  {
    blocked = false,
    busy,
    limited = false,
    onEmpty,
  }: {
    readonly blocked?: boolean;
    readonly busy?: ComposerBusy;
    readonly limited?: boolean;
    readonly onEmpty?: "resume" | "stop";
  } = {},
): ComposerAction => {
  if (busy !== undefined) return busy;
  if (limited) return "limited";
  if (textToSend(draft) === "") return onEmpty ?? "idle";
  return blocked ? "idle" : "send";
};

/**
 * What Enter does in the field.
 * - `send`: a plain Enter with text to send.
 * - `background`: Mod+Enter with text, where the field can start a Session
 *   in the background (`background`).
 * - `alternate`: Mod+Enter with text while a turn runs (`running`): it sends
 *   with the other mode, a steer when Enter queues.
 * - `swallow`: a plain Enter with nothing to send; it adds no newline.
 * - `default`: Shift+Enter breaks the line, and an Enter that confirms an
 *   input-method composition belongs to the method.
 */
export const enterIntent = (
  press: KeyPress,
  action: ComposerAction,
  where: { readonly background?: boolean; readonly running?: boolean } = {},
): "alternate" | "background" | "default" | "send" | "swallow" => {
  if (press.key !== "Enter" || press.shiftKey || press.isComposing)
    return "default";
  if (action !== "send") return "swallow";
  const module_ = press.metaKey === true || press.ctrlKey === true;
  if (!module_) return "send";
  if (where.background === true) return "background";
  return where.running === true ? "alternate" : "send";
};

/** The columns a phone's one-line composer holds before its field takes a row of its own. */
export const ONE_LINE_COLUMNS = 24;

/** A wide glyph (Han, Hangul, kana, emoji) takes two columns. */
const WIDE =
  /\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Extended_Pictographic}/gu;

/**
 * Whether the draft fits a phone's one-line composer: no line break and at
 * most `ONE_LINE_COLUMNS` columns, a wide glyph counting two.
 *
 * @example fitsOneLine("Fix the tests") // true
 */
export const fitsOneLine = (draft: string): boolean =>
  !draft.includes("\n") &&
  draft.replaceAll(WIDE, "  ").length <= ONE_LINE_COLUMNS;

/** The text a send delivers: the draft without the blank space around it. */
export const textToSend = (draft: string): string => draft.trim();

/** An approval the text declines (`declining`), a question awaiting an answer, or a running turn, changes what the field invites. */
export const placeholderOf = (
  turn: TurnState,
  mode: SendMode = "queue",
  declining = false,
): string => {
  if (declining) return DECLINE_PLACEHOLDER;
  if (turn.kind === "question") return ANSWER_PLACEHOLDER;
  return turn.kind === "working"
    ? RUNNING_PLACEHOLDERS[mode]
    : DEFAULT_PLACEHOLDER;
};

/** The part of a key press that decides whether Esc leaves the composer. */
export type LeavePress = {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly isComposing: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

/**
 * Whether a press in the composer hands the focus back to the conversation:
 * a bare Esc outside an input-method composition. An open menu takes its Esc
 * first, and the draft stays.
 */
export const leavesComposer = (press: LeavePress): boolean =>
  press.key === "Escape" &&
  !press.isComposing &&
  !press.altKey &&
  !press.ctrlKey &&
  !press.metaKey &&
  !press.shiftKey;

/** Escape and Ctrl+C stop a turn, leaving text selection and input methods alone. */
export const stopsTurn = (press: LeavePress, hasSelection: boolean): boolean =>
  leavesComposer(press) ||
  (press.key.toLowerCase() === "c" &&
    press.ctrlKey &&
    !press.altKey &&
    !press.metaKey &&
    !press.shiftKey &&
    !press.isComposing &&
    !hasSelection);
