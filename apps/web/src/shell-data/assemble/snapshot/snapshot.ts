import type {
  AgentRecord,
  ConnectionUsageShowResult,
  InboxItem,
  Routine,
  RoutineFire,
  SessionHistoryMessage,
} from "@maiaos/sdk";

import type { Fault } from "../../../connection";
import type { QueuedMessage } from "../../../preview-shell";
import type { SessionEntry } from "../../../session-state";
import type { ModelLists } from "../../catalog";
import type { ProjectBoard } from "../../goals";
import type { ApprovalRecord } from "../../requests";
import type { TurnWords } from "../../rows";

/** One Workspace of the Node (`container.index.list`) and the Projects it groups. */
export type LiveContainer = {
  readonly id: string;
  readonly name: string;
  readonly projectIds: readonly string[];
};

/** The lists that hold more than the shell read (`MAX_LIST_PAGES` pages): their counts read "1000+". */
export type LiveMore = {
  readonly agents?: boolean;
  /** The Projects whose Routines run past the pages read. */
  readonly routines?: ReadonlySet<string>;
  /** The Projects whose Sessions run past the pages read. */
  readonly sessions?: ReadonlySet<string>;
};

/**
 * What one read of the Node gave the shell. A part the Node refused or does
 * not offer is absent, and the shell shows nothing for it.
 */
export type LiveSnapshot = {
  readonly agents?: readonly AgentRecord[];
  /** The goal board of each Project's working areas; absent when the Node refused a board read. */
  readonly boards?: readonly ProjectBoard[];
  /** The Sessions of each Project, by Project id. */
  readonly byProject: ReadonlyMap<string, readonly SessionEntry[]>;
  /** The Node's Workspaces (`container.index.list`); absent when the Node refused it. */
  readonly containers?: readonly LiveContainer[];
  /** The person's open Inbox items (`inbox.list`); absent when the Node refused the read. */
  readonly inbox?: readonly InboxItem[];
  /** The names of the MCP servers the Node registered; absent when the Node refused the read. */
  readonly mcpServers?: readonly string[];
  /** The models each gateway account listed, by connection id. */
  readonly models?: ModelLists;
  /** The lists that hold more than the shell read; absent when it read every list whole. */
  readonly more?: LiveMore;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The clock at the read, in milliseconds: ages count from it. */
  readonly readAt: number;
  /** The first line of each completed turn's answer the page read, by turn id. */
  readonly results?: ReadonlyMap<string, TurnWords>;
  readonly routines?: readonly Routine[];
  /** The newest page of every Routine's fires (`routine.runs`), newest first; absent when the Node refused it. */
  readonly runs?: readonly RoutineFire[];
  readonly usage?: readonly ConnectionUsageShowResult[];
};

/** One Session's transcript, read for the conversation the centre shows. */
export type LiveTranscript = {
  /** The turn that runs now, by id: a Stop holds for that turn alone. */
  readonly activeTurnId?: string;
  /** The Session's latest approvals, settled ones too (`approval.list`): the transcript keeps the settled ones. */
  readonly approvals?: readonly ApprovalRecord[];
  /** Why the Node gave no transcript (`busy`: the page keeps the one it shows and reads again). */
  readonly fault?: Fault;
  readonly messages: readonly SessionHistoryMessage[];
  /**
   * The Node has not given this Session's transcript once on this page: its
   * first read is on its way, or the Node was busy. `messages` is then empty
   * because the page has nothing yet, never because the Session has none.
   */
  readonly notYetRead?: true;
  /** The messages that wait behind the running turn. */
  readonly queue?: readonly QueuedMessage[];
  /** Whether a turn runs now (`turn.queue.list`). */
  readonly running: boolean;
  readonly sessionId: string;
};

export const allEntries = (live: LiveSnapshot): readonly SessionEntry[] =>
  [...live.byProject.values()].flat();

export const childrenOf = (
  entries: readonly SessionEntry[],
  parentId: string | undefined,
): readonly SessionEntry[] =>
  parentId === undefined
    ? []
    : entries.filter(({ session }) => session.parentSessionId === parentId);

export type ById<TValue> = Record<string, TValue>;
