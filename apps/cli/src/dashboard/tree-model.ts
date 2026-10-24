import {
  type AttentionReason,
  type CockpitState,
  isWorking,
  runtimeStatus,
} from "@maiaos/client-core/cockpit";
import type { NodeEntry, NodeView } from "@maiaos/client-core/node-registry";
import type { Routine, Session } from "@maiaos/sdk";

/** One registered Node: its registry view and the flags of its own cockpit. */
export type TreeNode = NodeView & Pick<CockpitState, "partial" | "stale">;

export type TreeInput = {
  /** Account names by Connection ID; an ID with no name shows as itself. */
  readonly accounts?: ReadonlyMap<string, string>;
  readonly nodes: readonly TreeNode[];
  /** Epoch milliseconds, the instant AGE counts from. */
  readonly now: number;
  readonly profile: string;
  /** The Routines read so far; each hangs under its template's Project. */
  readonly routines?: readonly Routine[];
  /** `combineCockpits` of every Node's state. */
  readonly state: CockpitState;
};

/** One line of the Tree; a group row takes the code, time and marker of its worst child. */
export type Row = {
  /** ISO time of the last change. */
  readonly at: string;
  /** HARN, MODEL, EFF, NODE and ACCT; a group row has none. */
  readonly cells: readonly string[];
  readonly children: readonly Row[];
  readonly code: string;
  readonly depth: number;
  readonly id: string;
  /** The Node behind the row is down, stale or unknown. */
  readonly marker: boolean;
  readonly name: string;
};

type Lookup = TreeInput & { readonly fresh: ReadonlySet<string> };

/** SGR parameters for bold red and yellow, the Tree's two colors. */
export const ALARM = "1;31";
export const WARNING = "33";

/** Most urgent first; "" is a group with no row below it, last. */
const CODES = [..."APPR ASK FAIL STAL DONE RUN IDLE HOLD OFF".split(" "), ""];
const ATTENTION_CODES = new Map<AttentionReason, string>([
  ["approval_pending", "APPR"],
  ["failed", "FAIL"],
  ["question", "ASK"],
  ["settled_unreviewed", "DONE"],
  ["stalled", "STAL"],
  ["turn_failed", "FAIL"],
]);
const ROUTINE_CODES: Readonly<Record<Routine["state"], string>> = {
  active: "IDLE",
  disabled: "OFF",
  paused: "HOLD",
};

/** The first four codes carry a color, in the order of CODES. */
export const codeStyle = (code: string): string | undefined =>
  [ALARM, ALARM, WARNING, WARNING][CODES.indexOf(code)];

export const attentionStyle = (reason: AttentionReason): string | undefined =>
  codeStyle(ATTENTION_CODES.get(reason) ?? "");

const order = (left: string, right: string): number =>
  Number(left > right) - Number(left < right);

/** Worst code first, then the latest change, then ID for a fixed order. */
const byUrgency = (left: Row, right: Row): number =>
  CODES.indexOf(left.code) - CODES.indexOf(right.code) ||
  order(right.at, left.at) ||
  order(left.id, right.id);

const group = (
  head: Pick<Row, "depth" | "id" | "name">,
  ...blocks: readonly (readonly Row[])[]
): Row => {
  const children = blocks.flatMap((block) => block.toSorted(byUrgency));
  const { at, code, marker } = children.toSorted(byUrgency)[0] ?? {
    at: "",
    code: "",
    marker: false,
  };
  return { ...head, at, cells: [], children, code, marker };
};

/** A Node that answers and reads fresh leaves no marker. */
const marked = (lookup: Lookup, holder: NodeEntry | undefined): boolean =>
  holder === undefined || !lookup.fresh.has(holder.nodeId);

/** The Node's attention value, else the state; a running Session with an idle runtime and no turn is IDLE. */
const sessionCode = ({ state }: Lookup, session: Session): string => {
  const reason = state.index.attention.get(session.id);
  if (reason !== undefined) return ATTENTION_CODES.get(reason) ?? "";
  if (session.state === "waiting-approval") return "APPR";
  if (session.state === "failed") return "FAIL";
  const runtime = runtimeStatus(state.runtimes.get(session.id));
  return isWorking({ ...runtime, state: session.state }) ? "RUN" : "IDLE";
};

const sessionRow = (lookup: Lookup, session: Session): Row => {
  const { executor, id, title, updatedAt } = session;
  const holder = lookup.state.index.sessionNodes?.get(id);
  const [harness = "", model = "", effort = "", account = ""] =
    executor === undefined
      ? []
      : [
          executor.kind.split("-")[0],
          executor.model ?? "default",
          executor.effort ?? "default",
          lookup.accounts?.get(executor.connectionId) ?? executor.connectionId,
        ];
  return {
    at: updatedAt,
    cells: [harness, model, effort, holder?.hostLabel ?? "", account],
    children: [],
    code: sessionCode(lookup, session),
    depth: 2,
    id,
    marker: marked(lookup, holder),
    name: title ?? id,
  };
};

const routineRow = (lookup: Lookup, routine: Routine): Row => {
  const { id, name, state, template, updatedAt } = routine;
  const holder = lookup.state.index.projectNodes?.get(template.projectId);
  return {
    at: updatedAt,
    cells: ["", "", "", holder?.hostLabel ?? ""],
    children: [],
    code: ROUTINE_CODES[state],
    depth: 2,
    id,
    marker: marked(lookup, holder),
    name,
  };
};

const flatten = (row: Row): readonly Row[] => [
  row,
  ...row.children.flatMap(flatten),
];

/**
 * The Tree's rows in display order: Workspaces, their Projects, then each
 * Project's Routines and its Sessions. Siblings run worst code first, then by
 * the latest change.
 */
export const treeRows = (input: TreeInput): readonly Row[] => {
  const { nodes, routines = [], state } = input;
  const fresh = nodes.filter(
    ({ health, stale }) => health === "ready" && !stale,
  );
  const lookup = { ...input, fresh: new Set(fresh.map((node) => node.nodeId)) };
  const sessionsOf = Map.groupBy(
    state.index.sessions.values(),
    (s) => s.projectId,
  );
  const routinesOf = Map.groupBy(routines, (r) => r.template.projectId);
  const projectRow = (id: string): Row =>
    group(
      { depth: 1, id, name: state.index.projects.get(id)?.name ?? id },
      (routinesOf.get(id) ?? []).map((r) => routineRow(lookup, r)),
      (sessionsOf.get(id) ?? []).map((s) => sessionRow(lookup, s)),
    );
  return [...state.index.workspaces.values()]
    .map(({ id, name, projectIds }) =>
      group({ depth: 0, id, name }, projectIds.map(projectRow)),
    )
    .toSorted(byUrgency)
    .flatMap(flatten);
};
