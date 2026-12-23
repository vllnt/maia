import type { AttentionItem, PreviewData, SettingsChange } from "../..";
import type { Route } from "../routes";

import type {
  AttachmentPort,
  ConfirmationRead,
  ControlPort,
  EditorPort,
  HistoryFindReader,
  MustReadText,
  QueuePort,
  SendOptions,
  WriteOutcome,
} from "./ports";

/**
 * Where the shell stands with the Node: the page still starts, no Node signs
 * it in, the Node has not answered yet, its first read failed, or its data
 * is here.
 */
export type ShellStatus =
  "failed" | "loading" | "ready" | "signed-out" | "starting";

/** Why the Node's first read failed, in the person's words, and the read again. */
export type ShellFailure = {
  readonly retry: () => void;
  readonly text: string;
};

/**
 * The boot screen of a page a shell hosts while it has no Node: one plain
 * sentence, Try again (or the pairing form), and the details a technical
 * person may copy. No command is ever the main action.
 */
export type ShellBoot = {
  readonly details: string;
  readonly line: string;
  readonly onRetry: () => void;
  /** The pairing form, while the shell reaches its Node by pairing and holds no credential. */
  readonly pairing?: {
    /** Why the last pairing failed, in plain words. */
    readonly failure?: string;
    readonly onPair: (input: {
      readonly code: string;
      readonly origin: string;
    }) => void;
    readonly pending: boolean;
  };
};

/**
 * The shell's data, from the adapter (`src/shell-data`) of the Node that
 * signed the page in. The shell stays presentational: it never learns how
 * the adapter reads the data.
 */
/** A Session a background start (Mod+Enter) opened while the page stayed on its draft. */
export type StartedSession = {
  /** Forgets it, once the person opened it or moved on. */
  readonly dismiss: () => void;
  readonly route: Route;
  /** The first line of the message that started it, until the Node names it. */
  readonly title: string;
};

/** An item of the Node's Inbox at the revision the page read. */
export type InboxTarget = { readonly id: string; readonly revision: string };

export type ShellSource = {
  /**
   * Archives a Session the Node lists (`session.archive` at the revision the
   * Node holds now); absent where nothing can archive. It sends at once: the
   * caller holds it behind its Undo window. `onFailed` hears the Node's
   * words when it refuses, so the caller can put the row back; `onDone`
   * hears that the Node archived it.
   */
  readonly archive?: (
    sessionId: string,
    onFailed: (text: string) => void,
    onDone?: () => void,
  ) => void;
  /** Reads what a Session takes and the files a person picks; absent where no message can carry files. */
  readonly attachments?: AttachmentPort;
  /** The open attention items returned by this Node's Inbox. Missing before a read. */
  readonly attention?: readonly AttentionItem[];
  /** Pauses and resumes a route's Session; absent where nothing can. */
  readonly control?: ControlPort;
  /**
   * A Workspace's data from the Node; the empty base for an id the Node does
   * not stand for. Without an id (a page outside a Workspace, as Settings),
   * the Node's first Workspace.
   */
  readonly dataOf: (workspaceId?: string) => PreviewData;
  /** Lists the editors on the Node's machine and opens a Session's worktree in one; absent where the page cannot. */
  readonly editor?: EditorPort;
  /** Finds text and loads match context for the Session shown by this source. */
  readonly historyFind?: HistoryFindReader;
  /**
   * The Node's Inbox item commands, each at the revision the page read:
   * Done (`inbox.settle`) and Snooze until a time (`inbox.snooze`). They
   * send at once; the caller holds them behind its Undo window. Absent
   * where nothing can change an item.
   */
  readonly inbox?: {
    /** Approves or denies a bot's proposal (`inbox.respond`), bound to the digest the person read. */
    readonly confirm?: (
      reply: {
        readonly approve: boolean;
        readonly digest: string;
        readonly itemId: string;
      },
      onFailed: (text: string) => void,
      onDone: () => void,
    ) => void;
    /** Reads the bot's proposal a confirmation item holds (`inbox.show`), by the Node's item ID. */
    readonly confirmation?: (
      itemId: string,
      onRead: (read: ConfirmationRead) => void,
    ) => void;
    /** Reads the text a must-read item holds (`inbox.show`), by the Node's item ID. */
    readonly read: (
      itemId: string,
      onText: (text: MustReadText) => void,
    ) => void;
    readonly settle: (
      item: InboxTarget,
      onFailed: (text: string) => void,
    ) => void;
    readonly snooze: (
      item: InboxTarget,
      until: string,
      onFailed: (text: string) => void,
    ) => void;
  };
  /** How the page's link to its Node stands, when not connected: the bar and the banner over the composer show it. */
  readonly link?: NodeLink;
  /** The connection that supplied this snapshot, keyed like the fleet readings. */
  readonly nodeKey?: string;
  /** What the last command left to say: a refusal or a step that failed. */
  readonly notice?: string;
  /** The clock of the Node's last read (ISO): ages count from it. */
  readonly now: string;
  /** Removes, sends now or edits a message waiting behind the running turn; absent where nothing can. */
  readonly queue?: QueuePort;
  /** Reads the Node again now, for a Retry after a read that failed. */
  readonly refresh?: () => void;
  /** Ends every wait of the link to the Node and reads it again now: the banner's Retry now. */
  readonly retryNow?: () => void;
  /**
   * Sends a message on a route; `false` when the route reaches nothing the
   * Node holds. `options` picks queue or steer for a running turn, hears how
   * the Node took it, and its `start` holds the `session.create` fields of
   * each Session the message starts and whether the page stays on its draft.
   */
  readonly send: (route: Route, text: string, options?: SendOptions) => boolean;
  /**
   * Renames (`session.rename`), pins or unpins (`session.pin`) and restores
   * (`session.unarchive`) a Session at the revision the Node holds now, and
   * marks it read or snoozes it for the person; absent where nothing can. `onFailed` hears the Node's words, so the
   * caller can put its row back.
   */
  readonly sessions?: {
    readonly pin: (
      sessionId: string,
      pinned: boolean,
      onFailed: (text: string) => void,
    ) => void;
    /** Marks the Session read for the person (`session.read.mark`) once the page shows; the function it returns stops a mark not sent yet. */
    readonly read: (sessionId: string) => () => void;
    readonly rename: (
      sessionId: string,
      title: string,
      onFailed: (text: string) => void,
    ) => void;
    /** Sets the model or effort a running Session's next turn takes (`session.settings.set`). */
    readonly settings: (
      sessionId: string,
      change: SettingsChange,
      callbacks: {
        readonly onDone: () => void;
        readonly onFailed: (text: string) => void;
      },
    ) => void;
    /** Hides the Session from the person's list until an exact time (`session.snooze.set`); no time ends the snooze (`session.snooze.clear`). `onDone` hears the Node took it. */
    readonly snooze: (
      sessionId: string,
      until: string | undefined,
      callbacks: {
        readonly onDone?: () => void;
        readonly onFailed: (text: string) => void;
      },
    ) => void;
    readonly unarchive: (
      sessionId: string,
      onFailed: (text: string) => void,
    ) => void;
    readonly usageLimit?: (
      change: {
        readonly action: "at-reset" | "snooze";
        readonly sessionId: string;
        readonly turnId: string;
      },
      onFailed: (text: string) => void,
    ) => void;
  };
  /** The last Session a background start opened; none before one. */
  readonly started?: StartedSession;
  /** Stops the turn the conversation showed; a later turn keeps running. */
  readonly stop: (
    route: Route,
    turnId: string,
    onOutcome?: (outcome: WriteOutcome) => void,
  ) => void;
  /** True while the Node's last read failed after it had answered: the page keeps that answer, and the bar shows the Node offline. */
  readonly unreachable?: boolean;
};

/**
 * How the page's link to its Node stands, as the connection says it: the
 * tries that failed in a row and when the next goes while it reconnects,
 * the reason while offline, or that the Node ended the session.
 */
export type NodeLink =
  | {
      /** The tries that failed in a row. */
      readonly attempt: number;
      readonly kind: "reconnecting";
      /** When the next try goes, in epoch milliseconds. */
      readonly nextAt: number;
      readonly reason: string;
    }
  | { readonly kind: "authExpired" }
  | { readonly kind: "connected" }
  | { readonly kind: "offline"; readonly reason: string };

/**
 * What About names of the running build: the shell's app (none in a
 * browser) and the Node the page talks to, each with what it reported.
 */
export type BuildFacts = {
  readonly app?: { readonly commit?: string; readonly version?: string };
  readonly node?: { readonly commit?: string; readonly version?: string };
};

/**
 * The release channel of the app the person runs: the shell's own build, or
 * in a browser the Node's release. Every channel but Stable wears a badge.
 */
export type ReleaseChannel = "dev" | "nightly" | "stable";

/** One native menu row: a command id of the page's table, its label and its keys. */
export type NativeMenuRow = {
  readonly id: string;
  readonly keys: readonly string[];
  readonly label: string;
};

/** The rows of each native menu, in the order the menu shows them. */
export type NativeMenus = Readonly<
  Record<"app" | "file" | "go" | "help" | "view", readonly NativeMenuRow[]>
>;

/** Shows `menus` in a shell's native menu bar and runs each picked command id through `run`. */
export type MenuBinder = (
  menus: NativeMenus,
  run: (id: string) => void,
) => void;

/** Shows the number of items that need the person on a shell's app icon; zero clears it. */
export type BadgeSetter = (count: number) => void;
