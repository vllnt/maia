import type { PreviewData } from "../../..";
import type { ConversationAttachments } from "../../attachments";
import type { ConversationControl } from "../../control";
import type { DraftStore } from "../../lookup";
import type { ConversationRef, ConversationSubject } from "../../lookup";
import type { SendOptions, WriteOutcome } from "../../outbox";
import type { PickerChoice } from "../../picker";
import type { ConversationQueue } from "../../queue";

import type { ConversationViewProps } from "./model";

type Passthrough = Omit<
  ConversationViewProps,
  | "attach"
  | "choice"
  | "control"
  | "draft"
  | "mentions"
  | "onAnswer"
  | "onChoose"
  | "onCommandSent"
  | "onDraftChange"
  | "onRetry"
  | "onSend"
  | "onStop"
  | "onToggleMode"
  | "pickerOptions"
  | "presence"
  | "queueActions"
  | "queued"
  | "refusal"
  | "savingSettings"
  | "sending"
  | "sendMode"
  | "stopping"
  | "subject"
>;

export type ConversationProps = Passthrough & {
  /** What the Session takes and a reader for picked files; absent leaves the "+" off. */
  readonly attachments?: ConversationAttachments;
  /** Reads, pauses and resumes the Session; absent shows no state bar. */
  readonly control?: ConversationControl;
  readonly data: PreviewData;
  /** Keeps unsent text per conversation beyond this component's life; absent keeps it while mounted. */
  readonly drafts?: DraftStore;
  /** Called with the new selection after the person changes the executor, model or effort. */
  readonly onPickerChange?: (choice: PickerChoice) => void;
  /**
   * Called with the text of a sent message; the view shows it at once as
   * "Sending…" and keeps the text in the composer until `options.onOutcome`
   * says the Node took it. A Session with no message yet adds the Sessions it
   * starts as `options.start`, from the picker: one, or one per executor when
   * the person fans it out. `options.mode` says whether a running turn queues it or takes it live.
   */
  readonly onSend?: (text: string, options?: SendOptions) => void;
  /** Stops the running turn; `onOutcome` hears whether the Node stopped it. Absent shows no Stop. */
  readonly onStop?: (
    turnId: string,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => void;
  /** Sends now, edits or removes a message waiting behind the running turn; absent shows the queue without those actions. */
  readonly queue?: ConversationQueue;
  /** Which conversation to show. */
  readonly show: ConversationRef;
};

export type LiveProps = Passthrough & {
  readonly attachments?: ConversationAttachments;
  readonly control?: ConversationControl;
  readonly data: PreviewData;
  readonly drafts?: DraftStore;
  readonly onPickerChange?: ConversationProps["onPickerChange"];
  readonly onSend?: ConversationProps["onSend"];
  readonly onStop?: ConversationProps["onStop"];
  readonly queue?: ConversationQueue;
  readonly subject: ConversationSubject;
};
