import type {
  AttentionReason,
  CockpitState,
  IndexedWorkspace,
  PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";

/** A Session as the index holds it. */
export type SidebarSession =
  PortfolioIndex["sessions"] extends ReadonlyMap<string, infer Session>
    ? Session
    : never;

type Session = SidebarSession;

/** Sessions a Project lists before its "N more Sessions" row. */
export const SIDEBAR_SESSION_CAP = 8;

/**
 * Workspaces the tree lists. A Node reads up to 1,000, and a row costs
 * about nine elements, so the rest stay behind search and the scope menu.
 */
export const SIDEBAR_WORKSPACE_CAP = 100;

/** A row of the tree, shaped for a tree view: `nodes` holds the children. */
export type SidebarNode = {
  readonly disabled?: boolean;
  readonly id: string;
  readonly label: string;
  readonly nodes?: readonly SidebarNode[];
};

/** What a row stands for, kept beside the tree so the rows stay plain data. */
export type SidebarEntry = {
  /** The Node's reason a Session needs a person. */
  readonly attention?: AttentionReason;
  /** The Sessions under a Workspace or Project that need a person. */
  readonly attentionCount?: number;
  readonly kind: "more" | "project" | "session" | "workspace";
  /** The Node that holds a Project, in a view over more than one. */
  readonly nodeName?: string;
  /** The Workspace, Project or Session to open; a "more" row opens its Project. */
  readonly targetId: string;
};

export type SidebarTree = {
  readonly entries: ReadonlyMap<string, SidebarEntry>;
  readonly nodes: readonly SidebarNode[];
  /** Says the Workspace rows hold part of the Node. */
  readonly note?: string;
};

/** Where the current page sits in the tree. */
export type SidebarTarget = {
  readonly id: string;
  readonly kind: "project" | "session" | "workspace";
};

/** What the tree needs besides the index. */
export type SidebarView = {
  /** A Session's executor in its product name, as the lists name it. */
  readonly executorName: (kind?: string) => string;
  /** The page open now; its row shows even past a cap. */
  readonly target?: SidebarTarget;
};

type Named = { readonly id: string; readonly name: string };

/** What the row builders read: the index and the view over it. */
type Source = {
  readonly index: PortfolioIndex;
  readonly view: SidebarView;
};

/** A row with the entries of itself and the rows below it. */
type Row = {
  readonly attentionCount: number;
  readonly entries: readonly (readonly [string, SidebarEntry])[];
  readonly node: SidebarNode;
};

/** The ID of a row; one Workspace, Project or Session has one row. */
export const sidebarId = (kind: SidebarEntry["kind"], id: string): string =>
  `${kind}:${id}`;

const byName = (left: Named, right: Named): number =>
  left.name.localeCompare(right.name) || left.id.localeCompare(right.id);

/** Orders text by its characters; ISO timestamps sort by time this way. */
const compareText = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

/** Newest change first, as the lists order Sessions. */
const byActivity = (left: Session, right: Session): number =>
  compareText(right.updatedAt, left.updatedAt) ||
  compareText(left.id, right.id);

const sessionLabel = (
  { executorName }: SidebarView,
  { executor, id, title }: Session,
): string => title ?? `${executorName(executor?.kind)} …${id.slice(-4)}`;

const capNote = (total: number, appended: boolean): string | undefined =>
  total > SIDEBAR_WORKSPACE_CAP
    ? `Showing the first ${String(SIDEBAR_WORKSPACE_CAP)} of ${total.toLocaleString("en-US")} Workspaces${appended ? " and the open one" : ""}. Search to open the rest.`
    : undefined;

const disabledIf = (disabled: boolean) => (disabled ? { disabled } : {});

const nodeNameIf = (nodeName?: string) =>
  nodeName === undefined ? {} : { nodeName };

const countIf = (attentionCount: number) =>
  attentionCount === 0 ? {} : { attentionCount };

const nodesIf = (rows: readonly Row[]) =>
  rows.length === 0 ? {} : { nodes: rows.map(({ node }) => node) };

const sessionRow = ({ index, view }: Source, session: Session): Row => {
  const id = sidebarId("session", session.id);
  const attention = index.attention.get(session.id);
  return {
    attentionCount: 0,
    entries: [
      [
        id,
        {
          ...(attention === undefined ? {} : { attention }),
          kind: "session",
          targetId: session.id,
        },
      ],
    ],
    node: {
      ...disabledIf(index.shared?.sessions.has(session.id) === true),
      id,
      label: sessionLabel(view, session),
    },
  };
};

const moreRow = (
  index: PortfolioIndex,
  projectId: string,
  hidden: number,
): Row => {
  const id = sidebarId("more", projectId);
  return {
    attentionCount: 0,
    entries: [[id, { kind: "more", targetId: projectId }]],
    node: {
      ...disabledIf(index.shared?.projects.has(projectId) === true),
      id,
      label: `${String(hidden)} more ${hidden === 1 ? "Session" : "Sessions"}`,
    },
  };
};

/**
 * The newest Sessions of a Project, then the one open now when it ranks
 * past the cap, then a row for the rest.
 */
const projectChildren = (
  source: Source,
  projectId: string,
  sessions: readonly Session[],
): readonly Row[] => {
  const { index, view } = source;
  const open =
    view.target?.kind === "session"
      ? sessions
          .slice(SIDEBAR_SESSION_CAP)
          .find(({ id }) => id === view.target?.id)
      : undefined;
  const shown = [
    ...sessions.slice(0, SIDEBAR_SESSION_CAP),
    ...(open === undefined ? [] : [open]),
  ];
  const hidden = sessions.length - shown.length;
  return [
    ...shown.map((session) => sessionRow(source, session)),
    ...(hidden > 0 ? [moreRow(index, projectId, hidden)] : []),
  ];
};

const projectEntry = (
  index: PortfolioIndex,
  projectId: string,
  attentionCount: number,
): SidebarEntry => ({
  kind: "project",
  ...countIf(attentionCount),
  ...nodeNameIf(index.projectNodes?.get(projectId)?.hostLabel),
  targetId: projectId,
});

const projectRow = (
  source: Source,
  { id: projectId, name }: Named,
  sessions: readonly Session[],
): Row => {
  const { index } = source;
  const id = sidebarId("project", projectId);
  const children = projectChildren(source, projectId, sessions);
  const attentionCount = sessions.filter(({ id: sessionId }) =>
    index.attention.has(sessionId),
  ).length;
  return {
    attentionCount,
    entries: [
      [id, projectEntry(index, projectId, attentionCount)],
      ...children.flatMap(({ entries }) => entries),
    ],
    node: {
      ...disabledIf(index.shared?.projects.has(projectId) === true),
      id,
      label: name,
      ...nodesIf(children),
    },
  };
};

const workspaceRow = (
  { id: workspaceId, name }: Named,
  projects: readonly Row[],
): Row => {
  const id = sidebarId("workspace", workspaceId);
  const attentionCount = projects.reduce(
    (sum, project) => sum + project.attentionCount,
    0,
  );
  return {
    attentionCount,
    entries: [
      [
        id,
        {
          kind: "workspace",
          ...countIf(attentionCount),
          targetId: workspaceId,
        },
      ],
      ...projects.flatMap(({ entries }) => entries),
    ],
    node: { id, label: name, ...nodesIf(projects) },
  };
};

/** Each Project's Sessions, newest change first. */
const sessionsByProject = (
  index: PortfolioIndex,
): ReadonlyMap<string, readonly Session[]> => {
  const grouped = new Map<string, Session[]>();
  [...index.sessions.values()].toSorted(byActivity).forEach((session) => {
    const group = grouped.get(session.projectId) ?? [];
    group.push(session);
    grouped.set(session.projectId, group);
  });
  return grouped;
};

/** The Workspace a Project shows under: the first by name that lists it. */
const ownersOf = (
  workspaces: readonly IndexedWorkspace[],
): ReadonlyMap<string, string> =>
  new Map(
    workspaces
      .toReversed()
      .flatMap(({ id, projectIds }) =>
        projectIds.map((projectId) => [projectId, id] as const),
      ),
  );

const workspaceIdOf = (
  index: PortfolioIndex,
  owners: ReadonlyMap<string, string>,
  { id, kind }: SidebarTarget,
): string | undefined => {
  if (kind === "workspace") return id;
  const projectId = kind === "session" ? index.sessions.get(id)?.projectId : id;
  return projectId === undefined ? undefined : owners.get(projectId);
};

/** The Workspace the open page sits in, when the index lists it. */
const openWorkspace = (
  index: PortfolioIndex,
  owners: ReadonlyMap<string, string>,
  target?: SidebarTarget,
): IndexedWorkspace | undefined => {
  const id =
    target === undefined ? undefined : workspaceIdOf(index, owners, target);
  return id === undefined ? undefined : index.workspaces.get(id);
};

/** The Projects a Workspace shows, by name; a Project listed twice shows once. */
const projectsUnder = (
  index: PortfolioIndex,
  workspace: IndexedWorkspace,
  owners: ReadonlyMap<string, string>,
): readonly Named[] =>
  workspace.projectIds
    .filter((projectId) => owners.get(projectId) === workspace.id)
    .flatMap((projectId) => index.projects.get(projectId) ?? [])
    .toSorted(byName);

/**
 * The Workspace > Project > Session tree a sidebar shows, from the index the
 * cockpit already holds. Workspaces and Projects follow their names, Sessions
 * their latest change; a Project lists its newest Sessions and a "N more
 * Sessions" row for the rest. Attention rolls up to each Project and
 * Workspace, so a collapsed row still tells a person to look. The row of a
 * Project or Session that two Nodes hold carries `disabled`: it shows, but no
 * action may target it. A Project that two Workspaces list shows under the
 * first by name. The page open now always has its row: its Workspace follows
 * the capped list and its Session follows the Project's newest.
 */
export const projectSidebarTree = (
  index: PortfolioIndex,
  view: SidebarView,
): SidebarTree => {
  const source = { index, view };
  const sessions = sessionsByProject(index);
  const workspaces = [...index.workspaces.values()].toSorted(byName);
  const owners = ownersOf(workspaces);
  const listed = workspaces.slice(0, SIDEBAR_WORKSPACE_CAP);
  const open = openWorkspace(index, owners, view.target);
  const appended =
    open === undefined || listed.some(({ id }) => id === open.id)
      ? undefined
      : open;
  const rows = [...listed, ...(appended === undefined ? [] : [appended])].map(
    (workspace) =>
      workspaceRow(
        workspace,
        projectsUnder(index, workspace, owners).map((project) =>
          projectRow(source, project, sessions.get(project.id) ?? []),
        ),
      ),
  );
  const note = capNote(workspaces.length, appended !== undefined);
  return {
    entries: new Map(rows.flatMap(({ entries }) => entries)),
    nodes: rows.map(({ node }) => node),
    ...(note === undefined ? {} : { note }),
  };
};

/** The page a row opens; a "N more Sessions" row opens its Project. */
export const sidebarRoute = ({ kind, targetId }: SidebarEntry): AppRoute => {
  switch (kind) {
    case "more":
    case "project":
      return { name: "project", projectId: targetId };
    case "session":
      return { name: "session", sessionId: targetId };
    case "workspace":
      return { name: "workspace", workspaceId: targetId };
  }
};

const SEGMENT_KINDS: ReadonlyMap<string, SidebarTarget["kind"]> = new Map([
  ["p", "project"],
  ["s", "session"],
  ["w", "workspace"],
]);

/** The row a URL stands on: its first segment (`w`, `p` or `s`) and its ID. */
export const sidebarTargetOf = (
  segment?: string,
  id?: string,
): SidebarTarget | undefined => {
  const kind = segment === undefined ? undefined : SEGMENT_KINDS.get(segment);
  return kind === undefined || id === undefined ? undefined : { id, kind };
};

export type SidebarSelection = {
  /** The rows to open so the selection shows, outermost first. */
  readonly expandedIds: readonly string[];
  /** The row of the target, absent when the tree does not list it. */
  readonly selectedId?: string;
};

/** The open rows plus `ids`; the same array when `ids` add nothing. */
export const expandedWith = (
  open: readonly string[],
  ids: readonly string[],
): readonly string[] => {
  const added = ids.filter((id) => !open.includes(id));
  return added.length === 0 ? open : [...open, ...added];
};

const pathTo = (
  nodes: readonly SidebarNode[],
  id: string,
): readonly SidebarNode[] | undefined => {
  const [path] = nodes.flatMap((node) => {
    if (node.id === id) return [[node]];
    const below = pathTo(node.nodes ?? [], id);
    return below === undefined ? [] : [[node, ...below]];
  });
  return path;
};

/** The rows of a path that hold other rows: the ones to open. */
const openedBy = (path: readonly SidebarNode[]): readonly string[] =>
  path.filter(({ nodes }) => nodes !== undefined).map(({ id }) => id);

/**
 * The row a page selects and the rows to open so it shows: those above it
 * and, when it holds other rows, itself. The sidebar outlives page changes,
 * so a click, a deep link or the back button shows its place from the URL.
 */
export const sidebarSelection = (
  tree: SidebarTree,
  target: SidebarTarget,
): SidebarSelection => {
  const selectedId = sidebarId(target.kind, target.id);
  const path = pathTo(tree.nodes, selectedId);
  return path === undefined
    ? { expandedIds: [] }
    : { expandedIds: openedBy(path), selectedId };
};

/**
 * What the column says while it has no rows, by the cockpit's status: the
 * cockpit starts loading with an empty index, so a ready one alone is empty.
 * A failed read says nothing; the page beside the column owns the retry.
 */
export const emptyCue = (
  status: CockpitState["status"],
): string | undefined => {
  if (status === "loading") return "Loading Workspaces…";
  return status === "ready" ? "No Workspaces yet." : undefined;
};
