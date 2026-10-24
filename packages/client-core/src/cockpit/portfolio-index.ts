import type {
  Container,
  ContainerIndexEntry,
  ContainerIndexProject,
  Session,
} from "@maiaos/sdk";
import { Effect } from "effect";

import type { NodeEntry } from "../node-registry/index.js";

import type { AttentionReason } from "./attention.js";
import { type CockpitClient, type CockpitError, read } from "./client.js";

/** A Workspace (portfolio container) and the Projects it groups. */
export type IndexedWorkspace = {
  readonly id: string;
  readonly name: string;
  readonly projectIds: readonly string[];
  readonly revision: string;
};

export type IndexedProject = {
  readonly id: string;
  readonly name: string;
  readonly revision: string;
  readonly workspaceIds: readonly string[];
};

/** A read limit the index reached, and its size, so a view can name it. */
export type PortfolioCut = {
  readonly kind: keyof PortfolioLimits;
  readonly limit: number;
};

/**
 * A bounded copy of one Node's portfolio. `truncated` means a limit cut a
 * page short: the views say so and never present the copy as complete.
 * Every Project belongs to one Workspace on the Node (D-012; migration 35
 * makes it required), so a Session outside the index means a cut read,
 * never a Project without a Workspace. `workspaceIds` stays a list so the
 * index never trusts that rule to hold.
 */
export type PortfolioIndex = {
  /** The Node's attention value of each Session that needs a person. */
  readonly attention: ReadonlyMap<string, AttentionReason>;
  readonly coverage: "complete" | "truncated";
  /** The first limit that cut the read, when one did. */
  readonly cut?: PortfolioCut;
  readonly nodeId: string;
  /** In a view over more than one Node: the Node each Project belongs to. */
  readonly projectNodes?: ReadonlyMap<string, NodeEntry>;
  readonly projects: ReadonlyMap<string, IndexedProject>;
  /** In a view over more than one Node: the Node each Session belongs to. */
  readonly sessionNodes?: ReadonlyMap<string, NodeEntry>;
  readonly sessions: ReadonlyMap<string, Session>;
  /**
   * In a view over more than one Node: the Project and Session IDs that more
   * than one Node's index holds. The view shows the first Node's record, but
   * no action may target them.
   */
  readonly shared?: {
    readonly projects: ReadonlySet<string>;
    readonly sessions: ReadonlySet<string>;
  };
  readonly workspaces: ReadonlyMap<string, IndexedWorkspace>;
};

export type PortfolioLimits = {
  readonly projects: number;
  readonly sessions: number;
  readonly workspaces: number;
};

/**
 * Hundreds of Workspaces read in full: one Workspace per Project
 * (migration 35) reads 1,000 of them in three index pages at most.
 */
export const DEFAULT_PORTFOLIO_LIMITS: PortfolioLimits = {
  projects: 2000,
  sessions: 4000,
  workspaces: 1000,
};

const PAGE_SIZE = 100;
/** Rows per `container.index.list` page: a Project, or a Workspace with none. */
const INDEX_PAGE_ROWS = 500;
/**
 * Restarts of the index read after the Node refused a cursor because a
 * Workspace, Project or repository changed between two pages.
 */
const INDEX_RESTARTS = 2;

export const emptyPortfolioIndex = (nodeId: string): PortfolioIndex => ({
  attention: new Map(),
  coverage: "complete",
  nodeId,
  projects: new Map(),
  sessions: new Map(),
  workspaces: new Map(),
});

type Pages<T> = { readonly items: readonly T[]; readonly truncated: boolean };

const afterCursor = (cursor?: string) =>
  cursor === undefined ? {} : { afterCursor: cursor };

type IndexEntries = ReadonlyMap<string, ContainerIndexEntry>;

/** Page rows appended to earlier ones; a Workspace a page cut continues. */
const appendEntries = (
  entries: IndexEntries,
  items: readonly ContainerIndexEntry[],
): IndexEntries => {
  const merged = new Map(entries);
  items.forEach((item) =>
    merged.set(item.container.id, {
      ...item,
      projects: [
        ...(merged.get(item.container.id)?.projects ?? []),
        ...item.projects,
      ],
    }),
  );
  return merged;
};

const projectTotal = (entries: IndexEntries) =>
  [...entries.values()].reduce(
    (total, entry) => total + entry.projects.length,
    0,
  );

/**
 * Every Workspace with its Projects, one `container.index.list` page after
 * another, until the last page or until the index exceeds a limit.
 */
const readIndex = (
  client: CockpitClient,
  limits: PortfolioLimits,
  from?: { readonly cursor: string; readonly entries: IndexEntries },
): Effect.Effect<IndexEntries, CockpitError> =>
  read("container.index.list", (options) =>
    client.listContainerIndex(
      { limit: INDEX_PAGE_ROWS, ...afterCursor(from?.cursor) },
      options,
    ),
  ).pipe(
    Effect.flatMap((page) => {
      const entries = appendEntries(from?.entries ?? new Map(), page.items);
      const cursor = page.nextCursor;
      return cursor !== undefined &&
        entries.size <= limits.workspaces &&
        projectTotal(entries) <= limits.projects
        ? readIndex(client, limits, { cursor, entries })
        : Effect.succeed(entries);
    }),
  );

type SessionPage = {
  readonly attention: ReadonlyMap<string, AttentionReason>;
  readonly items: readonly Session[];
  readonly truncated: boolean;
};

/** Where a whole-Node read starts: no Sessions yet, the first cursor. */
const FIRST = {
  collected: { attention: new Map(), items: [], truncated: false },
  cursor: "0",
} as const satisfies {
  readonly collected: SessionPage;
  readonly cursor: string;
};

/** One page appended to what earlier pages returned. */
const appendPage = (
  collected: SessionPage,
  page: {
    readonly attention?: readonly {
      readonly attention: AttentionReason;
      readonly sessionId: string;
    }[];
    readonly items: readonly Session[];
  },
): SessionPage => ({
  attention: new Map([
    ...collected.attention,
    ...(page.attention ?? []).map(
      (item) => [item.sessionId, item.attention] as const,
    ),
  ]),
  items: [...collected.items, ...page.items],
  truncated: false,
});

/**
 * Every Session of the Node, one whole-Node `session.list` page after
 * another, with the attention value the Node reports for each page.
 */
const readNodeSessions = (
  client: CockpitClient,
  limit: number,
  from: { readonly collected: SessionPage; readonly cursor: string } = FIRST,
): Effect.Effect<SessionPage, CockpitError> =>
  read("session.list", (options) =>
    client.listSessions(
      { afterCursor: from.cursor, limit: PAGE_SIZE },
      options,
    ),
  ).pipe(
    Effect.flatMap((page) => {
      const next = appendPage(from.collected, page);
      if (page.nextCursor !== undefined && next.items.length < limit)
        return readNodeSessions(client, limit, {
          collected: next,
          cursor: page.nextCursor,
        });
      return Effect.succeed({
        ...next,
        items: next.items.slice(0, limit),
        truncated: page.nextCursor !== undefined || next.items.length > limit,
      });
    }),
  );

type Members = {
  readonly projects: readonly ContainerIndexProject[];
  readonly truncated: boolean;
  readonly workspaceId: string;
};

/** Projects keyed by ID, each listing every Workspace that groups it. */
const groupProjects = (members: readonly Members[]) =>
  members
    .flatMap(({ projects, workspaceId }) =>
      projects.map((summary) => ({ summary, workspaceId })),
    )
    .reduce<ReadonlyMap<string, IndexedProject>>(
      (projects, { summary, workspaceId }) =>
        new Map(projects).set(summary.id, {
          id: summary.id,
          name: summary.name,
          revision: summary.revision,
          workspaceIds: [
            ...(projects.get(summary.id)?.workspaceIds ?? []),
            workspaceId,
          ],
        }),
      new Map(),
    );

const firstProjects = (
  projects: ReadonlyMap<string, IndexedProject>,
  limit: number,
): ReadonlyMap<string, IndexedProject> =>
  new Map([...projects].slice(0, limit));

const workspaceEntry = (
  workspace: Container,
  members: readonly Members[],
  projects: ReadonlyMap<string, IndexedProject>,
): IndexedWorkspace => ({
  id: workspace.id,
  name: workspace.name,
  projectIds: (
    members.find((member) => member.workspaceId === workspace.id)?.projects ??
    []
  )
    .map((project) => project.id)
    .filter((id) => projects.has(id)),
  revision: workspace.revision,
});

/** The Workspaces within the limit and the Projects the index read of each. */
const membersOf = (entries: readonly ContainerIndexEntry[]): Members[] =>
  entries.map((entry) => ({
    projects: entry.projects,
    truncated: entry.projects.length < entry.projectCount,
    workspaceId: entry.container.id,
  }));

type Loaded = {
  readonly grouped: ReadonlyMap<string, IndexedProject>;
  readonly limits: PortfolioLimits;
  readonly members: readonly Members[];
  readonly projects: ReadonlyMap<string, IndexedProject>;
  readonly sessions: SessionPage;
  readonly workspaces: Pages<Container>;
};

/** The first limit that cut the read: Workspaces, then Projects, then Sessions. */
const firstCut = (loaded: Loaded): PortfolioCut | undefined => {
  const kind = (
    [
      ["workspaces", loaded.workspaces.truncated],
      [
        "projects",
        loaded.grouped.size > loaded.projects.size ||
          loaded.members.some((member) => member.truncated),
      ],
      ["sessions", loaded.sessions.truncated],
    ] as const
  ).find(([, cut]) => cut)?.[0];
  return kind === undefined ? undefined : { kind, limit: loaded.limits[kind] };
};

/**
 * The index of what the Node returned. A Session of a Project outside the
 * index (one a limit cut, or one registered during the read) stays out
 * instead of gaining an invented parent, which marks the index partial.
 */
const assemble = (nodeId: string, loaded: Loaded): PortfolioIndex => {
  const sessions = loaded.sessions.items.filter((session) =>
    loaded.projects.has(session.projectId),
  );
  const cut = firstCut(loaded);
  const truncated =
    cut !== undefined || sessions.length < loaded.sessions.items.length;
  return {
    attention: new Map(
      sessions.flatMap((session) => {
        const reason = loaded.sessions.attention.get(session.id);
        return reason === undefined ? [] : [[session.id, reason] as const];
      }),
    ),
    coverage: truncated ? "truncated" : "complete",
    ...(cut === undefined ? {} : { cut }),
    nodeId,
    projects: loaded.projects,
    sessions: new Map(sessions.map((session) => [session.id, session])),
    workspaces: new Map(
      loaded.workspaces.items.map((workspace) => [
        workspace.id,
        workspaceEntry(workspace, loaded.members, loaded.projects),
      ]),
    ),
  };
};

/**
 * Loads the bounded portfolio once: every Workspace with its Projects through
 * `container.index.list` pages, then every Session of the Node through
 * whole-Node `session.list` pages, never a read per Workspace or Project.
 * Live updates then arrive through one change feed for the whole Node (see
 * `cockpit.ts`).
 */
export const loadPortfolioIndex = (
  client: CockpitClient,
  nodeId: string,
  limits: PortfolioLimits = DEFAULT_PORTFOLIO_LIMITS,
): Effect.Effect<PortfolioIndex, CockpitError> =>
  Effect.gen(function* () {
    const index = yield* readIndex(client, limits).pipe(
      Effect.retry({
        times: INDEX_RESTARTS,
        while: (error) => error.code === "storage_conflict",
      }),
    );
    const kept = [...index.values()].slice(0, limits.workspaces);
    const workspaces: Pages<Container> = {
      items: kept.map((entry) => entry.container),
      truncated: index.size > limits.workspaces,
    };
    const members = membersOf(kept);
    const grouped = groupProjects(members);
    const projects = firstProjects(grouped, limits.projects);
    const sessions = yield* readNodeSessions(client, limits.sessions);
    return assemble(nodeId, {
      grouped,
      limits,
      members,
      projects,
      sessions,
      workspaces,
    });
  });

const isNewer = (next: Session, known: Session | undefined): boolean =>
  known === undefined || BigInt(next.revision) > BigInt(known.revision);

/**
 * Replaces the attention value of the Sessions an observation covered: a
 * covered Session without a value needs nothing now.
 */
export const applyAttention = (
  index: PortfolioIndex,
  observed: readonly {
    readonly attention?: AttentionReason;
    readonly sessionId: string;
  }[],
): PortfolioIndex => {
  const attention = new Map(index.attention);
  observed.forEach((item) => {
    if (!index.sessions.has(item.sessionId)) return;
    if (item.attention === undefined) attention.delete(item.sessionId);
    else attention.set(item.sessionId, item.attention);
  });
  return { ...index, attention };
};

/**
 * Applies Sessions the Node returned. An older or equal revision never
 * replaces a newer one, so a late read cannot roll a row back; a Session of
 * a Project outside the index stays out instead of gaining an invented parent.
 */
export const applySessions = (
  index: PortfolioIndex,
  sessions: readonly Session[],
): PortfolioIndex => {
  const accepted = sessions.filter(
    (session) =>
      index.projects.has(session.projectId) &&
      isNewer(session, index.sessions.get(session.id)),
  );
  if (accepted.length === 0) return index;
  return {
    ...index,
    sessions: new Map([
      ...index.sessions,
      ...accepted.map((session) => [session.id, session] as const),
    ]),
  };
};

/**
 * A fresh load merged under the same no-rollback rule: a Session the
 * cockpit already holds at a newer revision keeps that revision.
 */
export const mergeFresher = (
  previous: PortfolioIndex,
  fresh: PortfolioIndex,
): PortfolioIndex => ({
  ...fresh,
  sessions: new Map(
    [...fresh.sessions].map(([id, session]) => {
      const known = previous.sessions.get(id);
      return [
        id,
        known !== undefined && isNewer(known, session) ? known : session,
      ];
    }),
  ),
});

/** Whether the index already holds `revision` (or newer) of a Session. */
export const holdsRevision = (
  index: PortfolioIndex,
  sessionId: string,
  revision: string,
): boolean => {
  const known = index.sessions.get(sessionId);
  return known !== undefined && BigInt(known.revision) >= BigInt(revision);
};
