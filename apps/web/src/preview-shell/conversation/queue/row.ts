import type { QueuedMessage } from "../..";

/** One queued message's row: its text, and the Node's words when it refused a change. */
export type QueuedRow = QueuedMessage & {
  /** A change is on its way. */
  readonly busy?: boolean;
  /** The Node's words when it did not make a change. */
  readonly problem?: string;
};

/** A queued message's whole text for an edit and the revision it holds, or the reason the Node gave none. */
export type QueuedText =
  | {
      readonly revision: string;
      readonly status: "done";
      readonly text: string;
    }
  | { readonly status: "failed"; readonly text: string };

/** What a person does to a queued message, each by its turn id. */
export type QueueActions = {
  /** Replaces its text (`turn.queue.edit`) at `revision`, the one the edit read; it keeps its place. */
  readonly onEdit: (id: string, text: string, revision: string) => void;
  /** Sends it now (`turn.queue.promote`). */
  readonly onPromote: (id: string) => void;
  /** Reads its whole text, since the queue lists its first 160 bytes. */
  readonly onReadText: (id: string, onText: (text: QueuedText) => void) => void;
  /** Removes it (`turn.cancel`). */
  readonly onRemove: (id: string) => void;
};
