import type {
  ShellFailure,
  ShellSource,
  ShellStatus,
} from "../../../preview-shell";
import type { AgentEntry } from "../../../preview-shell/agents";
import type { PickerOffer } from "../../../preview-shell/conversation/picker";
import type { GoalSource } from "../../../preview-shell/goals";
import type { RoutineBoard } from "../../../preview-shell/routines";
import type { SettingsData } from "../../../preview-shell/settings";
import {
  agentEntriesOf,
  type LiveSnapshot,
  routineEntriesOf,
  sectionCountsOf,
  type SettingsReading,
  workspacesOf,
} from "../..";
import type { GoalThread } from "../../goals";
import { levelUsageOf, type UsageLevels } from "../../usage-stats";
import { settingsOf, type useLiveReads } from "../reads";
import {
  goalSourceOf,
  sourceOf,
  type SourceParts,
  workspaceIn,
} from "../source";

/** What the live reader gives the shell: where it stands, and the sources once the Node answered. */
export type LiveParts = {
  readonly agents?: readonly AgentEntry[];
  /** Why the Node's first read failed, and its Retry, while `status` is `failed`. */
  readonly failure?: ShellFailure;
  readonly goals?: GoalSource;
  /** The clock of the Node's last read (ISO). */
  readonly now?: string;
  readonly routines?: RoutineBoard;
  /** The Node's settings, once a Settings page read them. */
  readonly settings?: SettingsData;
  readonly source?: ShellSource;
  readonly status: ShellStatus;
  /** The usage views' levels, found in the Node's last snapshot. */
  readonly usage?: UsageLevels;
};

/** What the shell's parts read: the Node's reads, the page's command and fork, and where the page goes after a start. */
export type PartsInputs = Pick<
  SourceParts,
  "command" | "fork" | "host" | "replace" | "started"
> & {
  readonly failure?: ShellFailure;
  readonly live?: LiveSnapshot;
  readonly offer?: PickerOffer;
  readonly reading?: SettingsReading;
  readonly route: Parameters<typeof workspaceIn>[0];
  readonly sourceReads: Omit<
    ReturnType<typeof useLiveReads>,
    "failure" | "live" | "status"
  >;
  readonly status: ShellStatus;
  /** Each create line draft's command id, kept across reads. */
  readonly submissions: WeakMap<object, string>;
  /** Whether the host sends `board.task.update`; absent sends it. */
  readonly taskUpdates?: boolean;
  readonly thread?: GoalThread;
};

/** The usage views' levels over one snapshot of the Node. */
export const usageLevelsOf = (live: LiveSnapshot): UsageLevels => {
  const snapshot = { ...live, workspaces: workspacesOf(live) };
  return { of: (level) => levelUsageOf(snapshot, level), readAt: live.readAt };
};

/** The goal views' source over one snapshot. */
const goalsIn = (inputs: PartsInputs, live: LiveSnapshot) => {
  const { command, sourceReads, submissions, taskUpdates, thread } = inputs;
  return goalSourceOf({
    canUpdate: taskUpdates !== false,
    command,
    live,
    refresh: sourceReads.refresh,
    submissions,
    ...(thread === undefined ? {} : { thread }),
    transcripts: sourceReads.transcripts,
  });
};

/** The shell's source over one snapshot, with the picker's offer when the Node gave one. */
const shellSourceIn = (inputs: PartsInputs, live: LiveSnapshot) => {
  const { command, fork, host, offer, replace, sourceReads, started } = inputs;
  return sourceOf({
    ...sourceReads,
    command,
    fork,
    host,
    live,
    ...(offer === undefined ? {} : { offer }),
    replace,
    started,
  });
};

/** Every part over one snapshot of the Node, for the Workspace the route names. */
const readyPartsOf = (inputs: PartsInputs, live: LiveSnapshot): LiveParts => {
  const { reading, route, status } = inputs;
  const workspaceId = workspaceIn(route, live);
  const agents = agentEntriesOf(live, workspaceId);
  const routines = routineEntriesOf(live, workspaceId);
  const counts = sectionCountsOf(agents, routines);
  return {
    ...(agents === undefined ? {} : { agents }),
    goals: goalsIn(inputs, live),
    now: new Date(live.readAt).toISOString(),
    ...(routines === undefined ? {} : { routines }),
    ...(reading === undefined
      ? {}
      : { settings: settingsOf(reading, live, { counts, workspaceId }) }),
    source: shellSourceIn(inputs, live),
    status,
    usage: usageLevelsOf(live),
  };
};

/** The shell's parts: where it stands, with the first read's failure, until the Node answers; every source after. */
export const partsOf = (inputs: PartsInputs): LiveParts => {
  const { failure, live, status } = inputs;
  if (live !== undefined) return readyPartsOf(inputs, live);
  return { ...(failure === undefined ? {} : { failure }), status };
};
