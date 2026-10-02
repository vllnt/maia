import {
  type CockpitScope,
  type CockpitState,
  filterPortfolioRows,
  type OverviewRow,
  projectOverview,
} from "@maiaos/client-core/cockpit";
import type { ListQuery } from "@maiaos/client-core/navigation";

const scopeOf = (projectId?: string): CockpitScope =>
  projectId === undefined ? { kind: "all" } : { kind: "project", projectId };

/** Every Session grouped by attention, the whole of each group. */
export const groupedRows = (
  state: CockpitState,
  text: string,
  projectId?: string,
) =>
  projectOverview({
    attention: state.attention,
    index: state.index,
    list: { scope: scopeOf(projectId), text },
    previewRows: Number.POSITIVE_INFINITY,
    runtimes: state.runtimes,
  });

/**
 * The rows a filtered list shows: one overview group whole, or every
 * Session the search admits, newest change first.
 */
export const filteredRows = (
  state: CockpitState,
  query: Pick<ListQuery, "q" | "state">,
  projectId?: string,
): readonly OverviewRow[] => {
  if (query.state === undefined)
    return filterPortfolioRows(state.index, state.runtimes, {
      scope: scopeOf(projectId),
      states: [],
      text: query.q,
    });
  return (
    groupedRows(state, query.q, projectId).groups.find(
      (group) => group.id === query.state,
    )?.rows ?? []
  );
};

/**
 * Rows each overview group shows: the rows that fit, shared by the groups
 * that have any, with one row's height kept for each group's heading.
 */
export const previewRowsFor = (fit: number, groups: number): number =>
  groups === 0 ? 1 : Math.max(1, Math.floor((fit - groups) / groups));
