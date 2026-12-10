import type { PanelTools } from "./dock";
import type { SessionGoalMark } from "./session-marks";

/**
 * The view model of the preview shell: plain data the three regions render.
 * Mock data fills it today; later the SDK's reads map into the same shapes,
 * so a region never learns where its data came from.
 */

/** Where a Session stands, as the shell groups and marks it. */
export type SessionStatus =
  "done" | "failed" | "idle" | "needs-you" | "running" | "unread";

/** A Node-reported item that the shell can count and show as a notification. */
export type AttentionItem = {
  readonly at: number;
  readonly body: string;
  readonly href: string;
  readonly id: string;
  readonly sessionId?: string;
  readonly tag: string;
  readonly title: string;
};

/** Which executor runs a Session: a neutral id a region maps to its icon. */
export type ExecutorKind = "alpha" | "beta" | "gamma";

/** One of the avatar tones a Project's initial sits on. */
export type AvatarTone = 1 | 2 | 3 | 4;

/**
 * What a `needs-you` Session waits on: an approval, a plan to approve or a
 * question. `requestId` is the Node's approval id when the Session holds an
 * open prompt, so a surface can read its text and choices and answer it in
 * place; a plan carries none (the person answers it with a message).
 */
export type SessionWait = {
  readonly kind: "approval" | "plan" | "question";
  readonly requestId?: string;
};

export type SessionRow = {
  /** The short age the rail shows: `19m`, `1h`, `12h`. */
  readonly age: string;
  /**
   * The Agent that started this Session; absent when a person or the Project's
   * manager did. The Sessions panel's "by Agent" grouping reads it.
   */
  readonly agent?: Pick<AgentRow, "id" | "name">;
  /** A person archived the Session: it leaves every list but the panel's ARCHIVED group, and waits on no one. */
  readonly archived?: true;
  /** The branch of the Session's own worktree; absent for a Session without one. The panel's "by branch" grouping reads it. */
  readonly branch?: string;
  /** The Node's own words for why a failed Session stopped: a tooltip or a details view shows them, never the title or the line. */
  readonly detail?: string;
  readonly executor: ExecutorKind;
  /** The protocol executor id (`EXECUTOR_IDS`), for `ExecutorIcon`; absent when the data names none. */
  readonly executorId?: string;
  /** The Session's open goal: its state and the start of its text; the Session shows the whole goal. */
  readonly goal?: SessionGoalMark;
  readonly id: string;
  /** The machine the Session runs on; absent when the data names none. */
  readonly machine?: Machine;
  /** The answers a `needs-you` Session offers to its question; absent asks for the person's own words. */
  readonly options?: readonly AnswerOption[];
  /** A person pinned the Session (`session.pin`): its row lists under PINNED, after what needs you. */
  readonly pinned?: true;
  /**
   * The full question a `needs-you` Session asks, when the data carries it;
   * the Sessions panel shows it under the title with an Answer action. Absent
   * when the data carries the status line alone ("Asked you a question").
   */
  readonly question?: string;
  /** The id of the option to suggest; it lists first. */
  readonly recommended?: string;
  /** The first line of a done or idle Session's latest answer; empty until the page read one. */
  readonly result: string;
  /** The count of its child Sessions (sub-agents) that work now; absent when none does. */
  readonly runningChildren?: number;
  /** The person snoozed the Session until then (ISO): its row lists under SNOOZED alone until it wakes. */
  readonly snoozedUntil?: string;
  readonly status: SessionStatus;
  /** One line under the title: "Asked you a question", "Ready for your next message". */
  readonly statusLine: string;
  readonly title: string;
  /** Something arrived after the person last read the Session: its title shows bold. */
  readonly unread?: true;
  /** When the Session last changed (ISO), for the Inbox's order and ages; absent when the data names none. */
  readonly updatedAt?: string;
  readonly usageLimit?: {
    readonly canResume: boolean;
    readonly resetAt?: string;
    readonly snoozed: boolean;
    readonly turnId: string;
  };
  /** What a `needs-you` Session waits on; absent for any other. */
  readonly waitsFor?: SessionWait;
  /** The age the Sessions panel shows: `19m ago`, `11/22/2026`. */
  readonly when: string;
};

export type Project = {
  /**
   * The Agents the rail lists under the Project: its default Agent (the
   * manager, `isDefault`) first, then its own Agents and the Workspace Agents
   * linked to it. Absent lists none.
   */
  readonly agents?: readonly AgentRow[];
  readonly avatar: { readonly initial: string; readonly tone: AvatarTone };
  readonly id: string;
  /** The machine the Project's manager Session runs on; absent when the data names none. */
  readonly machine?: Machine;
  /** The Project's manager Session, whose conversation is the Project chat; absent until its first message starts one. */
  readonly managerSessionId?: string;
  /** The Project's manager Session has news the person has not read: a blue dot on the Project row. */
  readonly managerUnread?: boolean;
  readonly name: string;
  /** Newest first. */
  readonly sessions: readonly SessionRow[];
  /** Three or four first messages drawn from the Project's state; the empty chat offers them as chips. */
  readonly suggestions?: readonly string[];
  /** The quiet count beside a Project with nothing listed; 0 shows none. */
  readonly unread: number;
};

/** A computer that runs Sessions: what the picker, the Session header and the move dialog show of it. */
export type Machine = {
  /** The protocol executor ids installed on the machine. */
  readonly executors: readonly string[];
  readonly id: string;
  /** How busy the machine is, from 0 (idle) to 1 (full). */
  readonly load: number;
  readonly name: string;
  readonly online: boolean;
};

export type ChildSessionRef = {
  readonly executor: ExecutorKind;
  /** The protocol executor id (`EXECUTOR_IDS`), for `ExecutorIcon`; absent when the data names none. */
  readonly executorId?: string;
  readonly id: string;
  readonly title: string;
};

/** A page or drawing a person's message carried, as the transcript names it. */
export type AttachedFileRef = {
  readonly mediaType: "image/svg+xml" | "text/html";
  readonly name: string;
  readonly sha256: string;
};

/**
 * Where a fork starts: the turn it stops at and, for a rerun, that it stops
 * before the turn and sends the turn's prompt again (a retry) or `text` in
 * its place (an edit).
 */
export type ForkPoint = {
  readonly rerun?: { readonly text?: string };
  readonly turnId: string;
};

/**
 * A request the Session held open for a person, once it settled: what it
 * asked, how it ended, who decided and when, and the feedback a decline
 * carried. A question ends as answered.
 */
export type SettledApproval = {
  /** When it settled (ISO). */
  readonly at: string;
  /** Who decided, in words: "You", "the Node" for an expiry or a stop, else the principal id. */
  readonly by: string;
  readonly outcome:
    "answered" | "approved" | "cancelled" | "declined" | "expired";
  /** The feedback a decline carried, when it carried one. */
  readonly reason?: string;
  /** The exact command, change, tool call or question it asked about. */
  readonly summary: string;
};

export type ConversationMessage =
  | {
      /** The Agent that wrote it, by principal id; its square avatar sits beside the reply. Absent shows no face. */
      readonly agentId?: string;
      readonly id: string;
      readonly kind: "assistant";
      readonly text: string;
      /** The Node cut the text short. */
      readonly truncated?: boolean;
      /** The Maia turn it belongs to, when the Node names it: Fork and Retry start there. */
      readonly turnId?: string;
    }
  | {
      /** Who sent it, by principal id; absent reads as the person looking. Others' messages show their avatar and name. */
      readonly authorId?: string;
      /** A message this page sent that the transcript does not hold yet: on its way, or refused with the Node's words. */
      readonly delivery?:
        | {
            /** Its text is back in the composer. */
            readonly restored?: true;
            readonly status: "failed";
            readonly text: string;
            /** The Node never answered, so the message may have landed. */
            readonly unanswered?: true;
          }
        | { readonly status: "resuming" | "sending" };
      /** The pages and drawings the message carried, each by the digest of its bytes; absent when none. */
      readonly files?: readonly AttachedFileRef[];
      readonly id: string;
      /** The images the message carried, such as files sent with it; absent when none. */
      readonly images?: number;
      readonly kind: "person";
      readonly text: string;
      /** The Node cut the text short. */
      readonly truncated?: boolean;
      /** The Maia turn it started, when the Node names it: Fork and Edit start there; a steer names none. */
      readonly turnId?: string;
    }
  /** A request the Session held open, as it settled. */
  | {
      readonly approval: SettledApproval;
      readonly id: string;
      readonly kind: "approval";
    }
  | {
      readonly id: string;
      readonly kind: "child-session";
      readonly session: ChildSessionRef;
    }
  /** What the Node recorded about the Session itself, such as a move to another machine: one quiet line. */
  | { readonly id: string; readonly kind: "receipt"; readonly text: string }
  /** A tool the agent ran, with its output as the Node's history holds it. */
  | {
      readonly id: string;
      readonly kind: "tool";
      readonly name: string;
      /** How the call ended, when the Node observed it; absent is unknown, never success. */
      readonly outcome?: "failed" | "succeeded";
      readonly output: string;
      /** The Node cut the output short. */
      readonly truncated?: boolean;
      /** The Maia turn the call ran in, when the Node names it. */
      readonly turnId?: string;
    };

export type UsageMeter = {
  /** The protocol executor id of the account, for `ExecutorIcon`. */
  readonly executorId?: string;
  readonly icon: ExecutorKind;
  readonly id: string;
  readonly label: string;
  /** 0 to 100; absent when the executor reports no usage. */
  readonly percent?: number;
};

/**
 * What a switch moves a started Session to (`session.switch`): another
 * executor, or another model on the same one. The Node starts a new Session
 * there with this conversation handed over; this one keeps its history.
 */
export type SwitchTarget = { readonly connectionId?: string } & (
  | { readonly executor: string; readonly model?: string }
  | { readonly executor?: never; readonly model: string }
);

/**
 * What a started Claude Code or Codex Session takes in place from its next
 * turn (`session.settings.set`): a model, an effort level, or both.
 */
export type SettingsChange = {
  readonly effort?: null | string;
  readonly expectedRevision?: string;
  readonly model?: string;
};

/**
 * What a Session runs on, as its picker shows it. `executor` and `effort` hold
 * protocol values (an executor id, an effort level); the picker writes the
 * friendly labels.
 */
export type Picker = {
  /** Which of `effort` and `model` a started Session lets the person change; absent means neither. */
  readonly changeable?: {
    readonly effort?: boolean;
    readonly model?: boolean;
  };
  /** The running Session's bound account, whose models it can use. */
  readonly connectionId?: string;
  /** `none` when the Node runs the Session with host authority, outside the Maia sandbox; absent keeps the sandbox. */
  readonly containment?: "none";
  readonly effort: string;
  /** The executor id; absent shows the first executor of the options. */
  readonly executor?: string;
  /** The MCP servers the Session started with; absent when it chose none. */
  readonly mcpServers?: readonly string[];
  readonly model: string;
  /** The vendor permission mode the Node fixed for a host-authority Session; absent is the vendor default. */
  readonly permission?: string;
  /** The Session revision that supplied this model and effort. */
  readonly revision?: string;
  /** The tool groups the Session started with; absent when it took the Node's own. */
  readonly tools?: readonly string[];
};

/**
 * What the Node says of one listed model (`connection.models.list`): the
 * name the picker shows in place of its id, and the effort levels it takes,
 * with the one it runs when a Session names none.
 */
export type PickerModelFacts = {
  readonly defaultEffort?: string;
  readonly efforts?: readonly string[];
  readonly name?: string;
};

/** One executor the picker offers, named by its protocol id. */
export type PickerExecutor = {
  /**
   * A vendor CLI that runs its own default model when a Session names none
   * and takes any model id of the right shape: the Model section starts with
   * Default and offers Other model.
   */
  readonly anyModel?: true;
  /** The effort levels the protocol defines for this executor; empty hides the Effort section. */
  readonly efforts: readonly string[];
  /** The neutral glyph that stands for this executor. */
  readonly glyph: ExecutorKind;
  readonly id: string;
  /** The friendly name: `Claude Code`. */
  readonly label: string;
  /** What the Node says of each listed model, by id; a model it says nothing of shows its id. */
  readonly modelFacts?: ReadonlyMap<string, PickerModelFacts>;
  /** The model ids the executor offers; empty hides the Model section. */
  readonly models: readonly string[];
};

export type PickerOptions = {
  readonly executors: readonly PickerExecutor[];
  /** The machines a new Session can run on; absent hides the machine segment. */
  readonly machines?: readonly Machine[];
  /** The MCP servers the Node registered, by name; absent or empty hides the MCP servers section. */
  readonly mcpServers?: readonly string[];
};

/** One answer a Session offers to its question. */
export type AnswerOption = {
  /** One muted line under the label. */
  readonly hint?: string;
  readonly id: string;
  readonly label: string;
  /** The answer the worker recommends; the Node puts it first. */
  readonly recommended?: true;
};

/** What the turn of a conversation is doing now; it drives the notice and the Stop button. */
export type TurnState =
  | {
      /** The Node's own words, shown in a details view under the plain reason; absent when it gave none. */
      readonly detail?: string;
      readonly kind: "failed";
      readonly reason: string;
    }
  | { readonly kind: "idle" }
  | { readonly kind: "paused"; readonly resumes?: string }
  | {
      readonly kind: "question";
      /** The answers on offer; absent asks for a free-text reply in the composer. */
      readonly options?: readonly AnswerOption[];
      readonly question: string;
      /** The id of the option to suggest; it lists first. */
      readonly recommended?: string;
      /** What the Session waits on, with the Node's approval id when it holds an open prompt the chat can read and answer in place. */
      readonly wait?: SessionWait;
    }
  | {
      readonly kind: "working";
      readonly step?: string;
      /** The running turn's id, when the Node named it: a Stop belongs to this turn alone. */
      readonly turnId?: string;
    };

/** How a message reaches a Session whose turn runs: behind the turn (the default), or into it (D-357). */
export type SendMode = "queue" | "steer";

/**
 * A transcript the Node has not given whole yet: the first read is on its
 * way (`loading`), the Node was busy before any read (`busy`, with Retry) or
 * after one (`refreshing`, the view keeps the messages it shows and the page
 * reads again), or the Node gave none (`failed`, with Retry). The view never
 * says a conversation has no messages in any of these.
 */
export type TranscriptRead = "busy" | "failed" | "loading" | "refreshing";

/** A message waiting behind the running turn, as `turn.queue.list` shows it. */
export type QueuedMessage = {
  /** The queued turn's id. */
  readonly id: string;
  /** The queued turn's revision, which removing it names. */
  readonly revision: string;
  /** The start of its text (at most 160 bytes). */
  readonly text: string;
};

/** An organisation: it holds Projects, Agents and Routines. */
export type Workspace = {
  readonly id: string;
  /** A person's own Workspace, listed first, or one shared by a team (the default). */
  readonly kind?: "personal" | "team";
  readonly name: string;
  /** What waits on the person in this Workspace (Sessions and Agents); absent reads as none. */
  readonly needsYou?: number;
};

/**
 * Where an Agent works: shared by the Workspace and linked to some of its
 * Projects, or owned by one Project.
 */
export type AgentScope =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "workspace"; readonly projectIds: readonly string[] };

/** What an Agent is doing, read from its home Session: it reads like a person you talk to. */
export type AgentState = "idle" | "needs-you" | "working";

/**
 * Why an Agent's home Session waits on the person, from the Node's Session
 * state: its short reason ("Asked you a question", "Approval
 * needed", "Failed") and its tone, `failed` for a Session that broke.
 */
export type AgentWaiting = {
  readonly line: string;
  readonly tone: "failed" | "needs-you";
};

/** An Agent: a bot a person chats with in its home Session. */
export type AgentRow = {
  /** One line on what the Agent does; the empty chat greets with it. */
  readonly about?: string;
  /** Absent: the rail shows the name's initial on the first tone. */
  readonly avatar?: { readonly initial: string; readonly tone: AvatarTone };
  /** The Agent's chat; absent until its first message starts one. */
  readonly homeSessionId?: string;
  readonly id: string;
  /**
   * The Project's default Agent: its manager, whose chat is the Project chat
   * (the D-201 manager Session). Nobody can delete it. Absent reads as false.
   */
  readonly isDefault?: boolean;
  readonly name: string;
  readonly scope: AgentScope;
  /** What the Agent runs on, from the Agent list; absent until the page reads the list. Its chat's picker starts there. */
  readonly setup?: {
    readonly effort?: string;
    /** The protocol executor id. */
    readonly executor: string;
    readonly model?: string;
  };
  /** Absent reads as idle. */
  readonly state?: AgentState;
  /** Two to four first messages the empty chat offers as chips; absent shows none. */
  readonly suggestions?: readonly string[];
  /** Why its home Session waits on the person; absent when it does not. */
  readonly waiting?: AgentWaiting;
};

/** How a Routine fires, as the protocol names its schedules. */
export type RoutineScheduleKind = "cron" | "event" | "interval" | "once";

/** Which of the Workspace's lists the Node holds more of than the page read; absent reads as read whole. */
export type ListsMore = {
  readonly agents?: boolean;
  /** Some Project's Routines run past the pages read. */
  readonly routines?: boolean;
  /** The Projects whose Routines run past the pages read: each one's count reads "N+", every other one's is exact. */
  readonly routinesIn?: readonly string[];
  /** Some Project's Sessions run past the pages read. */
  readonly sessions?: boolean;
};

export type RoutineState = "active" | "disabled" | "paused";

export type RoutineRow = {
  /** The Agent each fire runs; absent when the Routine names an executor instead. */
  readonly agentId?: string;
  readonly id: string;
  /** The last run's outcome and age (`routine.runs`); absent before the first run. */
  readonly lastRun?: {
    readonly age: string;
    readonly status: "failed" | "passed" | "pending" | "running" | "skipped";
  };
  readonly name: string;
  /** When it fires next, in words (`in 2h`); absent for an event trigger or a paused Routine. */
  readonly nextRun?: string;
  /** The Project its fires run in: every Routine belongs to one (`template.projectId`). */
  readonly projectId: string;
  readonly schedule: {
    readonly kind: RoutineScheduleKind;
    /** The short form the rail shows: `Daily 02:00`, `Every 30m`, `On release`. */
    readonly summary: string;
  };
  readonly state: RoutineState;
};

/** Everything the preview renders. */
export type PreviewData = {
  /** The Workspace's Agents, both kinds, without the Assistant: the rail's Agents row counts them. */
  readonly agents?: readonly AgentRow[];
  /**
   * The Sessions each Agent started (children of its home Session), by Agent
   * id, newest first: the right panel while that Agent's chat is open.
   * `conversations` holds a home Session's or a child's messages under the
   * Session id.
   */
  readonly agentSessions?: Readonly<Record<string, readonly SessionRow[]>>;
  /** The Workspace's default Agent: the rail's Assistant row; absent hides it. */
  readonly assistant?: AgentRow;
  /** The manager conversation of each Project, by Project id. */
  readonly conversations: Readonly<
    Record<string, readonly ConversationMessage[]>
  >;
  /** The Node's open Inbox items of the Workspace (`inbox.list`), newest first; absent when the Node gave none. */
  readonly inbox?: readonly NodeInboxEntry[];
  /** The Inbox's unread items: the rail's Inbox badge; absent or 0 shows none. */
  readonly inboxUnread?: number;
  /**
   * The Sessions in no Project ("No Project"), newest first: scratch work a
   * person starts from the Workspace. `conversations` holds their messages
   * under the Session id. The Node's protocol always names a Project, so the
   * adapter files these under a per-Workspace default Project that this view
   * model never shows.
   */
  readonly looseSessions?: readonly SessionRow[];
  /** The lists that hold more than the page read: their counts read as at least what it read ("1000+"). */
  readonly more?: ListsMore;
  /** The right panel's tool panes (Files, Changes, Pull request, Checks, Terminal, Logs, Browser); the sample serves them. */
  readonly panelTools?: PanelTools;
  readonly picker: Picker;
  /** The executors, models and effort levels the picker's menu offers; absent shows the picker without its menu. */
  readonly pickerOptions?: PickerOptions;
  /** The picker of a Session by Session id; a Session without one shows `picker`. */
  readonly pickers?: Readonly<Record<string, Picker>>;
  readonly projects: readonly Project[];
  /** The messages waiting behind a conversation's running turn, by Project id or Session id; absent reads as none. */
  readonly queues?: Readonly<Record<string, readonly QueuedMessage[]>>;
  /** The Workspace's Routines: the rail's Routines row counts them. */
  readonly routines?: readonly RoutineRow[];
  /** How the last read of a conversation's transcript went, by Project id or Session id, when it did not go well; absent reads as read. */
  readonly transcriptReads?: Readonly<Record<string, TranscriptRead>>;
  /** The turn of a conversation by Project id or Session id; absent reads as idle. */
  readonly turns?: Readonly<Record<string, TurnState>>;
  readonly usage: readonly UsageMeter[];
  /** The Workspace the rail shows; the first of `workspaces` when absent. */
  readonly workspaceId?: string;
  /** The Workspaces the person belongs to, for the switcher. */
  readonly workspaces?: readonly Workspace[];
};

/**
 * One open item of the Node's Inbox (`inbox.list`): what it asks, the Session
 * it names, and the revision `inbox.settle` and `inbox.snooze` compare against.
 */
export type NodeInboxEntry = {
  /** When the item last changed (ISO). */
  readonly at: string;
  /** The display name of the bot whose proposal a `confirmation` item holds. */
  readonly botName?: string;
  readonly id: string;
  readonly kind:
    | "approval"
    | "confirmation"
    | "failed_turn"
    | "finished_session"
    | "goal_drift"
    | "must_read"
    | "question"
    | "secret_request";
  readonly revision: string;
  /** The secret a `secret_request` item asks for, by name. */
  readonly secretName?: string;
  readonly sessionId?: string;
  /** A `must_read` item's one-line title; the page reads its text on demand (`inbox.show`). */
  readonly title?: string;
};

/** The sections of the Sessions panel, in display order. */
export type SessionGroupId =
  "archived" | "done" | "idle" | "needs-you" | "pinned" | "snoozed" | "working";

export type SessionGroup = {
  readonly id: SessionGroupId;
  /** The upper-case heading: `NEEDS YOU`. */
  readonly label: string;
  readonly sessions: readonly SessionRow[];
};
