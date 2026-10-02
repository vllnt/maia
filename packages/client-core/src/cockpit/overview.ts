import type {
  AttentionItem,
  AttentionReason,
  SessionRuntime,
} from "./attention.js";
import type { PortfolioIndex } from "./portfolio-index.js";
import {
  filterPortfolioRows,
  type PortfolioListState,
  type PortfolioRow,
  type SessionState,
} from "./portfolio-list.js";

/**
 * The cockpit overview's groups, in display order: what needs a person,
 * what is moving, and what rests.
 */
export type OverviewGroupId = "active" | "attention" | "settled";

export type OverviewRow = PortfolioRow & {
  /** Set in the attention group: why the Session needs a person. */
  readonly reason?: AttentionReason;
};

export type OverviewGroup = {
  readonly id: OverviewGroupId;
  /** The first rows of the group, in its own order. */
  readonly rows: readonly OverviewRow[];
  /** Every row the group holds, shown or not. */
  readonly total: number;
};

export type CockpitOverview = {
  readonly groups: readonly OverviewGroup[];
  /** Every Session the scope and text admit. */
  readonly total: number;
};

/**
 * The Session states each resting group lists. Attention states
 * (`waiting-approval`, `failed`, `interrupted`, `recovering`) and a stalled
 * runtime place a Session in the attention group instead.
 */
export const OVERVIEW_GROUP_STATES: Readonly<
  Record<Exclude<OverviewGroupId, "attention">, readonly SessionState[]>
> = {
  active: ["starting", "running", "stopping"],
  settled: ["idle", "stopped"],
};

/**
 * Rows each overview group shows before its "All" link; the link lists the
 * same group unbounded, so its rows always match the total.
 */
export const OVERVIEW_PREVIEW_ROWS = 5;

export type OverviewInput = {
  readonly attention: readonly AttentionItem[];
  readonly index: PortfolioIndex;
  readonly list: Pick<PortfolioListState, "scope" | "text">;
  readonly previewRows?: number;
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
};

const urgentRows = (
  rows: readonly PortfolioRow[],
  attention: readonly AttentionItem[],
): readonly OverviewRow[] => {
  const byId = new Map(rows.map((row) => [row.sessionId, row]));
  return attention.flatMap((item) => {
    const row = byId.get(item.sessionId);
    return row === undefined ? [] : [{ ...row, reason: item.reason }];
  });
};

const groupOf = (
  id: OverviewGroupId,
  members: readonly OverviewRow[],
  previewRows: number,
): OverviewGroup => ({
  id,
  rows: members.slice(0, previewRows),
  total: members.length,
});

/**
 * Groups the Sessions the scope and text admit into attention, active and
 * settled. The attention group keeps the urgency order the Node-derived
 * attention list already has; the others are newest change first.
 */
export const projectOverview = ({
  attention,
  index,
  list,
  previewRows = OVERVIEW_PREVIEW_ROWS,
  runtimes,
}: OverviewInput): CockpitOverview => {
  const rows = filterPortfolioRows(index, runtimes, { ...list, states: [] });
  const urgent = urgentRows(rows, attention);
  const flagged = new Set(urgent.map((row) => row.sessionId));
  const resting = (id: Exclude<OverviewGroupId, "attention">) =>
    groupOf(
      id,
      rows.filter(
        (row) =>
          !flagged.has(row.sessionId) &&
          OVERVIEW_GROUP_STATES[id].includes(row.state),
      ),
      previewRows,
    );
  return {
    groups: [
      groupOf("attention", urgent, previewRows),
      resting("active"),
      resting("settled"),
    ],
    total: rows.length,
  };
};
