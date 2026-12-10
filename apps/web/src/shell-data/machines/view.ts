import type { LocalNodeStatusResult, RemoteNodeListResult } from "@maiaos/sdk";

import { sessionHref } from "../../navigation";
import { executorNameOf } from "../../preview-shell/executor-icon";
import {
  type Health,
  type Machine,
  type MachineExecutor,
  type MachineSession,
  type MachineState,
  type MachineUpdate,
  THIS_MACHINE_ID,
} from "../../preview-shell/settings/machines";
import { bucketOf, type SessionEntry, titleOf } from "../../session-state";

import type { MachinesReading, Placement } from "./reads";

type RemoteRecord = RemoteNodeListResult["nodes"][number];
type UpdateState = NonNullable<RemoteRecord["update"]>;
type Host = NonNullable<LocalNodeStatusResult["host"]>;
type HostHealth = NonNullable<LocalNodeStatusResult["hostHealth"]>;

/** What the machine screens read of `node.status`. */
export type NodeFacts = Pick<
  LocalNodeStatusResult,
  "host" | "hostHealth" | "profile" | "version"
>;

/** The name this machine shows by: the Node reports no host name, so every client uses this one. */
export const THIS_MACHINE_NAME = "This machine";

/** A share used, 0 to 1, from a percent the Node reports free or available. */
const usedOf = (freePercent: number): number => 1 - freePercent / 100;

/**
 * The host readings as shares used. Older Nodes provide the three percentages together.
 */
export const healthOf = (host?: Host | HostHealth): Health | undefined => {
  if (host === undefined) return undefined;
  const { diskFreePercent, loadPerCpu, memoryAvailablePercent, ...absolute } =
    host;
  return {
    ...absolute,
    ...(diskFreePercent === undefined ? {} : { disk: usedOf(diskFreePercent) }),
    ...(loadPerCpu === undefined ? {} : { load: loadPerCpu }),
    ...(memoryAvailablePercent === undefined
      ? {}
      : { memory: usedOf(memoryAvailablePercent) }),
  };
};

/** The updater's record of a Node, as the machine page shows it. */
export const updateOf = (
  update: undefined | UpdateState,
): MachineUpdate | undefined => {
  if (update === undefined) return undefined;
  if (update.state === "unknown")
    return { reason: update.reason, state: "unknown" };
  return {
    node: update.name,
    paused: update.paused,
    state: "recorded",
    ...(update.failed === undefined ? {} : { failed: update.failed }),
    ...(update.installing === undefined
      ? {}
      : { installing: update.installing }),
    ...(update.pauseReason === undefined
      ? {}
      : { pauseReason: update.pauseReason }),
    ...(update.repair === undefined ? {} : { repair: update.repair }),
    ...(update.version === undefined ? {} : { version: update.version }),
  };
};

const STATE: Readonly<Record<RemoteRecord["state"], MachineState>> = {
  ["install_failed"]: "install-failed",
  installing: "installing",
  ready: "ready",
  ["remove_failed"]: "remove-failed",
  removed: "removed",
  removing: "removing",
};

/** One machine of the registry. Its health, Sessions and sign-ins need a stream through this Node (M-2). */
export const remoteMachineOf = (
  record: RemoteRecord,
  health?: Health,
): Machine => {
  const update = updateOf(record.update);
  return {
    executors: record.executors.map((executor): MachineExecutor => ({
      id: executor.executor,
      name: executorNameOf(executor.executor),
      state: executor.state,
      ...(executor.reason === undefined ? {} : { reason: executor.reason }),
    })),
    ...(health === undefined ? {} : { health }),
    id: record.name,
    isThis: false,
    name: record.name,
    profile: record.profile,
    revision: record.revision,
    state: STATE[record.state],
    transport: { host: record.host, kind: "ssh" },
    ...(record.error === undefined ? {} : { error: record.error.message }),
    ...(record.maiaVersion === undefined
      ? {}
      : { version: record.maiaVersion }),
    ...(record.remaining === undefined ? {} : { remaining: record.remaining }),
    ...(update === undefined ? {} : { update }),
  };
};

/** An executor as this Node places it: registered or why not, and its sign-in. */
const placedExecutorOf = (placement: Placement): MachineExecutor => ({
  id: placement.executor.id,
  name: executorNameOf(placement.executor.id),
  signIn: placement.login,
  state: placement.executor.registered ? "available" : "unavailable",
  ...(placement.executor.registered
    ? {}
    : { reason: placement.reason ?? "This Node has no account for it" }),
});

/** The Sessions that run or wait on this machine now, from the first page of `session.list`. */
export const runningSessionsOf = (
  entries: readonly SessionEntry[],
): readonly MachineSession[] =>
  entries.flatMap((entry): readonly MachineSession[] => {
    const bucket = bucketOf(entry);
    if (bucket !== "working" && bucket !== "needsYou") return [];
    const { session } = entry;
    return [
      {
        executor: executorNameOf(session.executor?.kind ?? ""),
        href: sessionHref(session.projectId, session.id),
        id: session.id,
        startedAt: session.createdAt,
        state: bucket === "needsYou" ? "waiting" : "running",
        title: titleOf(entry),
      },
    ];
  });

/** This machine's room for Sessions, from the first placement that reports it. */
const capacityOf = (
  placements: readonly Placement[],
): Pick<Machine, "capacity"> => {
  const capacity = placements[0]?.capacity;
  return capacity === undefined
    ? {}
    : {
        capacity: {
          active: capacity.activeSessions,
          maximum: capacity.maximumActiveSessions,
        },
      };
};

/** This machine: its Node's status, placements, Sessions and the updater's record. */
export const thisMachineOf = (
  status?: NodeFacts,
  reading?: MachinesReading,
): Machine => {
  const placements =
    reading?.placements.ok === true ? reading.placements.value : [];
  const health = healthOf(status?.hostHealth ?? status?.host);
  const update =
    reading?.remote.ok === true
      ? updateOf(reading.remote.value.local?.update)
      : undefined;
  return {
    executors: placements.map(placedExecutorOf),
    id: THIS_MACHINE_ID,
    isThis: true,
    name: THIS_MACHINE_NAME,
    profile: status?.profile ?? "default",
    state: status === undefined ? "unknown" : "online",
    transport: { kind: "local" },
    ...capacityOf(placements),
    ...(health === undefined ? {} : { health }),
    ...(reading?.sessions.ok === true
      ? { sessions: runningSessionsOf(reading.sessions.value) }
      : {}),
    ...(update === undefined ? {} : { update }),
    ...(status?.version === undefined ? {} : { version: status.version }),
  };
};

/** Every machine: this one first, then the registry's. */
export const machinesOf = (
  status: NodeFacts | undefined,
  reading: MachinesReading | undefined,
  remoteHealth?: ReadonlyMap<string, Health>,
): readonly Machine[] => [
  thisMachineOf(status, reading),
  ...(reading?.remote.ok === true
    ? reading.remote.value.nodes.map((record) =>
        remoteMachineOf(record, remoteHealth?.get(`remote:${record.name}`)),
      )
    : []),
];

/**
 * What the picker's machine segment shows of this machine's load: its CPU
 * load per core, or `loadUnknown` while the Node reports none (never 0).
 */
export const pickerLoadOf = (
  status?: NodeFacts,
): { readonly load: number; readonly loadUnknown?: true } => {
  const load = (status?.hostHealth ?? status?.host)?.loadPerCpu;
  return load === undefined
    ? { load: 0, loadUnknown: true }
    : { load: Math.min(1, load) };
};

/** The names of the machines ready now, to see a new one arrive. */
export const readyNamesOf = (
  machines: readonly Machine[],
): ReadonlySet<string> =>
  new Set(
    machines
      .filter(({ isThis, state }) => !isThis && state === "ready")
      .map(({ name }) => name),
  );

/** A machine ready now that was not ready when the person started waiting. */
export const arrivedOf = (
  baseline: ReadonlySet<string>,
  machines: readonly Machine[],
): string | undefined =>
  [...readyNamesOf(machines)].find((name) => !baseline.has(name));
