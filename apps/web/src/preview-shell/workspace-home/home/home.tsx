"use client";

import { type PreviewData, waitingOf } from "../..";
import { AwayRecap, useArchiveSession } from "../../attention";
import { subjectOf } from "../../conversation";
import {
  conversationDataOf,
  pathOf,
  type PreviewStore,
  sessionRouteOf,
  usePreviewStore,
  useShellFailure,
  useShellStatus,
} from "../../frame";
import { ErrorPanel } from "../../frame-pages";
import {
  useAddress,
  useNavigate,
  useReplace,
  useSearchParameter,
} from "../../navigation";
import { PageNode } from "../../node-switch";
import { FilterBar, projectChoicesOf } from "../list";
import {
  applyFilters,
  FILTER_PARAMETERS,
  filtersOf,
  type HomeFilters,
  isFiltered,
  NO_FILTERS,
  onlyProjectOf,
  queryOf,
} from "../list";
import {
  GroupList,
  type GroupListProps,
  Heading,
  Note,
  SelectionBar,
} from "../list";
import {
  homeGroupsOf,
  type HomeRow,
  homeRowsOf,
  type HomeView,
  homeViewOf,
} from "../list";

import { retryPlanOf } from "./retry";
import { useListKeys } from "./use-keys";

const PAGE =
  "flex h-full min-h-0 min-w-0 flex-col bg-[oklch(var(--shell-canvas))] font-[family-name:var(--shell-font-sans)]";

/** The filters the address names, and the call that writes new ones into it in place. */
const useFilters = () => {
  const values = new Map<string, string | undefined>([
    [FILTER_PARAMETERS.mine, useSearchParameter(FILTER_PARAMETERS.mine)],
    [FILTER_PARAMETERS.project, useSearchParameter(FILTER_PARAMETERS.project)],
    [FILTER_PARAMETERS.status, useSearchParameter(FILTER_PARAMETERS.status)],
  ]);
  const [path = "", query = ""] = useAddress().split("?");
  const replace = useReplace();
  return {
    filters: filtersOf((name) => values.get(name)),
    handleFilters: (next: HomeFilters) => {
      replace(`${path}${queryOf(next, query)}`);
    },
  };
};

/** A Retry's resume needs no word of its own: the Session it opens shows where the resume left it. */
const leaveOutcome = () => {
  // The opened Session's state says it.
};

/** Each listed Session's address from Home, by id. */
const hrefsOf = (
  data: PreviewData,
  rows: readonly HomeRow[],
  workspaceId: string,
): ReadonlyMap<string, string> =>
  new Map(
    rows.flatMap(({ session: { id } }) => {
      const route = sessionRouteOf(
        data,
        { kind: "workspace", workspaceId },
        id,
      );
      return route === undefined ? [] : [[id, pathOf(route)] as const];
    }),
  );

/**
 * What Home does: open a Session; on a failed one, start it again when its
 * runtime failed (`session.resume`; a Session whose turn failed stays as
 * the Node holds it) and open it with a retry message in its composer for
 * the person to send; and start a New Session in the one Project the
 * filters keep, else ask which Project.
 */
const useHomeActions = (
  { control, data, drafts, openLauncher }: PreviewStore,
  {
    filters,
    hrefs,
    workspaceId,
  }: {
    readonly filters: HomeFilters;
    readonly hrefs: ReadonlyMap<string, string>;
    readonly workspaceId: string;
  },
) => {
  const navigate = useNavigate();
  const handleOpen = (id: string) => {
    const href = hrefs.get(id);
    if (href !== undefined) navigate(href);
  };
  return {
    handleNew: () => {
      const projectId = onlyProjectOf(filters);
      if (projectId === undefined) openLauncher("pick-project");
      else navigate(pathOf({ kind: "new-session", projectId, workspaceId }));
    },
    handleOpen,
    handleRetry: (row: HomeRow) => {
      const { id } = row.session;
      const key = subjectOf(conversationDataOf(data), {
        kind: "session",
        sessionId: id,
      })?.key;
      const { draft } = retryPlanOf(row);
      // A draft the person already wrote stays theirs.
      if (
        draft !== undefined &&
        key !== undefined &&
        drafts.read(key).trim() === ""
      )
        drafts.write(key, draft);
      control?.retry(
        { kind: "loose-session", sessionId: id, workspaceId },
        leaveOutcome,
      );
      handleOpen(id);
    },
    navigate,
  };
};

/** Why the list did not load, with Retry, from the frame's read (its `Fault` in words). */
const FailedRead = () => {
  const failure = useShellFailure();
  const { reload } = usePreviewStore();
  const handleRetry = failure?.retry ?? reload;
  return (
    <ErrorPanel
      line={failure?.text ?? "The Node did not answer."}
      onRetry={() => {
        handleRetry?.();
      }}
    />
  );
};

/** The heading, the filters and, while the person holds a selection, its actions. */
const HomeHeader = ({
  data,
  filters,
  onFilters: handleFilters,
  onNew: handleNew,
  picked,
  setSelected,
  total,
}: {
  readonly data: PreviewData;
  readonly filters: HomeFilters;
  readonly onFilters: (filters: HomeFilters) => void;
  readonly onNew: () => void;
  readonly picked: readonly HomeRow[];
  readonly setSelected: (selected: ReadonlySet<string>) => void;
  readonly total: number;
}) => {
  const archive = useArchiveSession();
  const handleClear = () => {
    setSelected(new Set());
  };
  return (
    <header className="flex shrink-0 flex-col gap-y-2 border-b border-[oklch(var(--shell-divider))] px-4 py-2.5 max-md:px-3">
      <Heading
        more={data.more?.sessions === true}
        needsYou={waitingOf(data).length}
        onNew={handleNew}
        total={total}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <PageNode />
        <FilterBar
          filters={filters}
          onChange={handleFilters}
          projects={projectChoicesOf(
            data.projects,
            (data.looseSessions ?? []).length > 0,
          )}
        />
        {picked.length === 0 ? null : (
          <SelectionBar
            count={picked.length}
            {...(archive === undefined
              ? {}
              : {
                  onArchive: () => {
                    picked.forEach(({ session }) => {
                      archive(session);
                    });
                    handleClear();
                  },
                })}
            onClear={handleClear}
          />
        )}
      </div>
    </header>
  );
};

/** The list, or in its place why the read failed, the empty Workspace, or a filter that keeps nothing. */
const HomeBody = ({
  filters,
  list,
  onFilters: handleFilters,
  view,
}: {
  readonly filters: HomeFilters;
  readonly list: GroupListProps;
  readonly onFilters: (filters: HomeFilters) => void;
  readonly view: HomeView;
}) => {
  switch (view) {
    case "failed":
      return <FailedRead />;
    case "empty":
      return (
        <Note>No Sessions in this Workspace yet. Press N to start one.</Note>
      );
    case "no-match":
      return (
        <Note>
          No Session matches these filters.{" "}
          {isFiltered(filters) ? (
            <button
              className="underline underline-offset-2"
              onClick={() => {
                handleFilters(NO_FILTERS);
              }}
              type="button"
            >
              Clear filters
            </button>
          ) : null}
        </Note>
      );
    case "list":
      return <GroupList {...list} />;
  }
};

/**
 * Workspace Home: every Session of every Project in the Workspace as one
 * list, in the groups Needs you, Running, Idle, Done and Failed. j and k
 * move, Enter opens, x selects, N or Mod+Enter starts a new Session; the
 * filters live in the address. A failed read says why, never "no Sessions".
 */
export const WorkspaceHome = ({
  workspaceId,
}: {
  readonly workspaceId: string;
}) => {
  const store = usePreviewStore();
  const { data } = store;
  const failed = useShellStatus() === "failed";
  const { filters, handleFilters } = useFilters();
  const rows = homeRowsOf(data);
  const hrefs = hrefsOf(data, rows, workspaceId);
  const { handleNew, handleOpen, handleRetry, navigate } = useHomeActions(
    store,
    {
      filters,
      hrefs,
      workspaceId,
    },
  );
  const groups = homeGroupsOf(
    applyFilters(rows, filters).filter(({ session }) => hrefs.has(session.id)),
  );
  const ordered = groups.flatMap((group) => group.rows);
  const keys = useListKeys(ordered, { onNew: handleNew, onOpen: handleOpen });
  return (
    <section aria-label="Workspace Home" className={PAGE}>
      <AwayRecap data={data} onOpen={navigate} workspaceId={workspaceId} />
      <HomeHeader
        data={data}
        filters={filters}
        onFilters={handleFilters}
        onNew={handleNew}
        picked={ordered.filter(({ session }) => keys.selected.has(session.id))}
        setSelected={keys.setSelected}
        total={rows.length}
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 max-md:px-1">
        <HomeBody
          filters={filters}
          list={{
            ...(keys.activeId === undefined ? {} : { activeId: keys.activeId }),
            groups,
            hrefs,
            links: keys.links,
            listRef: keys.list,
            onFocus: keys.setActiveId,
            onKeyDown: keys.handleKeyDown,
            onOpen: handleOpen,
            onRetry: handleRetry,
            selected: keys.selected,
          }}
          onFilters={handleFilters}
          view={homeViewOf({
            failed,
            listed: rows.length,
            shown: ordered.length,
          })}
        />
      </div>
    </section>
  );
};
