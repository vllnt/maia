import type { ReactNode } from "react";

import type {
  ForkPoint,
  PickerOptions,
  SettingsChange,
  SwitchTarget,
} from "../../..";
import type { HarnessTools } from "../../../chat-tools";
import type { HistoryFindReader, ReadAttachedFile } from "../../../frame";
import type { Principal } from "../../../people";
import type { Answer } from "../../answer";
import type { ComposerAttach } from "../../attachments";
import type { UsageLimitAction } from "../../chips";
import type { CommandName, PanelTab } from "../../commands";
import type { ComposerRefusal, TargetOption } from "../../composer";
import type { ControlBarProps } from "../../control";
import type { SessionGoal } from "../../goal-bar";
import type { ConversationSubject } from "../../lookup";
import type { MentionSource } from "../../multiplayer";
import type { SendMode } from "../../outbox";
import type { PickerChange, PickerChoice } from "../../picker";
import type { QueueActions, QueuedRow } from "../../queue";

export type ConversationViewProps = {
  /** The files the next message carries and the "+" that adds them; absent leaves the "+" off. */
  readonly attach?: ComposerAttach;
  /** The chips the page adds first to the row over the composer, such as a Session's goal; the conversation adds its own after them. */
  readonly chips?: ReactNode;
  /** What the picker has selected now; it starts from `subject.picker`. */
  readonly choice: PickerChoice;
  /** Lifecycle and goal controls for this Session. */
  readonly control?: ControlBarProps;
  /** The unsent text. The caller owns it, so it can outlive the view. */
  readonly draft: string;
  /** The file paths the Node listed for this conversation (a Session's changed files): the transcript links them. */
  readonly files?: readonly string[];
  /** The goal the Session works on, pinned over the transcript; absent shows no bar. */
  readonly goal?: SessionGoal;
  /** A Session's executor commands: the menu lists them, a line naming one runs through its preview and confirmation, and the header offers Compact. Absent for any other chat. */
  readonly harness?: HarnessTools;
  readonly headerEnd?: ReactNode;
  /** The Session's own header buttons before Archive: Snooze. */
  readonly headerSessionActions?: ReactNode;
  readonly headerStart?: ReactNode;
  readonly historyFind?: HistoryFindReader;
  /** Gives each child row and each waiting Session a real link, for an app that routes by URL. */
  readonly hrefOf?: (sessionId: string) => string;
  /** Holds a send while the Node saves the Session's next-turn settings. */
  readonly isSendHeld?: () => boolean;
  /** What mentions can name and who is who: the composer's `@`, `#` and `~` menu, the chips in the transcript and the authors' faces. Absent shows plain text. */
  readonly mentions?: MentionSource;
  readonly nodeKey?: string;
  /** Called with the answer to a question card; absent shows the question as text. */
  readonly onAnswer?: (answer: Answer) => void;
  /** Archives the Session the view shows, with Undo; absent leaves the header without Archive. */
  readonly onArchive?: () => void;
  readonly onArchiveSession?: (sessionId: string) => void;
  readonly onChoose: (change: PickerChange) => void;
  /** Runs `/new`, `/task`, `/goal`, `/agent` and `/routine`; absent leaves them out of the menu. */
  readonly onCommand?: (name: CommandName, arguments_: string) => void;
  /** The Node took an executor command sent from the draft: the draft empties while it still holds that line. */
  readonly onCommandSent?: (line: string) => void;
  readonly onDraftChange: (value: string) => void;
  /** Saves the edited goal; absent shows the goal as plain text. */
  readonly onEditGoal?: (text: string) => void;
  /** Starts a new Session at a message's turn: Fork, Retry or Edit from its actions; absent leaves them disabled with what they need. */
  readonly onFork?: (point: ForkPoint) => void;
  /** Opens a file the transcript links in the right panel; absent leaves paths as text. */
  readonly onOpenFile?: (path: string, line?: number) => void;
  /** Opens a right-panel tab for `/sessions` and `/settings`, and for `/agent` and `/routine` with no text; absent leaves them out. */
  readonly onOpenPanel?: (tab: PanelTab) => void;
  /** Opens an Agent's profile from its chat header. */
  readonly onOpenProfile?: () => void;
  readonly onOpenSession?: (sessionId: string) => void;
  /** Reads the transcript again after a read that failed; absent shows no Retry. */
  readonly onReload?: () => void;
  /** Renames the Session the view shows (the header's name); absent keeps the name plain. */
  readonly onRename?: (title: string, onFailed: () => void) => void;
  /** Sends a message the Node refused again, by its id; absent shows no Retry. */
  readonly onRetry?: (messageId: string) => void;
  /** Sends plain text to the conversation, queued or steering while a turn runs; a command goes to `onCommand` or `onOpenPanel` instead. */
  readonly onSend: (text: string, mode?: SendMode) => void;
  /** Starts a new Session with plain text in the background on Mod+Enter, keeping the draft page; absent makes Mod+Enter send. */
  readonly onSendInBackground?: (text: string) => void;
  /**
   * Sends a model or effort a started Session's picker changed in place
   * (`session.settings.set`, where `subject.picker.changeable` allows it);
   * `onSettled` releases the next choice after the write. Absent keeps the
   * change in the picker.
   */
  readonly onSettings?: (change: SettingsChange, onSettled: () => void) => void;
  readonly onStop?: () => void;
  readonly onStopSession?: (sessionId: string) => void;
  /** "New Session with…" in a started Session's picker: the Node carries this conversation to that executor or model (`session.switch`); absent hides the action. */
  readonly onSwitch?: (target: SwitchTarget) => void;
  /** Switches the Project a new chat goes to; needs `targets`. */
  readonly onTargetChange?: (projectId: string) => void;
  /** Switches what Enter does while a turn runs (queue or steer); absent shows no switch. */
  readonly onToggleMode?: () => void;
  readonly onUsageLimit?: UsageLimitAction;
  /** The executors, models and efforts the picker offers; absent shows the selection as text. */
  readonly pickerOptions?: PickerOptions;
  /** The people and Agents here now, for the strip in a Project chat or Session header; absent shows no strip. */
  readonly presence?: readonly Principal[];
  /** Send now, Edit and Remove on each queued message; absent shows the queue without them. */
  readonly queueActions?: QueueActions;
  /** The queue over the composer, with what a change left; absent shows `subject.queue` unchanged. */
  readonly queued?: readonly QueuedRow[];
  /** Reads a page or drawing a message carried, to show it under the message; absent shows its name alone. */
  readonly readFile?: ReadAttachedFile;
  /** The Node would refuse the Session a new chat's first message starts (no room): the composer says why and Send waits. */
  readonly refusal?: ComposerRefusal;
  readonly savingSettings?: boolean;
  /** A message with the draft's text is on its way, so Send waits. */
  readonly sending?: boolean;
  /** What Enter does with a message while a turn runs; queue when absent. */
  readonly sendMode?: SendMode;
  /** The shown Session's goal sheet is in reach, so `/goal` is Maia's and runs through `onCommand`; absent leaves `/goal` to the executor. */
  readonly sessionGoal?: boolean;
  readonly stopping?: boolean;
  readonly subject: ConversationSubject;
  /** The Projects a new chat could go to. */
  readonly targets?: readonly TargetOption[];
};
