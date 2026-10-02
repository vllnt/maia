import type { Container, ContainerProjectSummary, Session } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import type { NodeEntry } from "../node-registry/index.js";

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

/**
 * A bounded copy of one Node's portfolio. `truncated` means a limit cut a
 * page short: the views say so and never present the copy as complete.
 */
export type PortfolioIndex = {
  readonly coverage: "complete" | "truncated";
  readonly nodeId: string;
  readonly projects: ReadonlyMap<string, IndexedProject>;
  /** In a view over more than one Node: the Node each Session belongs to. */
  readonly sessionNodes?: ReadonlyMap<string, NodeEntry>;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly workspaces: ReadonlyMap<string, IndexedWorkspace>;
};

export type PortfolioLimits = {
  readonly projects: number;
  readonly sessions: number;
  readonly workspaces: number;
};

/** Twice the DF-20 scale fixture (48 / 192 / 2,000) fits with headroom. */
export const DEFAULT_PORTFOLIO_LIMITS: PortfolioLimits = {
  projects: 400,
  sessions: 4000,
  workspaces: 100,
};

const PAGE_SIZE = 100;
const READ_CONCURRENCY = 6;

export const emptyPortfolioIndex = (nodeId: string): PortfolioIndex => ({
  coverage: "complete",
  nodeId,
  projects: new Map(),
  sessions: new Map(),
  workspaces: new Map(),
});

type Page<T> = { readonly items: readonly T[]; readonly nextCursor?: string };
type Pages<T> = { readonly items: readonly T[]; readonly truncated: boolean };

type PageRequest<T> = {
  readonly collected?: readonly T[];
  readonly cursor?: string;
  readonly limit: number;
  readonly readPage: (cursor?: string) => Effect.Effect<Page<T>, CockpitError>;
};

/** Reads pages until the last one or until `limit` items, reporting a cut. */
const pages = <T>(
  request: PageRequest<T>,
): Effect.Effect<Pages<T>, CockpitError> =>
  Effect.flatMap(request.readPage(request.cursor), (page) => {
    const items = [...(request.collected ?? []), ...page.items];
    if (page.nextCursor !== undefined && items.length < request.limit)
      return pages({ ...request, collected: items, cursor: page.nextCursor });
    return Effect.succeed({
      items: items.slice(0, request.limit),
      truncated: page.nextCursor !== undefined || items.length > request.limit,
    });
  });

const afterCursor = (cursor?: string) =>
  cursor === undefined ? {} : { afterCursor: cursor };

const readWorkspaces = (client: CockpitClient, limit: number) =>
  pages<Container>({
    limit,
    readPage: (cursor) =>
      read("container.list", (options) =>
        client.listContainers(
          { limit: PAGE_SIZE, ...afterCursor(cursor) },
          options,
        ),
      ),
  });

const readMembers = (
  client: CockpitClient,
  containerId: string,
  limit: number,
) =>
  pages<ContainerProjectSummary>({
    limit,
    readPage: (cursor) =>
      read("container.show", (options) =>
        client.showContainer(
          { containerId, limit: PAGE_SIZE, ...afterCursor(cursor) },
          options,
        ),
      ).pipe(
        Effect.map((result) => ({
          items: result.projects,
          ...(result.nextCursor === undefined
            ? {}
            : { nextCursor: result.nextCursor }),
        })),
      ),
  });

const readSessions = (
  client: CockpitClient,
  projectId: string,
  limit: number,
) =>
  pages<Session>({
    limit,
    readPage: (cursor) =>
      read("session.list", (options) =>
        client.listSessions(
          { afterCursor: cursor ?? "0", limit: PAGE_SIZE, projectId },
          options,
        ),
      ),
  });

type Members = {
  readonly projects: readonly ContainerProjectSummary[];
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

const readAllMembers = (
  client: CockpitClient,
  workspaces: readonly Container[],
  limit: number,
) =>
  Effect.forEach(
    workspaces,
    (workspace) =>
      Effect.map(readMembers(client, workspace.id, limit), (page): Members => ({
        projects: page.items,
        truncated: page.truncated,
        workspaceId: workspace.id,
      })),
    { concurrency: READ_CONCURRENCY },
  );

type Loaded = {
  readonly grouped: ReadonlyMap<string, IndexedProject>;
  readonly members: readonly Members[];
  readonly projects: ReadonlyMap<string, IndexedProject>;
  readonly sessionPages: readonly Pages<Session>[];
  readonly workspaces: Pages<Container>;
};

const assemble = (
  nodeId: string,
  limits: PortfolioLimits,
  loaded: Loaded,
): PortfolioIndex => {
  const sessions = loaded.sessionPages.flatMap((page) => page.items);
  const truncated = [
    loaded.grouped.size > loaded.projects.size,
    loaded.workspaces.truncated,
    ...loaded.members.map((member) => member.truncated),
    ...loaded.sessionPages.map((page) => page.truncated),
    sessions.length > limits.sessions,
  ].includes(true);
  return {
    coverage: truncated ? "truncated" : "complete",
    nodeId,
    projects: loaded.projects,
    sessions: new Map(
      sessions
        .slice(0, limits.sessions)
        .map((session) => [session.id, session]),
    ),
    workspaces: new Map(
      loaded.workspaces.items.map((workspace) => [
        workspace.id,
        workspaceEntry(workspace, loaded.members, loaded.projects),
      ]),
    ),
  };
};

const unreadable: Pages<Session> = { items: [], truncated: true };

/**
 * Reads every Project's Sessions within one shared budget. A Project whose
 * read fails leaves the copy partial instead of failing the whole load.
 */
const readAllSessions = (
  client: CockpitClient,
  projects: ReadonlyMap<string, IndexedProject>,
  limits: PortfolioLimits,
) =>
  Effect.flatMap(Ref.make(limits.sessions), (budget) =>
    Effect.forEach(
      [...projects.keys()],
      (projectId) =>
        Ref.get(budget).pipe(
          Effect.flatMap((left) =>
            left <= 0
              ? Effect.succeed(unreadable)
              : readSessions(client, projectId, left),
          ),
          Effect.tap((page) =>
            Ref.update(budget, (left) => left - page.items.length),
          ),
          Effect.catch(() => Effect.succeed(unreadable)),
        ),
      { concurrency: READ_CONCURRENCY },
    ),
  );

/**
 * Loads the bounded portfolio once: Workspaces, their Projects and every
 * Project's Sessions, with a fixed read concurrency. Live updates then
 * arrive through one change feed for the whole Node (see `cockpit.ts`),
 * never a stream or poll per Project.
 */
export const loadPortfolioIndex = (
  client: CockpitClient,
  nodeId: string,
  limits: PortfolioLimits = DEFAULT_PORTFOLIO_LIMITS,
): Effect.Effect<PortfolioIndex, CockpitError> =>
  Effect.gen(function* () {
    const workspaces = yield* readWorkspaces(client, limits.workspaces);
    const members = yield* readAllMembers(
      client,
      workspaces.items,
      limits.projects,
    );
    const grouped = groupProjects(members);
    const projects = firstProjects(grouped, limits.projects);
    const sessionPages = yield* readAllSessions(client, projects, limits);
    return assemble(nodeId, limits, {
      grouped,
      members,
      projects,
      sessionPages,
      workspaces,
    });
  });

const isNewer = (next: Session, known: Session | undefined): boolean =>
  known === undefined || BigInt(next.revision) > BigInt(known.revision);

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
