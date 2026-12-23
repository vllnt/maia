import type { Session } from "@maiaos/sdk";

import type { SessionRuntime } from "../portfolio/index.js";
import type { PortfolioIndex } from "../portfolio/index.js";

export type SessionState = Session["state"];

/** The scope a person narrowed the cockpit to; browsing grants nothing. */
export type CockpitScope =
  | { readonly kind: "all" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string };

export type PortfolioListState = {
  readonly page: number;
  readonly scope: CockpitScope;
  readonly states: readonly SessionState[];
  readonly text: string;
};

export type PortfolioListAction =
  | { readonly page: number; readonly type: "page" }
  | { readonly scope: CockpitScope; readonly type: "scope" }
  | { readonly state: SessionState; readonly type: "toggle-state" }
  | { readonly text: string; readonly type: "text" };

export type PortfolioRow = {
  readonly executor?: string;
  readonly health?: SessionRuntime["health"];
  /** The Session's Node, named in a view over more than one Node. */
  readonly node?: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly sessionId: string;
  readonly state: SessionState;
  /** The Session's title, when it has one; rows may show it. */
  readonly title?: string;
  readonly turnRunning: boolean;
  readonly updatedAt: string;
  readonly workspaceNames: readonly string[];
};

export type PortfolioListPage = {
  readonly page: number;
  readonly pageCount: number;
  readonly rows: readonly PortfolioRow[];
  readonly total: number;
};

export const PORTFOLIO_LIST_PAGE_SIZE = 50;

export const initialPortfolioList: PortfolioListState = {
  page: 0,
  scope: { kind: "all" },
  states: [],
  text: "",
};

/** Any filter change returns to the first page. */
export const reducePortfolioList = (
  state: PortfolioListState,
  action: PortfolioListAction,
): PortfolioListState => {
  switch (action.type) {
    case "page":
      return { ...state, page: Math.max(0, action.page) };
    case "scope":
      return { ...state, page: 0, scope: action.scope };
    case "text":
      return { ...state, page: 0, text: action.text };
    case "toggle-state":
      return {
        ...state,
        page: 0,
        states: state.states.includes(action.state)
          ? state.states.filter((value) => value !== action.state)
          : [...state.states, action.state],
      };
  }
};

/** The Project IDs a scope admits; `undefined` admits every Project. */
export const scopeProjects = (
  index: PortfolioIndex,
  scope: CockpitScope,
): ReadonlySet<string> | undefined => {
  if (scope.kind === "all") return undefined;
  if (scope.kind === "project") return new Set([scope.projectId]);
  return new Set(index.workspaces.get(scope.workspaceId)?.projectIds ?? []);
};

/**
 * What a Session's live runtime adds to its status: its health, and
 * whether a turn is running. Every list, count and status reads it here.
 */
export const runtimeStatus = (
  runtime?: SessionRuntime,
): Pick<PortfolioRow, "health" | "turnRunning"> => ({
  ...(runtime === undefined ? {} : { health: runtime.health }),
  turnRunning: runtime?.turn !== undefined,
});

export const describeRow = (
  index: PortfolioIndex,
  runtimes: ReadonlyMap<string, SessionRuntime>,
  session: Session,
): PortfolioRow => {
  const project = index.projects.get(session.projectId);
  const runtime = runtimes.get(session.id);
  const node = index.sessionNodes?.get(session.id);
  return {
    ...(session.executor === undefined
      ? {}
      : { executor: session.executor.kind }),
    ...runtimeStatus(runtime),
    ...(node === undefined ? {} : { node: node.hostLabel }),
    projectId: session.projectId,
    projectName: project?.name ?? session.projectId,
    sessionId: session.id,
    state: session.state,
    ...(session.title === undefined ? {} : { title: session.title }),
    updatedAt: session.updatedAt,
    workspaceNames: (project?.workspaceIds ?? []).map(
      (id) => index.workspaces.get(id)?.name ?? id,
    ),
  };
};

const matchesText = (row: PortfolioRow, text: string): boolean =>
  text === "" ||
  [
    row.sessionId,
    row.title ?? "",
    row.projectName,
    row.state,
    row.executor ?? "",
    row.node ?? "",
    ...row.workspaceNames,
  ]
    .join(" ")
    .toLowerCase()
    .includes(text);

/**
 * Every row the scope, states and text admit, newest change first. Filtering
 * reads the index the cockpit already holds, so typing sends no request.
 */
export const filterPortfolioRows = (
  index: PortfolioIndex,
  runtimes: ReadonlyMap<string, SessionRuntime>,
  state: Omit<PortfolioListState, "page">,
): readonly PortfolioRow[] => {
  const projects = scopeProjects(index, state.scope);
  const text = state.text.trim().toLowerCase();
  return [...index.sessions.values()]
    .filter(
      (session) =>
        (projects === undefined || projects.has(session.projectId)) &&
        (state.states.length === 0 || state.states.includes(session.state)),
    )
    .map((session) => describeRow(index, runtimes, session))
    .filter((row) => matchesText(row, text))
    .toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.sessionId.localeCompare(right.sessionId),
    );
};

/** One page of the filtered list, newest change first. */
export const projectPortfolioList = (
  index: PortfolioIndex,
  runtimes: ReadonlyMap<string, SessionRuntime>,
  state: PortfolioListState & { readonly pageSize?: number },
): PortfolioListPage => {
  const pageSize = state.pageSize ?? PORTFOLIO_LIST_PAGE_SIZE;
  const rows = filterPortfolioRows(index, runtimes, state);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(state.page, pageCount - 1);
  return {
    page,
    pageCount,
    rows: rows.slice(page * pageSize, (page + 1) * pageSize),
    total: rows.length,
  };
};
