import type { ExecutorKind, SessionGroup, SessionRow } from "../..";
import type { ReviewLane } from "../../review";

/** How the panel sorts its Sessions into sections. */
export type GroupBy = "agent" | "branch" | "machine" | "status";

/** The lane a Session's pull request puts it in; undefined keeps it in its status group. */
export type LaneOf = (sessionId: string) => ReviewLane | undefined;

/** What the person chose in the panel's menu; it reshapes the list and never changes the data. */
export type PanelView = {
  /** One short line per row: no status line, no question. */
  readonly compact: boolean;
  /** Keep one executor's Sessions; `all` keeps every executor. */
  readonly executor: "all" | ExecutorKind;
  readonly groupBy: GroupBy;
  /** Keep the Sessions that wait on the person (needs you, failed) and drop the rest. */
  readonly needsYou: boolean;
  /** Keep the Sessions the person snoozed and drop the rest. */
  readonly snoozed: boolean;
};

/** One section as the panel draws it: a status group or the Sessions of one Agent. */
export type PanelGroup = {
  readonly id: string;
  /** The heading; the panel sets it in capitals. */
  readonly label: string;
  /** The heading is a name to keep as written (a branch): monospace, never in capitals. */
  readonly mono?: true;
  readonly sessions: readonly SessionRow[];
  /** The heading takes the needs-you colour: the section holds what waits on the person. */
  readonly urgent: boolean;
};

/** An executor the filter offers: its kind and the friendly name the frame knows. */
export type PanelExecutor = {
  readonly kind: ExecutorKind;
  readonly label: string;
};

/** The route of a Session by its id; `undefined` when the Session has none, and its row stays a button. */
export type SessionHrefOf = (id: string) => string | undefined;

export const DEFAULT_VIEW: PanelView = {
  compact: false,
  executor: "all",
  groupBy: "status",
  needsYou: false,
  snoozed: false,
};

const NEEDS_YOU_GROUP = "needs-you";
const SNOOZED_GROUP = "snoozed";

/** Whether a filter hides Sessions (group and compact choices reshape the list but hide nothing). */
export const isFiltered = (view: PanelView): boolean =>
  view.needsYou || view.snoozed || view.executor !== "all";

/** The view with every filter off, its grouping and row size kept. */
export const unfiltered = (view: PanelView): PanelView => ({
  ...view,
  executor: "all",
  needsYou: false,
  snoozed: false,
});

/** The groups the list draws folded: the ones the person folded, but SNOOZED while the Snoozed filter asks for it. */
export const foldedOf = (
  collapsed: ReadonlySet<string>,
  view: PanelView,
): ReadonlySet<string> =>
  view.snoozed
    ? new Set([...collapsed].filter((id) => id !== SNOOZED_GROUP))
    : collapsed;

/** Whether the view differs from the one the panel opens with. */
export const isChanged = (view: PanelView): boolean =>
  view.compact || view.groupBy !== DEFAULT_VIEW.groupBy || isFiltered(view);

/** The count of Sessions that wait on the person: the size of the NEEDS YOU group. */
export const needsYouCountOf = (groups: readonly SessionGroup[]): number =>
  groups.find(({ id }) => id === NEEDS_YOU_GROUP)?.sessions.length ?? 0;

/**
 * The protocol executor id each neutral kind stands for, read from the rows
 * that carry one (the first wins), so the filter can draw the same logo as
 * the rows. A kind no row names is absent and gets the neutral glyph.
 */
export const executorIdsOf = (
  groups: readonly SessionGroup[],
): ReadonlyMap<ExecutorKind, string> =>
  new Map(
    groups
      .flatMap(({ sessions }) => sessions)
      .flatMap(({ executor, executorId }) =>
        executorId === undefined ? [] : [[executor, executorId] as const],
      )
      .reverse(),
  );

/** The groups the filters keep: a group left empty goes. */
const keptBy = (
  groups: readonly SessionGroup[],
  view: PanelView,
): readonly SessionGroup[] =>
  groups
    .filter(({ id }) => !view.needsYou || id === NEEDS_YOU_GROUP)
    .filter(({ id }) => !view.snoozed || id === SNOOZED_GROUP)
    .map((group) => ({
      ...group,
      sessions:
        view.executor === "all"
          ? group.sessions
          : group.sessions.filter(({ executor }) => executor === view.executor),
    }))
    .filter(({ sessions }) => sessions.length > 0);

/** A section's identity: the id and the name its heading shows. */
type Section = { readonly id: string; readonly name: string };

/** The section for Sessions no Agent started. */
const NO_AGENT: Section = { id: "no-agent", name: "No Agent" };

/** The section for Sessions whose data names no machine. */
const NO_MACHINE: Section = { id: "no-machine", name: "No machine" };

/** One section per key in order of first appearance, then `rest` for the Sessions with none. */
const bySection = (
  sessions: readonly SessionRow[],
  sectionOf: (session: SessionRow) => Section | undefined,
  rest: Section,
): readonly PanelGroup[] => {
  const named = new Map(
    sessions.flatMap((session) => {
      const section = sectionOf(session);
      return section === undefined ? [] : [[section.id, section] as const];
    }),
  );
  return [...named.values(), rest]
    .map(({ id, name }) => ({
      id,
      label: name,
      sessions: sessions.filter(
        (session) => (sectionOf(session)?.id ?? rest.id) === id,
      ),
      urgent: false,
    }))
    .filter(({ sessions: own }) => own.length > 0);
};

/** The section for Sessions without a worktree of their own. */
const NO_BRANCH: Section = { id: "no-branch", name: "No branch" };

/** One section per worktree branch in order of first appearance, then the Sessions without one. */
export const byBranch = (
  sessions: readonly SessionRow[],
): readonly PanelGroup[] =>
  bySection(
    sessions,
    ({ branch }) =>
      branch === undefined
        ? undefined
        : { id: `branch:${branch}`, name: branch },
    NO_BRANCH,
  ).map((group) =>
    group.id === NO_BRANCH.id ? group : { ...group, mono: true as const },
  );

/** The review sections, and the status group each comes after. */
const LANES = [
  { after: "needs-you", id: "ready", label: "Ready for review" },
  { after: "working", id: "landing", label: "Landing" },
] as const;

/** The status groups a pull request may pull a Session out of: a Session that waits on the person or runs stays put. */
const SETTLED = new Set(["done", "idle"]);

/**
 * The status groups with READY FOR REVIEW after NEEDS YOU and LANDING after
 * WORKING: an idle or done Session whose pull request is open moves to the
 * lane `laneOf` gives it. An empty section goes.
 */
export const withLanes = (
  groups: readonly PanelGroup[],
  laneOf: LaneOf,
): readonly PanelGroup[] => {
  const laneIn = (group: PanelGroup, session: SessionRow) =>
    SETTLED.has(group.id) ? laneOf(session.id) : undefined;
  const stayed = groups.map((group) => ({
    ...group,
    sessions: group.sessions.filter(
      (session) => laneIn(group, session) === undefined,
    ),
  }));
  const laneGroup = (lane: (typeof LANES)[number]): PanelGroup => ({
    id: lane.id,
    label: lane.label,
    sessions: groups.flatMap((group) =>
      group.sessions.filter((session) => laneIn(group, session) === lane.id),
    ),
    urgent: false,
  });
  const ordered = stayed.flatMap((group) => [
    group,
    ...LANES.filter(({ after }) => after === group.id).map(laneGroup),
  ]);
  // A lane whose anchor group is absent goes first, before the rest.
  const placed = new Set(ordered.map(({ id }) => id));
  const unplaced = LANES.filter(({ id }) => !placed.has(id)).map(laneGroup);
  return [...unplaced, ...ordered].filter(
    ({ sessions }) => sessions.length > 0,
  );
};

/** One section per Agent in order of first appearance, then the Sessions no Agent started. */
const byAgent = (sessions: readonly SessionRow[]): readonly PanelGroup[] =>
  bySection(sessions, ({ agent }) => agent, NO_AGENT);

/** One section per machine in order of first appearance, then the Sessions with no machine. */
export const byMachine = (
  sessions: readonly SessionRow[],
): readonly PanelGroup[] =>
  bySection(sessions, ({ machine }) => machine, NO_MACHINE);

/**
 * The sections to draw: the caller's status groups after the filters, or, when
 * the view groups by Agent or machine, the same Sessions (needs-you first, as
 * the status groups order them) split by the Agent that started them or the
 * machine they run on.
 */
export const groupsOf = (
  groups: readonly SessionGroup[],
  view: PanelView,
  laneOf?: LaneOf,
): readonly PanelGroup[] => {
  const kept = keptBy(groups, view);
  const sessions = kept.flatMap((group) => group.sessions);
  switch (view.groupBy) {
    case "agent":
      return byAgent(sessions);
    case "branch":
      return byBranch(sessions);
    case "machine":
      return byMachine(sessions);
    case "status": {
      const status = kept.map(({ id, label, sessions: own }) => ({
        id,
        label,
        sessions: own,
        urgent: id === NEEDS_YOU_GROUP,
      }));
      return laneOf === undefined ? status : withLanes(status, laneOf);
    }
  }
};
