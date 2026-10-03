import { Option } from "effect";

/**
 * Every place the client can show, named the way the URL names it. The URL
 * alone records where a person is: back, forward and deep links replay it,
 * and nothing here grants or changes Node state.
 */
export type AppRoute =
  | { readonly name: "attention" }
  | { readonly name: "home" }
  | { readonly name: "nodes" }
  | { readonly name: "project"; readonly projectId: string }
  | { readonly name: "session"; readonly sessionId: string }
  | { readonly name: "sessions" }
  | { readonly name: "settings"; readonly section?: SettingsSection }
  | { readonly name: "start" }
  | { readonly name: "voice" }
  | { readonly name: "workspace"; readonly workspaceId: string };

/** The Settings sections, each its own place: `/settings?section=`. */
export type SettingsSection = "keyboard" | "node" | "voice";

/**
 * The state filter a list offers, in people's terms: what needs a person,
 * what is moving, and what rests. It matches the overview's groups.
 */
export type ListFilter = "active" | "attention" | "settled";

export const LIST_FILTERS: readonly ListFilter[] = [
  "attention",
  "active",
  "settled",
];

/** Search text, state filter and one-based page, from `?q=&state=&page=`. */
export type ListQuery = {
  readonly page: number;
  readonly q: string;
  readonly state?: ListFilter;
};

/** Longest search text the URL keeps; the rest of a longer input drops. */
export const MAX_QUERY_TEXT = 200;

type RouteParameters = Readonly<
  Record<string, readonly string[] | string | undefined>
>;

const first = (value: RouteParameters[string]): string | undefined =>
  typeof value === "string" ? value : value?.[0];

const FILTERS: ReadonlySet<string> = new Set(LIST_FILTERS);

const filterOf = (value?: string): ListFilter | undefined =>
  LIST_FILTERS.find((filter) => filter === value && FILTERS.has(value));

/** Reads list state from route parameters; anything unknown falls back. */
export const parseListQuery = (parameters: RouteParameters): ListQuery => {
  const state = filterOf(first(parameters.state));
  const page = Number.parseInt(first(parameters.page) ?? "", 10);
  return {
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    q: (first(parameters.q) ?? "").slice(0, MAX_QUERY_TEXT),
    ...(state === undefined ? {} : { state }),
  };
};

/**
 * The parameters that encode a list state, defaults left out so every state
 * has one canonical URL: `{ page: 1, q: "" }` is no parameter at all.
 */
export const listQueryParameters = (
  query: Partial<ListQuery>,
): Readonly<Record<string, string>> => ({
  ...(query.q === undefined || query.q.trim() === ""
    ? {}
    : { q: query.q.slice(0, MAX_QUERY_TEXT) }),
  ...(query.state === undefined ? {} : { state: query.state }),
  ...(query.page === undefined || query.page <= 1
    ? {}
    : { page: String(Math.floor(query.page)) }),
});

/** A change to a list: new search text, a filter (`all` clears it) or a page. */
export type ListChange =
  | { readonly page: number }
  | { readonly q: string }
  | { readonly state: "all" | ListFilter };

/** A changed search or filter starts at page one; paging keeps the rest. */
export const updateListQuery = (
  query: ListQuery,
  change: ListChange,
): ListQuery => {
  const { q, state } = query;
  if ("page" in change) return { ...query, page: change.page };
  if ("q" in change)
    return change.q === q ? query : { ...query, page: 1, q: change.q };
  const next = change.state === "all" ? undefined : change.state;
  if (next === state) return query;
  return next === undefined ? { page: 1, q } : { page: 1, q, state: next };
};

/** What a route's parent needs to know about the portfolio. */
export type RouteContext = {
  /** The Project that holds a Session, if the portfolio knows it. */
  readonly projectOf: (sessionId: string) => Option.Option<string>;
  /** The Workspaces that hold a Project; one means a clear parent. */
  readonly workspacesOf: (projectId: string) => readonly string[];
};

/**
 * Where the header's back arrow leads when there is no history to return
 * to: a Session's Project, a Project's single Workspace, a Settings
 * section's list, else Home.
 */
export const parentRoute = (
  route: AppRoute,
  context: RouteContext,
): AppRoute => {
  if (route.name === "session")
    return Option.match(context.projectOf(route.sessionId), {
      onNone: (): AppRoute => ({ name: "home" }),
      onSome: (projectId): AppRoute => ({ name: "project", projectId }),
    });
  if (route.name === "settings" && route.section !== undefined)
    return { name: "settings" };
  if (route.name === "project") {
    const [workspaceId, ...others] = context.workspacesOf(route.projectId);
    return workspaceId === undefined || others.length > 0
      ? { name: "home" }
      : { name: "workspace", workspaceId };
  }
  return { name: "home" };
};

const segment = (id: string): string => encodeURIComponent(id);

const pathOf = (route: AppRoute): string => {
  switch (route.name) {
    case "home":
      return "/";
    case "project":
      return `/p/${segment(route.projectId)}`;
    case "session":
      return `/s/${segment(route.sessionId)}`;
    case "workspace":
      return `/w/${segment(route.workspaceId)}`;
    case "attention":
    case "nodes":
    case "sessions":
    case "settings":
    case "start":
    case "voice":
      return `/${route.name}`;
  }
};

/** The canonical path of a route, with its list query when it has one. */
export const routePath = (
  route: AppRoute,
  query: Partial<ListQuery> = {},
): string => {
  const search = new URLSearchParams({
    ...(route.name === "settings" && route.section !== undefined
      ? { section: route.section }
      : {}),
    ...listQueryParameters(query),
  }).toString();
  return search === "" ? pathOf(route) : `${pathOf(route)}?${search}`;
};
