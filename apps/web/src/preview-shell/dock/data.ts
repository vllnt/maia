/**
 * What the dock's panes render: plain view models, filled by `mock.ts`
 * today. The comment on each type names the Node read that can fill it, or
 * says it has none yet.
 */

/** `terminal.read` gives the scrollback text; `terminal.show` the working folder. */
export type TerminalLine = {
  readonly id: string;
  readonly kind: "command" | "error" | "output";
  readonly text: string;
};

export type TerminalView = {
  readonly cwd: string;
  readonly lines: readonly TerminalLine[];
};

/** Git's change marks, as `session.diff` names them (copies and type changes read as modified). */
export type FileChange = "added" | "deleted" | "modified" | "renamed";

/** No Node read lists a worktree's files yet; `execution.file.read` reads one file, from the CLI alone. */
export type FileNode = {
  readonly change?: FileChange;
  /** A folder's entries; absent for a file. */
  readonly children?: readonly FileNode[];
  readonly name: string;
  readonly path: string;
};

export type FilesView = {
  /** The worktree's branch, shown at the top of the tree. */
  readonly branch: string;
  /** File text by path, for the preview; a file not in the list shows no preview. */
  readonly contents: readonly {
    readonly lines: readonly string[];
    readonly path: string;
  }[];
  readonly tree: readonly FileNode[];
};

/** One file of `session.diff`: counts absent for a binary file, the patch split into hunks. */
export type ChangedFile = {
  /** The Node's patch stops at 48 KiB: set when it ended inside or before this file, so its hunks are partial or absent. */
  readonly cut?: true;
  readonly deletions?: number;
  /** Each hunk: its `@@` header, then lines that start with `+`, `-` or a space. */
  readonly hunks: readonly {
    readonly header: string;
    readonly lines: readonly string[];
  }[];
  readonly insertions?: number;
  readonly path: string;
  readonly previousPath?: string;
  readonly status: FileChange;
};

/** A Session's whole change against its base (`session.diff`): the live worktree, committed or not, untracked files included. */
export type ChangesView = {
  /** The base the worktree started from (`worktree.baseRef`); absent when the Session record names none. */
  readonly base?: string;
  readonly branch: string;
  readonly deletions: number;
  readonly files: readonly ChangedFile[];
  readonly insertions: number;
  /** Changed files past the 256 the Node lists; absent when it lists them all. */
  readonly unlisted?: number;
};

/** `pending` waits to start (all `pr.status` can say); `running` has started. */
export type CheckStatus =
  "failed" | "passed" | "pending" | "running" | "skipped";

/** `pr.status` gives counts by status, not named checks; names and durations have no read yet. */
export type CheckRow = {
  readonly duration?: string;
  readonly id: string;
  readonly name: string;
  readonly status: CheckStatus;
};

/** Reviews have no Node read yet. */
export type ReviewRow = {
  readonly author: string;
  readonly id: string;
  readonly state: "approved" | "changes-requested" | "commented" | "waiting";
};

/**
 * `pr.link` gives the repository and number; `pr.status` the state, the
 * mergeable flag and the check counts. Title, branches and reviews have no
 * read yet.
 */
export type PullRequestView = {
  readonly base: string;
  readonly branch: string;
  readonly checks: readonly CheckRow[];
  /** The head commit a merge confirmation binds to (`pr.status` observation `headSha`). */
  readonly headSha: string;
  readonly mergeable: "conflicting" | "mergeable" | "unknown";
  readonly number: number;
  readonly repository: string;
  readonly reviews: readonly ReviewRow[];
  readonly state: "closed" | "draft" | "merged" | "open";
  readonly title: string;
  readonly url: string;
};

/** CI runs and their jobs have no Node read; `pr.status` counts the checks of one head. */
export type CheckRun = {
  readonly age: string;
  readonly branch: string;
  readonly id: string;
  readonly jobs: readonly CheckRow[];
  readonly name: string;
  readonly status: CheckStatus;
};

/** `session.events.list` and `terminal.events.list` give events; a text log has no read. */
export type LogLine = {
  readonly at: string;
  readonly id: string;
  readonly level: "debug" | "error" | "info" | "warn";
  readonly source: string;
  readonly text: string;
};

/** No Node read serves a preview; the URL is the one a dev server prints. */
export type BrowserView = { readonly url: string };

/**
 * A Routine on Home: the shell's `RoutineRow` fits it as is. `routine.list`
 * and `routine.show` give the name, schedule, state, Agent and `nextFireAt`;
 * `routine.runs` the last run.
 */
export type RoutineView = {
  /** The Agent each fire runs; absent when the Routine names an executor. */
  readonly agentId?: string;
  readonly id: string;
  /** The last run's outcome and age (`routine.runs`). */
  readonly lastRun?: { readonly age: string; readonly status: CheckStatus };
  readonly name: string;
  /** When it fires next, in words (`in 2h`); absent for an event trigger or a paused Routine. */
  readonly nextRun?: string;
  readonly schedule: {
    readonly kind: "cron" | "event" | "interval" | "once";
    /** The short form: `Daily 02:00`, `Every 30m`, `On release`. */
    readonly summary: string;
  };
  readonly state: "active" | "disabled" | "paused";
};

/** Home's Routines: the list, its count's reach, and where a row and "New Routine" lead. */
export type HomeRoutines = {
  /** A Routine's own page; without it the names show no link. */
  readonly hrefOf?: (routineId: string) => string;
  readonly list: readonly RoutineView[];
  /** The Node holds more than the pages read: the count reads "N+". */
  readonly more?: boolean;
  /** The page with the New Routine form open; absent shows no New Routine. */
  readonly newHref?: string;
};

/**
 * An Agent on Home, both kinds: the shell's `AgentRow` fits it as is.
 * `agents.list` gives the name and the scope; the state comes from the
 * Agent's home Session.
 */
export type AgentView = {
  readonly id: string;
  readonly name: string;
  /** Shared by the Workspace and linked here, or owned by this Project. */
  readonly scope: { readonly kind: "project" | "workspace" };
  /** Absent reads as idle. */
  readonly state?: "idle" | "needs-you" | "working";
  /** Why its home Session waits on the person; the row says it and its link answers. */
  readonly waiting?: {
    readonly line: string;
    readonly tone: "failed" | "needs-you";
  };
};

/** What the tool panes render for the Session in view: Files, Changes, Pull request, Checks, Terminal, Logs and Browser. */
export type PanelTools = {
  readonly browser: BrowserView;
  readonly changes: readonly ChangedFile[];
  readonly files: FilesView;
  readonly logs: readonly LogLine[];
  /** Whether new log lines still arrive; the log ends with a live mark. */
  readonly logsStreaming?: boolean;
  readonly pullRequest?: PullRequestView;
  readonly runs: readonly CheckRun[];
  readonly terminal: TerminalView;
};
