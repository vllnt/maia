import type { AgentRecord, InboxItem, Routine } from "@maiaos/sdk";

import {
  type AttentionItem,
  EMPTY_DATA,
  pathOf,
  type PreviewData,
  type SessionRow,
  waitingOf,
  withWaitingCounts,
  type Workspace,
} from "../../preview-shell";
import type { AgentEntry } from "../../preview-shell/agents";
import { sessionAttentionOf } from "../../preview-shell/attention";
import { inboxPath } from "../../preview-shell/inbox";
import type { RoutineBoard } from "../../preview-shell/routines";
import { type SessionEntry, titleOf } from "../../session-state";
import {
  agentEntryOf,
  agentRowOf,
  lastFiresOf,
  meterOf,
  pickerOptionsOf,
  routineBoardOf,
  routineRowOf,
} from "../catalog";
import {
  projectOf,
  runningChildrenOf,
  sessionRowOf,
  withRunningChildren,
} from "../rows";

import {
  allEntries,
  type ById,
  childrenOf,
  firstWorkspace,
  type LiveSnapshot,
  type LiveTranscript,
  perSession,
  projectsIn,
  workspacesOf,
} from "./snapshot";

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
