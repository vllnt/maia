import type { SessionCreateParameters } from "@maiaos/protocol";

import type { ConversationMessage, SendMode } from "../..";
import type { Route } from "../routes";

/** One occurrence the Node found: its message, its offset there and its excerpt. */
export type HistoryMatch = {
  readonly after: string;
  readonly before: string;
  readonly match: string;
  readonly messageIndex: number;
  readonly start: number;
};

/** A page of occurrences, `offset` of them before it, out of `total`. */
export type HistoryMatchPage = {
  readonly matches: readonly HistoryMatch[];
  readonly offset: number;
  readonly total: number;
};

/** What the find bar shows of one read: loading, failed, or its value. */
export type FindLoaded<TValue> =
  | { readonly fault: string; readonly status: "failed" }
  | {
      readonly refreshFault?: string;
      readonly status: "ready";
      readonly value: TValue;
    }
  | { readonly status: "loading" };

/** One read the find bar subscribes to with `useSyncExternalStore`. */
export type FindRead<TValue> = {
  readonly current: () => FindLoaded<TValue>;
  readonly refresh: () => void;
  readonly subscribe: (listener: () => void) => () => void;
};

export type HistoryFindReader = {
  readonly around: (offset: number) => FindRead<readonly ConversationMessage[]>;
  readonly search: (
    query: string,
    offset: number,
  ) => FindRead<HistoryMatchPage>;
  readonly sessionId: string;
};

/**
 * How the Node took a message this page sent: accepted (a turn started, it
 * queued behind the running one, it steered that turn, or it waits while the
 * Node resumes the Session), or refused with the Node's words and a Retry
 * that sends it again under the same command id.
 */
export type SendOutcome =
  | {
      readonly delivery: "queued" | "resuming" | "started" | "steered";
      readonly status: "accepted";
      /** The accepted queued turn, used to reconcile a resuming bubble. */
      readonly turnId?: string;
    }
  | {
      readonly retry: () => void;
      readonly status: "failed";
      readonly text: string;
      /** The Node never answered: the message may have landed. */
      readonly unanswered?: true;
    };

/** The `session.create` fields of one Session a first message starts, from the picker. */
export type SessionCreateFields = {
  readonly connectionId?: string;
  readonly effort?: NonNullable<SessionCreateParameters["effort"]>;
  readonly executor?: string;
  readonly hostAuthority?: true;
  readonly mcpServers?: readonly string[];
  readonly model?: string;
  readonly permission?: NonNullable<SessionCreateParameters["permission"]>;
  readonly tools?: NonNullable<SessionCreateParameters["tools"]>;
  readonly worktree?: { readonly baseRef: string; readonly branch?: string };
};

/** How a message that starts Sessions goes out. */
export type SessionStart = {
  /** The page stays on its New Session draft, with the same choices, rather than open the Session. */
  readonly background?: true;
  /** One `session.create` each; more than one fans the first message out. */
  readonly starts: readonly SessionCreateFields[];
};

/**
 * How a send goes: the mode for a running turn, who hears how the Node took
 * it, and, on a conversation with no message yet, the Sessions it starts.
 */
export type SendOptions = {
  /** Files for the turn, read and checked against the Session's policy; absent or empty sends none. */
  readonly attachments?: readonly AttachmentUpload[];
  readonly mode?: SendMode;
  readonly onOutcome?: (outcome: SendOutcome) => void;
  readonly start?: SessionStart;
};

/** A file read for a turn, as `turn.send` carries it, with its size in bytes. */
export type AttachmentUpload = {
  readonly byteLength: number;
  /** The file's bytes in base64. */
  readonly data: string;
  readonly mediaType: string;
  readonly name: string;
};

/** What a Session's next message may carry (`turn.attachment.policy`), or why the page cannot say. */
export type AttachmentPolicy =
  | {
      /** False when the Session's agent takes no files at all. */
      readonly accepted: boolean;
      readonly maxBytes: number;
      readonly mediaTypes: readonly string[];
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string };

/** The files a person picked: each file's bytes, and the names of any the browser could not read. */
export type ReadFiles = {
  readonly files: readonly AttachmentUpload[];
  readonly unreadable: readonly string[];
};

/** How a page reads what a Session takes and reads the files a person picks. */
/** A must-read item's Markdown, as the Node returned it, or why the page cannot show it. */
export type MustReadText =
  | { readonly markdown: string; readonly status: "ready" }
  | { readonly status: "failed"; readonly text: string };

/**
 * A bot's proposal a `confirmation` Inbox item holds (`inbox.show`): the bot
 * that asks (its id, and its name when the page knows it), the operation and
 * its input as pretty JSON, the digest a reply repeats, and where it stands.
 */
export type BotConfirmation = {
  readonly botId: string;
  readonly botName?: string;
  readonly digest: string;
  readonly input: string;
  readonly operation: string;
  readonly status: "confirmed" | "denied" | "expired" | "pending";
};

/** A bot's proposal as the page read it, or why it cannot show it. */
export type ConfirmationRead =
  | { readonly confirmation: BotConfirmation; readonly status: "ready" }
  | { readonly status: "failed"; readonly text: string };

/** A page or drawing a turn carried, as the Node returned it, or why the page cannot show it. */
export type AttachedFile =
  | {
      readonly mediaType: "image/svg+xml" | "text/html";
      readonly status: "ready";
      readonly text: string;
    }
  | { readonly status: "failed"; readonly text: string };

/** Reads one file a turn of a conversation's Session carried, by the digest of its bytes. */
export type ReadAttachedFile = (
  sha256: string,
  onFile: (file: AttachedFile) => void,
) => void;

export type AttachmentPort = {
  /** Reads a file a turn of the route's Session carried, by the digest of its bytes; absent shows its name alone. */
  readonly file?: (
    route: Route,
    sha256: string,
    onFile: (file: AttachedFile) => void,
  ) => void;
  readonly policy: (
    route: Route,
    onPolicy: (policy: AttachmentPolicy) => void,
  ) => void;
  readonly read: (
    files: readonly File[],
    onRead: (read: ReadFiles) => void,
  ) => void;
};

/** How a Stop or a removal went: done, or refused with the Node's words. */
export type WriteOutcome =
  | { readonly status: "done" }
  | { readonly status: "failed"; readonly text: string };

/** What a person does to a message that waits in the queue: remove it, send it now, or replace its text. */
export type QueuedChange =
  | { readonly kind: "cancel" }
  | { readonly kind: "edit"; readonly text: string }
  | { readonly kind: "promote" };

/** The messages waiting behind a route's running turn, each named by its turn and the revision the page read. */
export type QueuePort = {
  /** Removes, sends now or edits one (`turn.cancel`, `turn.queue.promote`, `turn.queue.edit`); `onOutcome` hears whether the Node did. */
  readonly change: (
    route: Route,
    ask: {
      readonly change: QueuedChange;
      readonly queued: { readonly id: string; readonly revision: string };
    },
    onOutcome?: (outcome: WriteOutcome) => void,
  ) => void;
  /** Reads one's whole text (`turn.show`) for an edit, since the queue lists its first 160 bytes. */
  readonly text: (
    route: Route,
    turnId: string,
    onText: (
      outcome:
        | {
            readonly revision: string;
            readonly status: "done";
            readonly text: string;
          }
        | { readonly status: "failed"; readonly text: string },
    ) => void,
  ) => void;
};

/** Where a Session stands for Pause and Resume: stopped or not, and its open goal, which a pause holds. */
export type SessionControl = {
  /** Absent for a Session with no open goal: it has no Pause. */
  readonly goal?: "active" | "blocked" | "paused";
  readonly stopped: boolean;
  readonly stopping?: true;
};

/** What pausing a Session would stop, with its one confirmation; or why the Node will not pause it. */
export type PausePreview =
  | {
      readonly confirm: (onOutcome: (outcome: WriteOutcome) => void) => void;
      readonly status: "ready";
      /** The open turns of the Session and the Sessions under it that the pause stops. */
      readonly turns: number;
    }
  | { readonly status: "failed"; readonly text: string };

/** The editors this machine's Node can open (`editor.list`), the default first in mind, or why the page cannot say. */
export type EditorChoices =
  | {
      readonly defaultEditorId?: string;
      readonly editors: readonly {
        readonly id: string;
        readonly label: string;
      }[];
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string };

/** What an open names: a Session's worktree, or one file in it at a line, and the editor (the Node's default when none). */
export type EditorOpenAsk = {
  readonly editorId?: string;
  readonly line?: number;
  readonly path?: string;
  readonly sessionId: string;
};

/** How a page lists the editors and opens a Session's worktree in one (`editor.open`) on the Node's machine. */
export type EditorPort = {
  readonly list: (onList: (choices: EditorChoices) => void) => void;
  readonly open: (
    ask: EditorOpenAsk,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => void;
};

/** A resume reports the Session revision the Node saw or accepted. */
export type ResumeOutcome =
  | Extract<WriteOutcome, { readonly status: "failed" }>
  | { readonly revision: string; readonly status: "done" };

/** The Session snapshot the composer uses for sending. */
export type ControlSnapshot = {
  /**
   * The open goal's state as the page's Session list holds it. A goal moves
   * without the Session's revision, so its change reads the bar again.
   */
  readonly goal?: SessionControl["goal"];
  readonly revision: string;
  readonly sessionId: string;
  readonly starting: boolean;
};

/** How a page reads whether a pause holds a route's Session or it stopped, pauses it, resumes it and retries it. */
export type ControlPort = {
  readonly pause: (
    route: Route,
    onPreview: (preview: PausePreview) => void,
  ) => void;
  /** Hears none for a route that shows no Session yet. */
  readonly read: (
    route: Route,
    onRead: (control?: SessionControl) => void,
  ) => void;
  readonly resume: (
    route: Route,
    onOutcome: (outcome: ResumeOutcome) => void,
  ) => void;
  /** Starts a Session whose runtime failed again; its goal keeps its state. */
  readonly retry: (
    route: Route,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => void;
  readonly snapshotOf: (route: Route) => ControlSnapshot | undefined;
};
