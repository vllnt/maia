import { orderExecutionWorkspaces } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { readNode } from "../../connection";
import type {
  GithubAccessAnswer,
  GithubItem,
  GithubList,
  GithubQuery,
} from "../../preview-shell/project-github";

/** Rows per page: a screenful, well under the 50 the Node allows. */
export const PAGE_SIZE = 30;

/** The answer's freshness and access, without the fields the Node repeats from the request. */
const answerOf = ({
  access,
  observedAt,
  refreshError,
  refreshing,
}: GithubAccessAnswer): GithubAccessAnswer => ({
  access,
  observedAt,
  ...(refreshError === undefined ? {} : { refreshError }),
  refreshing,
});

/** One page of a Project's Workspaces: its own checkout comes first, as the Node adds it when it registers the Project. */
const WORKSPACE_PAGE = 100;

/**
 * The Workspace whose repository a Project's GitHub tab reads: its main
 * checkout, else its first ready Workspace, the one a new Session starts in
 * (`workspace.list`). None when the Project has no ready Workspace.
 */
export const readProjectWorkspace = (projectId: string) =>
  readNode((client, options) =>
    client.listWorkspaces({ limit: WORKSPACE_PAGE, projectId }, options),
  ).pipe(Effect.map(({ items }) => orderExecutionWorkspaces(items)[0]?.id));

/** `refresh: true` on request; without it the Node answers from its cache. */
const refreshOf = (refresh: boolean | undefined) =>
  refresh === true ? { refresh } : {};

/**
 * Whether Maia may read the Workspace's repository
 * (`workspace.code-host.access.show`). `refresh` makes the Node read GitHub
 * now instead of answering from its cache.
 */
export const readGithubAccess = (workspaceId: string, refresh?: boolean) =>
  readNode((client, options) =>
    client.call(
      "workspace.code-host.access.show",
      { workspaceId, ...refreshOf(refresh) },
      options,
    ),
  ).pipe(Effect.map(answerOf));

/** The filter parameters of a list: `mine` and `draft` appear when they filter. */
const filtersOf = ({
  draft,
  mine,
  state,
}: GithubQuery): {
  readonly draft?: boolean;
  readonly mine?: true;
  readonly state: GithubQuery["state"];
} => ({
  ...(mine ? { mine } : {}),
  state,
  ...(draft === "any" ? {} : { draft: draft === "draft" }),
});

type ListOptions = {
  /** The cursor the previous page named. */
  readonly afterCursor?: string;
  readonly refresh?: boolean;
};

/** A page as the view holds it: the freshness and access, the items and the next cursor. */
const listOf = ({
  items,
  nextCursor,
  ...rest
}: GithubAccessAnswer & {
  readonly items: readonly GithubItem[];
  readonly nextCursor?: string;
}): GithubList => ({
  ...answerOf(rest),
  items,
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

/**
 * One page of the repository's pull requests
 * (`workspace.code-host.pull-requests.list`) or issues
 * (`workspace.code-host.issues.list`), the last updated first.
 */
export const readGithubList = (
  workspaceId: string,
  query: GithubQuery,
  { afterCursor, refresh }: ListOptions = {},
) => {
  const paging = {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: PAGE_SIZE,
    ...refreshOf(refresh),
    workspaceId,
  };
  const { draft, ...filters } = filtersOf(query);
  return query.kind === "issues"
    ? readNode((client, options) =>
        client.call(
          "workspace.code-host.issues.list",
          { ...paging, ...filters },
          options,
        ),
      ).pipe(Effect.map(listOf))
    : readNode((client, options) =>
        client.call(
          "workspace.code-host.pull-requests.list",
          { ...paging, ...filters, ...(draft === undefined ? {} : { draft }) },
          options,
        ),
      ).pipe(Effect.map(listOf));
};

/**
 * A read that asks the host now once, when `forced` says so: a person's
 * Refresh forces the next read alone, so the polls and retries after it
 * answer from the Node's cache again.
 */
export const refreshable = <TValue, TFault, TContext>(
  forced: Ref.Ref<boolean>,
  read: (refresh: boolean) => Effect.Effect<TValue, TFault, TContext>,
) => Effect.flatMap(Ref.getAndSet(forced, false), read);
