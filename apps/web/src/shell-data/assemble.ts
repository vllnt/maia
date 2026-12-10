import {
  type AgentRecord,
  type ConnectionUsageShowResult,
  type InboxItem,
  type Routine,
  type RoutineFire,
  type SessionHistoryMessage,
  sessionSettingsChangeInPlace,
} from "@maiaos/sdk";

import type { Fault } from "../connection";
import type { QueuedMessage, TranscriptRead } from "../preview-shell";
import {
  type AttentionItem,
  type ConversationMessage,
  DEFAULT_WORKSPACE_ID,
  DEFAULT_WORKSPACE_NAME,
  EMPTY_DATA,
  pathOf,
  type Picker,
  type PreviewData,
  type Route,
  type SessionRow,
  type TurnState,
  waitingOf,
  withWaitingCounts,
  type Workspace,
} from "../preview-shell";
import type { AgentEntry } from "../preview-shell/agents";
import { sessionAttentionOf } from "../preview-shell/attention";
import { inboxPath } from "../preview-shell/inbox";
import type { RoutineBoard } from "../preview-shell/routines";
import { type SessionEntry, titleOf } from "../session-state";

import { agentRowOf, lastFiresOf, meterOf, routineRowOf } from "./catalog";
import { conversationOf, turnOf } from "./conversation";
import { agentEntryOf, routineBoardOf } from "./entries";
import type { ProjectBoard } from "./goals";
import { type ModelLists, pickerOptionsOf } from "./models";
import { managerOf, projectOf, type TurnWords } from "./project";
import { type ApprovalRecord, withSettled } from "./requests";
import { runningChildrenOf, sessionRowOf, withRunningChildren } from "./rows";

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

const projectIdsOf = (live: LiveSnapshot) => live.projects.map(({ id }) => id);

/**
 * The Workspaces the switcher lists, with the Projects each holds: the
 * Node's containers, then the one Workspace standing for the Node when a
 * Project belongs to none of them or the Node has no container; while the
 * Node refuses its index, the stand-in says so, never naming a Workspace.
 */
export const workspacesOf = (live: LiveSnapshot): readonly LiveContainer[] => {
  const containers = live.containers ?? [];
  const placed = new Set(containers.flatMap(({ projectIds }) => projectIds));
  const loose = projectIdsOf(live).filter((id) => !placed.has(id));
  return containers.length > 0 && loose.length === 0
    ? containers
    : [
        ...containers,
        {
          id: DEFAULT_WORKSPACE_ID,
          name:
            live.containers === undefined
              ? "Workspaces not readable"
              : DEFAULT_WORKSPACE_NAME,
          projectIds: loose,
        },
      ];
};

/**
 * When `route` sits on the stand-in Workspace (`DEFAULT_WORKSPACE_ID`) and
 * the Node's real Workspaces no longer leave room for it (once
 * `container.index.list` answers after a first read or every Project joins a
 * Workspace), the path on the real Workspace to replace it with.
 */
export const standInPathOf = (
  live: LiveSnapshot,
  route: Route | undefined,
): string | undefined => {
  if (
    route === undefined ||
    !("workspaceId" in route) ||
    route.workspaceId !== DEFAULT_WORKSPACE_ID
  )
    return;
  const workspaces = workspacesOf(live);
  if (workspaces.some(({ id }) => id === DEFAULT_WORKSPACE_ID)) return;
  const target =
    ("projectId" in route
      ? workspaces.find(({ projectIds }) =>
          projectIds.includes(route.projectId),
        )?.id
      : undefined) ?? workspaces[0]?.id;
  return target === undefined
    ? undefined
    : pathOf({ ...route, workspaceId: target });
};

/** The Projects of one Workspace; none for a Workspace the Node does not have. */
const projectsIn = (live: LiveSnapshot, workspaceId: string) => {
  const ids = new Set(
    workspacesOf(live).find(({ id }) => id === workspaceId)?.projectIds ?? [],
  );
  return live.projects.filter(({ id }) => ids.has(id));
};

/** What a Session runs on, with the containment and permission mode the Node fixed at its creation. */
/** A Claude Code or Codex Session takes a new model and effort from its next turn (`session.settings.set`). */
const changeableOf = ({ executor }: SessionEntry["session"]) =>
  executor !== undefined && sessionSettingsChangeInPlace(executor.kind)
    ? { changeable: { effort: true, model: true } }
    : {};

const pickerOf = ({ session }: SessionEntry): Picker => ({
  ...changeableOf(session),
  ...(session.containment === undefined
    ? {}
    : { containment: session.containment }),
  effort: session.executor?.effort ?? "",
  ...(session.executor === undefined
    ? {}
    : {
        connectionId: session.executor.connectionId,
        executor: session.executor.kind,
      }),
  model: session.executor?.model ?? "",
  revision: session.revision,
  ...(session.permission === undefined
    ? {}
    : { permission: session.permission }),
  ...(session.mcpServers === undefined
    ? {}
    : { mcpServers: session.mcpServers }),
  ...(session.tools === undefined ? {} : { tools: session.tools }),
});

const allEntries = (live: LiveSnapshot): readonly SessionEntry[] =>
  [...live.byProject.values()].flat();

const childrenOf = (
  entries: readonly SessionEntry[],
  parentId: string | undefined,
): readonly SessionEntry[] =>
  parentId === undefined
    ? []
    : entries.filter(({ session }) => session.parentSessionId === parentId);

type ById<TValue> = Record<string, TValue>;

/**
 * How a transcript read went, for the view: the first read on its way, a
 * busy Node before any read (`busy`) or after one (`refreshing`, which keeps
 * what it shows), any other fault fails; none once the Node gave it.
 */
const readOf = ({
  fault,
  notYetRead,
}: LiveTranscript): TranscriptRead | undefined => {
  if (fault === undefined) return notYetRead === true ? "loading" : undefined;
  if (fault !== "busy") return "failed";
  return notYetRead === true ? "busy" : "refreshing";
};

/** The queue and how the read went of each transcript the page read, by Session id. */
const transcriptStates = (transcripts: readonly LiveTranscript[]) => {
  const queues: ById<readonly QueuedMessage[]> = Object.fromEntries(
    transcripts.map(({ queue, sessionId }) => [sessionId, queue ?? []]),
  );
  const reads: ById<TranscriptRead> = Object.fromEntries(
    transcripts.flatMap((transcript) => {
      const read = readOf(transcript);
      return read === undefined ? [] : [[transcript.sessionId, read] as const];
    }),
  );
  return { queues, reads };
};

/** Why the Session's latest turn failed, when the page read it. */
const failedTurnOf = (
  { session }: SessionEntry,
  results: ReadonlyMap<string, TurnWords>,
) => {
  const words =
    session.latestTurnState === "failed" && session.latestTurnId !== undefined
      ? results.get(session.latestTurnId)
      : undefined;
  if (words === undefined) return {};
  return typeof words === "string"
    ? { turnFailure: words }
    : { turnFailure: words.message, turnFailureCode: words.code };
};

const turnIdOf = (turnId: string | undefined) =>
  turnId === undefined ? {} : { turnId };

/** The turn and picker of every Session the page read, by Session id. */
const sessionStates = (
  entries: readonly SessionEntry[],
  transcripts: readonly LiveTranscript[],
  results: ReadonlyMap<string, TurnWords> = new Map(),
) => {
  const running = new Map(
    transcripts
      .filter((shown) => shown.running)
      .map((shown) => [shown.sessionId, shown.activeTurnId]),
  );
  const pickers: ById<Picker> = Object.fromEntries(
    entries.map((entry) => [entry.session.id, pickerOf(entry)]),
  );
  const turns: ById<TurnState> = Object.fromEntries(
    entries.map((entry) => [
      entry.session.id,
      turnOf(entry, {
        running: running.has(entry.session.id),
        ...failedTurnOf(entry, results),
        ...turnIdOf(running.get(entry.session.id)),
      }),
    ]),
  );
  return { pickers, turns };
};

/**
 * A transcript as its conversation shows it (`conversationOf`), with each
 * settled approval of the Session after the turn that asked (`withSettled`).
 */
const conversationIn =
  (
    entries: readonly SessionEntry[],
    sourceTitle: (sessionId: string) => string | undefined,
  ) =>
  ({ approvals, messages, sessionId }: LiveTranscript) =>
    withSettled(
      conversationOf(messages, childrenOf(entries, sessionId), sourceTitle),
      approvals,
    );

/**
 * The turn, picker and transcript of every Session the page read, by Session
 * id, and each Project's manager's under the Project id too: the Project's
 * chat is its manager's conversation.
 */
const perSession = (
  live: LiveSnapshot,
  transcripts: readonly LiveTranscript[],
) => {
  const entries = allEntries(live);
  const { pickers, turns } = sessionStates(entries, transcripts, live.results);
  const { queues, reads } = transcriptStates(transcripts);
  const sourceTitle = (sessionId: string) =>
    entries.find(({ session }) => session.id === sessionId)?.session.title;
  const conversations: ById<readonly ConversationMessage[]> =
    Object.fromEntries(
      transcripts.map((transcript) => [
        transcript.sessionId,
        conversationIn(entries, sourceTitle)(transcript),
      ]),
    );
  live.projects.forEach(({ id }) => {
    const managerId = managerOf(live.byProject.get(id) ?? [])?.session.id;
    if (managerId === undefined) return;
    Object.assign(turns, { [id]: turns[managerId] });
    Object.assign(pickers, { [id]: pickers[managerId] });
    Object.assign(queues, { [id]: queues[managerId] ?? [] });
    if (reads[managerId] !== undefined) reads[id] = reads[managerId];
    conversations[id] =
      conversations[managerId] ??
      conversationOf([], childrenOf(entries, managerId));
  });
  return { conversations, pickers, queues, reads, turns };
};

const homeOf = (live: LiveSnapshot, agent: AgentRecord) =>
  allEntries(live).find(
    ({ session }) => session.id === agent.spec.homeSessionId,
  );

/** The Node's Agents of the Projects `projectIds`; absent when the Node gave no Agent list. */
const agentsIn = (
  live: LiveSnapshot,
  projectIds: ReadonlySet<string>,
): readonly AgentRecord[] | undefined =>
  live.agents?.filter(({ projectId }) => projectIds.has(projectId));

/** The Sessions each Agent's home Session started, newest first. */
const agentSessionsOf = (
  live: LiveSnapshot,
  agents: readonly AgentRecord[],
): ById<readonly SessionRow[]> => {
  const entries = allEntries(live);
  const running = runningChildrenOf(entries);
  return Object.fromEntries(
    agents.map((agent) => [
      agent.id,
      childrenOf(entries, agent.spec.homeSessionId)
        .toSorted((left, right) =>
          right.session.updatedAt.localeCompare(left.session.updatedAt),
        )
        .map((entry) =>
          withRunningChildren(sessionRowOf(entry, live.readAt), running),
        ),
    ]),
  );
};

/** The Workspace's Projects with their Sessions, goals and Agents. */
const projectRowsOf = (
  live: LiveSnapshot,
  projects: ReturnType<typeof projectsIn>,
  agents: ReturnType<typeof agentsIn>,
) => {
  const { byProject, readAt, results } = live;
  return projects.map((summary) => ({
    ...projectOf(summary, byProject.get(summary.id) ?? [], {
      now: readAt,
      ...(results === undefined ? {} : { results }),
    }),
    ...(agents === undefined
      ? {}
      : {
          agents: agents
            .filter((agent) => agent.projectId === summary.id)
            .map((agent) => agentRowOf(agent, homeOf(live, agent))),
        }),
  }));
};

/** One Node item as the page lists it: its IDs, title and revision, never its text. */
const entryOf = ({
  botName,
  itemId,
  kind,
  revision,
  secretName,
  sessionId,
  title,
  updatedAt,
}: InboxItem): NonNullable<PreviewData["inbox"]>[number] => ({
  at: updatedAt,
  ...(botName === undefined ? {} : { botName }),
  id: itemId,
  kind,
  revision,
  ...(secretName === undefined ? {} : { secretName }),
  ...(sessionId === undefined ? {} : { sessionId }),
  ...(title === undefined ? {} : { title }),
});

const firstWorkspace = (live: LiveSnapshot) =>
  workspacesOf(live)[0]?.id ?? DEFAULT_WORKSPACE_ID;

const attentionHref = (
  entry: SessionEntry | undefined,
  workspaceOf: ReadonlyMap<string, string>,
  fallback: string,
) => {
  if (entry === undefined) return fallback;
  const { id: sessionId, projectId } = entry.session;
  const workspaceId = workspaceOf.get(projectId);
  return workspaceId === undefined
    ? fallback
    : pathOf({ kind: "session", projectId, sessionId, workspaceId });
};

/** Open Inbox items, including items whose Sessions are outside the loaded list; none of an archived or snoozed Session. */
export const attentionOf = (
  live: LiveSnapshot,
): readonly AttentionItem[] | undefined => {
  if (live.inbox === undefined) return;
  const workspaceOf = new Map(
    workspacesOf(live).flatMap(({ id, projectIds }) =>
      projectIds.map((projectId) => [projectId, id] as const),
    ),
  );
  const entries = new Map(
    allEntries(live).map((entry) => [entry.session.id, entry]),
  );
  const fallback = inboxPath(firstWorkspace(live));
  return live.inbox.flatMap((item) => {
    if (item.sessionId === undefined || item.state !== "open") return [];
    const entry = entries.get(item.sessionId);
    if (
      entry?.session.archivedAt !== undefined ||
      entry?.session.snoozedUntil !== undefined ||
      entry?.session.usageLimit?.snoozed === true
    )
      return [];
    const notice = sessionAttentionOf(entryOf(item), {
      href: attentionHref(entry, workspaceOf, fallback),
      title: entry === undefined ? "A Session" : titleOf(entry),
    });
    return notice === undefined ? [] : [notice];
  });
};

/**
 * The person's open Inbox items of the Projects `ids`: those whose Session
 * runs there, and those that name no Session (a bot's proposal), which every
 * Workspace shows. The first Workspace also shows items for unloaded Sessions.
 * Absent when the Node gave no list.
 */
const inboxIn = (
  live: LiveSnapshot,
  ids: ReadonlySet<string>,
  showUnassigned: boolean,
): PreviewData["inbox"] => {
  if (live.inbox === undefined) return undefined;
  const sessions = new Set(
    [...ids].flatMap((id) =>
      (live.byProject.get(id) ?? []).map(({ session }) => session.id),
    ),
  );
  const known = showUnassigned
    ? new Set(allEntries(live).map(({ session }) => session.id))
    : undefined;
  return live.inbox
    .filter(
      ({ sessionId }) =>
        sessionId === undefined ||
        sessions.has(sessionId) ||
        known?.has(sessionId) === false,
    )
    .map(entryOf);
};

/** The Node's Routines whose Sessions run in the Projects `ids`; absent when the Node gave no Routine list. */
const routinesIn = (
  live: LiveSnapshot,
  ids: ReadonlySet<string>,
): readonly Routine[] | undefined =>
  live.routines?.filter(({ template }) => ids.has(template.projectId));

/** The Routines of the Workspace's Projects, each with its last fire; absent when unread. */
const routineRowsOf = (live: LiveSnapshot, ids: ReadonlySet<string>) => {
  const routines = routinesIn(live, ids);
  if (routines === undefined) return;
  const { readAt, runs } = live;
  const fires = lastFiresOf(runs ?? []);
  return routines.map((routine) => {
    const fire = fires.get(routine.id);
    return routineRowOf(routine, {
      ...(fire === undefined ? {} : { last: fire }),
      now: readAt,
    });
  });
};

/**
 * The shell's data for one Workspace of the Node: its Projects and their
 * Sessions, the Agents and Routines of those Projects, the goal boards, the
 * accounts' usage and models, and the Node's Workspace list. Nothing comes
 * from anywhere else: a part the Node did not give stays empty.
 */
/** The Project rows of one Workspace, with its Agents. */
const rowsIn = (live: LiveSnapshot, workspaceId: string) => {
  const projects = projectsIn(live, workspaceId);
  const ids = new Set(projects.map(({ id }) => id));
  return projectRowsOf(live, projects, agentsIn(live, ids));
};

/**
 * The Node's Workspaces with what waits on the person in each: `waitingOf`
 * over the same Project rows the rail, the Sessions panel and the Inbox
 * count, so the switcher's "elsewhere" badge agrees with them. The shown
 * Workspace reuses its rows.
 */
const workspaceRowsOf = (
  live: LiveSnapshot,
  shown: { readonly id: string; readonly rows: PreviewData["projects"] },
): readonly Workspace[] =>
  workspacesOf(live).map(({ id, name }) => {
    const rows = id === shown.id ? shown.rows : rowsIn(live, id);
    const needsYou = waitingOf({ projects: rows }).length;
    return { id, name, ...(needsYou === 0 ? {} : { needsYou }) };
  });

/** The per-Session parts of the shell's data; a read that went well leaves no mark. */
const sessionPartsOf = ({
  reads,
  ...parts
}: ReturnType<typeof perSession>) => ({
  ...parts,
  ...(Object.keys(reads).length === 0 ? {} : { transcriptReads: reads }),
});

/** The lists of the frame that run past the pages read, so their counts never read capped. */
const moreOf = (
  live: LiveSnapshot,
  ids: ReadonlySet<string>,
): PreviewData["more"] => {
  const { agents = false } = live.more ?? {};
  const routinesIn = [...(live.more?.routines ?? [])].filter((id) =>
    ids.has(id),
  );
  const routines = routinesIn.length > 0;
  const sessions = (live.more?.sessions?.size ?? 0) > 0;
  return agents || routines || sessions
    ? {
        ...(agents ? { agents } : {}),
        ...(routines ? { routines, routinesIn } : {}),
        ...(sessions ? { sessions } : {}),
      }
    : undefined;
};

const agentPartsOf = (
  live: LiveSnapshot,
  agents: ReturnType<typeof agentsIn>,
) =>
  agents === undefined
    ? {}
    : {
        agents: agents.map((agent) => agentRowOf(agent, homeOf(live, agent))),
        agentSessions: agentSessionsOf(live, agents),
      };

export const shellDataOf = (
  live: LiveSnapshot,
  workspaceId: string,
  transcripts: readonly LiveTranscript[] = [],
): PreviewData => {
  const { mcpServers, models, usage } = live;
  const projects = projectsIn(live, workspaceId);
  const ids = new Set(projects.map(({ id }) => id));
  const agents = agentsIn(live, ids);
  const routines = routineRowsOf(live, ids);
  const pickerOptions = pickerOptionsOf(usage, models, mcpServers);
  const rows = projectRowsOf(live, projects, agents);
  const more = moreOf(live, ids);
  const inbox = inboxIn(live, ids, workspaceId === firstWorkspace(live));
  return withWaitingCounts({
    ...EMPTY_DATA,
    ...(inbox === undefined ? {} : { inbox }),
    ...agentPartsOf(live, agents),
    ...(pickerOptions === undefined ? {} : { pickerOptions }),
    ...sessionPartsOf(perSession(live, transcripts)),
    ...(more === undefined ? {} : { more }),
    projects: rows,
    ...(routines === undefined ? {} : { routines }),
    usage: (usage ?? []).map(meterOf),
    workspaceId,
    workspaces: workspaceRowsOf(live, { id: workspaceId, rows }),
  });
};

/** The Agents views' entries of one Workspace: its Projects' Agents with their setups; absent when unread. */
export const agentEntriesOf = (
  live: LiveSnapshot,
  workspaceId: string,
): readonly AgentEntry[] | undefined => {
  const ids = new Set(projectsIn(live, workspaceId).map(({ id }) => id));
  return agentsIn(live, ids)?.map((agent) =>
    agentEntryOf(agent, agentRowOf(agent, homeOf(live, agent))),
  );
};

/** The Routines board of the Projects `ids`: their Routines and those Routines' runs; absent when unread. */
const routineBoardIn = (
  live: LiveSnapshot,
  ids: ReadonlySet<string>,
): RoutineBoard | undefined => {
  const routines = routinesIn(live, ids);
  if (routines === undefined) return undefined;
  const routineIds = new Set(routines.map(({ id }) => id));
  const runs = (live.runs ?? []).filter(({ routineId }) =>
    routineIds.has(routineId),
  );
  return routineBoardOf(routines, runs, {
    last: lastFiresOf(runs),
    now: live.readAt,
  });
};

/** The Routines board of one Workspace; absent when unread. */
export const routineEntriesOf = (
  live: LiveSnapshot,
  workspaceId: string,
): RoutineBoard | undefined =>
  routineBoardIn(
    live,
    new Set(projectsIn(live, workspaceId).map(({ id }) => id)),
  );
