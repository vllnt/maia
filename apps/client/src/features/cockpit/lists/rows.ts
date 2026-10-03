import {
  type CockpitScope,
  type CockpitState,
  filterPortfolioRows,
  type OverviewRow,
  projectOverview,
  type SessionStatusInput,
} from "@maiaos/client-core/cockpit";
import type { ListQuery } from "@maiaos/client-core/navigation";

const scopeOf = (projectId?: string): CockpitScope =>
  projectId === undefined ? { kind: "all" } : { kind: "project", projectId };

/**
 * What one Session's status reads from: the Node's attention reason, its
 * state and its live runtime, as the lists read them.
 */
export const sessionStatusRow = (
  state: CockpitState,
  sessionId: string,
): SessionStatusInput | undefined => {
  const session = state.index.sessions.get(sessionId);
  if (session === undefined) return undefined;
  const attention = state.attention.find(
    (item) => item.sessionId === sessionId,
  );
  const runtime = state.runtimes.get(sessionId);
  return {
    ...(attention === undefined ? {} : { reason: attention.reason }),
    ...(runtime === undefined
      ? {}
      : { health: runtime.health, turnRunning: runtime.turn !== undefined }),
    state: session.state,
  };
};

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
 * Rows each overview group shows, in group order: every group with rows
 * keeps one, and the rest of the rows that fit (less one heading per group)
 * go to the earlier groups first, so what needs a person shows whole.
 */
export const previewRowsFor = (
  fit: number,
  totals: readonly number[],
): readonly number[] => {
  const shown = totals.filter((total) => total > 0).length;
  const spare = Math.max(0, fit - 2 * shown);
  return totals.reduce<{ readonly left: number; readonly rows: number[] }>(
    (plan, total) => {
      if (total === 0) return { ...plan, rows: [...plan.rows, 0] };
      const extra = Math.min(total - 1, plan.left);
      return { left: plan.left - extra, rows: [...plan.rows, 1 + extra] };
    },
    { left: spare, rows: [] },
  ).rows;
};
