"use client";

import { createContext, type ReactNode, use } from "react";

import type { SessionCreateParameters } from "@maiaos/protocol";

import type {
  AttentionItem,
  ConversationMessage,
  PreviewData,
  SendMode,
  SettingsChange,
} from "../..";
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

const SourceContext = createContext<ShellSource | undefined>(undefined);
const StatusContext = createContext<ShellStatus>("starting");
const FailureContext = createContext<ShellFailure | undefined>(undefined);
const BootContext = createContext<ShellBoot | undefined>(undefined);
const ChannelContext = createContext<ReleaseChannel>("stable");
const CheckoutContext = createContext<string | undefined>(undefined);
const BuildContext = createContext<BuildFacts>({});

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

const UnconfirmedSignOutContext = createContext(false);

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

const MenuBinderContext = createContext<MenuBinder | undefined>(undefined);

/** Shows the number of items that need the person on a shell's app icon; zero clears it. */
export type BadgeSetter = (count: number) => void;

const BadgeContext = createContext<BadgeSetter | undefined>(undefined);

const NO_BUILD: BuildFacts = {};

/** Gives the shell its data source and where it stands; no source shows nothing. */
export const ShellSourceProvider = ({
  about = NO_BUILD,
  bindMenu,
  boot,
  channel = "stable",
  checkout,
  children,
  failure,
  setBadge,
  source,
  status = source === undefined ? "starting" : "ready",
  unconfirmedSignOut = false,
}: {
  /** What About names of the app and the Node; nothing until they answer. */
  readonly about?: BuildFacts;
  /** A shell's native menu bar; none in a browser. */
  readonly bindMenu?: MenuBinder;
  /** The boot screen, while a shell hosting the page has no Node. */
  readonly boot?: ShellBoot;
  /** The release channel the bar badges; Stable until the host knows. */
  readonly channel?: ReleaseChannel;
  /** The checkout a dev Node runs from, as `branch@0123456`. */
  readonly checkout?: string | undefined;
  readonly children: ReactNode;
  /** Why the first read failed, while `status` is `failed`. */
  readonly failure?: ShellFailure;
  /** A shell's app icon badge; none in a browser. */
  readonly setBadge?: BadgeSetter;
  readonly source?: ShellSource;
  readonly status?: ShellStatus;
  /**
   * True when the Node did not confirm it ended the session of this tab's
   * last sign-out. It outlives the source, which a sign-out removes.
   */
  readonly unconfirmedSignOut?: boolean;
}) => (
  <StatusContext value={status}>
    <BootContext value={boot}>
      <ChannelContext value={channel}>
        <CheckoutContext value={checkout}>
          <BuildContext value={about}>
            <FailureContext value={failure}>
              <UnconfirmedSignOutContext value={unconfirmedSignOut}>
                <MenuBinderContext value={bindMenu}>
                  <BadgeContext value={setBadge}>
                    <SourceContext value={source}>{children}</SourceContext>
                  </BadgeContext>
                </MenuBinderContext>
              </UnconfirmedSignOutContext>
            </FailureContext>
          </BuildContext>
        </CheckoutContext>
      </ChannelContext>
    </BootContext>
  </StatusContext>
);

/** The boot screen while a shell hosting the page has no Node; none otherwise. */
export const useShellBoot = () => use(BootContext);

/** The release channel of the running app; Stable until the host knows. */
export const useShellChannel = () => use(ChannelContext);

/** A shell's native menu bar; none in a browser. */
export const useShellMenuBinder = () => use(MenuBinderContext);

/** A shell's app icon badge; none in a browser. */
export const useShellBadge = () => use(BadgeContext);

/** The checkout a dev Node runs from; none on any other build. */
export const useShellCheckout = () => use(CheckoutContext);

/** What About names of the app and the Node; nothing until they answer. */
export const useShellBuild = () => use(BuildContext);

/** True when the Node did not confirm it ended the session of this tab's last sign-out. */
export const useShellUnconfirmedSignOut = () => use(UnconfirmedSignOutContext);

/** Why the Node's first read failed, and its Retry; none otherwise. */
export const useShellFailure = () => use(FailureContext);

/** The page's data source; none before the Node's first answer. */
export const useShellSource = () => use(SourceContext);

/** Where the shell stands with the Node. */
export const useShellStatus = () => use(StatusContext);

const EPOCH = new Date(0).toISOString();

/** The clock of the Node's last read (ISO); the epoch before the first. */
export const useShellNow = () => useShellSource()?.now ?? EPOCH;

/** What the last command left to say, under the rail; nothing when all went well. */
export const CommandNotice = () => {
  const notice = useShellSource()?.notice;
  if (notice === undefined) return null;
  return (
    <p
      className="px-[var(--shell-rail-row-pad-l)] pb-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))]"
      role="status"
    >
      {notice}
    </p>
  );
};
