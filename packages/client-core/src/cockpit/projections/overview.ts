import type { PortfolioIndex } from "../portfolio/index.js";
import {
  type AttentionItem,
  attentionLabel,
  type AttentionReason,
  type SessionRuntime,
} from "../portfolio/index.js";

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

const MOVING: ReadonlySet<SessionState> = new Set([
  "running",
  "starting",
  "stopping",
]);

/**
 * Whether a Session is doing work now: starting or stopping, or running
 * that is not idle. A running Session whose live runtime is idle with no
 * turn has finished its work and rests, as the Node's runtime says.
 */
export const isWorking = (
  row: Pick<PortfolioRow, "health" | "state" | "turnRunning">,
): boolean =>
  MOVING.has(row.state) &&
  !(row.state === "running" && row.health === "idle" && !row.turnRunning);

/** A Session state as a word: `waiting-approval` is "Needs approval". */
export const sessionStateLabel = (state: string): string =>
  state === "waiting-approval"
    ? "Needs approval"
    : `${state.charAt(0).toUpperCase()}${state.slice(1).replaceAll("-", " ")}`;

/** What a status reads from; runtime fields are absent when unobserved. */
export type SessionStatusInput = Pick<OverviewRow, "reason" | "state"> &
  Partial<Pick<PortfolioRow, "health" | "turnRunning">>;

/**
 * A running Session whose live runtime is idle with no turn: its work
 * finished, as the Node's runtime observation says.
 */
export const finishedTurn = (row: SessionStatusInput): boolean =>
  row.state === "running" && row.health === "idle" && row.turnRunning === false;

/**
 * The one word a Session's status reads everywhere: the Node's attention
 * reason, else its state, where a finished turn reads Idle.
 */
export const sessionStatusLabel = (row: SessionStatusInput): string => {
  if (row.reason !== undefined) return attentionLabel(row.reason);
  if (finishedTurn(row)) return "Idle";
  return sessionStateLabel(row.state);
};

/**
 * Which resting group a Session the Node does not flag belongs to: what is
 * working, else what rests (idle, stopped, finished or between states).
 */
const restingGroup = (
  row: PortfolioRow,
): Exclude<OverviewGroupId, "attention"> =>
  isWorking(row) ? "active" : "settled";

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
        (row) => !flagged.has(row.sessionId) && restingGroup(row) === id,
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
