import { Clock, Effect, Stream } from "effect";

import {
  type Fault,
  FAULT_MESSAGES,
  LOCAL_SHELL_NODE,
  type NodeEntry,
} from "../../connection";
import { type LiveSource, type NodeChoice, shownAgain } from "../../host";
import { backgroundNotificationWake } from "../../preview-shell/attention";
import type {
  DiskIncident,
  FleetHealth,
  FleetHost,
  HealthTransition,
} from "../../preview-shell/settings/machines";

import { HOST_EVERY, readHostStatus } from "./reads";
import { healthOf } from "./view";

export const hostOfEntry = ({ key, label }: NodeEntry): FleetHost => ({
  id: key,
  name: label,
});

/** A Node's status, or the fault that left it without one. */
type HostAnswer = {
  readonly fault?: Fault;
  readonly status?: Effect.Success<typeof readHostStatus>;
};

const askHost = (choice: NodeChoice | undefined, entry: NodeEntry) =>
  (entry.reachable
    ? (choice === undefined
        ? readHostStatus
        : choice.runOn(entry, readHostStatus)
      ).pipe(
        Effect.map((status): HostAnswer => ({ status })),
        Effect.catch((error) => Effect.succeed<HostAnswer>({ fault: error })),
      )
    : Effect.succeed<HostAnswer>({ fault: "offline" })
  ).pipe(
    Effect.map(({ fault, status }: HostAnswer) => {
      const health = healthOf(status?.hostHealth ?? status?.host);
      const host: FleetHost = {
        ...(health === undefined ? {} : { health }),
        ...hostOfEntry(entry),
        ...(fault === undefined ? {} : { unread: FAULT_MESSAGES[fault] }),
        name:
          entry.key === LOCAL_SHELL_NODE.key
            ? (status?.hostName ?? entry.label)
            : entry.label,
      };
      return { denied: fault === "denied", host };
    }),
  );

export type FleetUpdate =
  | { readonly at: number; readonly id: string; readonly kind: "dismiss-disk" }
  | {
      readonly denied?: boolean;
      readonly host: FleetHost;
      readonly kind: "reading";
      readonly now: number;
    }
  | { readonly hosts: readonly FleetHost[]; readonly kind: "roster" }
  | { readonly kind: "reset" };

/** Follow each Node independently through its existing connection. */
export const hostHealthSource = (
  choice: NodeChoice | undefined,
  entry: NodeEntry,
): LiveSource<FleetUpdate, Fault> => ({
  every: HOST_EVERY,
  onDefect: "offline" as const,
  read: Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      Effect.map(askHost(choice, entry), (report): FleetUpdate => ({
        ...report,
        kind: "reading",
        now,
      })),
    ),
  ),
  wake: Stream.merge(shownAgain, backgroundNotificationWake("30 seconds")),
});

type FleetState = FleetHealth & {
  readonly observed: ReadonlyMap<
    string,
    { readonly at?: number; readonly started: number }
  >;
};
export const EMPTY_FLEET: FleetState = {
  active: new Map(),
  diskIncidents: new Map(),
  hosts: [],
  now: 0,
  observed: new Map(),
  transitions: [],
};
const NOTIFICATION_LIMIT = 20;

const updateRoster = (
  previous: FleetState,
  hosts: readonly FleetHost[],
): FleetState => {
  const ids = new Set(hosts.map(({ id }) => id));
  const held = new Map(previous.hosts.map((host) => [host.id, host]));
  return {
    ...previous,
    active: new Map([...previous.active].filter(([id]) => ids.has(id))),
    diskIncidents: new Map(
      [...previous.diskIncidents].filter(([id]) => ids.has(id)),
    ),
    hosts: hosts.map((host) => held.get(host.id) ?? host),
    observed: new Map([...previous.observed].filter(([id]) => ids.has(id))),
  };
};

const diskLevelOf = (health: FleetHost["health"]) => {
  if (health?.diskPressure !== undefined) return health.diskPressure;
  const pressure = health?.pressure;
  if (pressure === undefined) return;
  if (pressure.level === "ok") return "ok";
  if (pressure.resources.includes("disk")) return pressure.level;
  // A legacy overload of another resource can be a partial reading.
  return health?.disk === undefined ? undefined : "ok";
};

const updateDisk = (
  incidents: Map<string, DiskIncident>,
  host: FleetHost,
  at: number,
) => {
  const level = diskLevelOf(host.health);
  if (level === "ok") incidents.delete(host.id);
  if (level !== "warn" && level !== "overloaded") return;
  const prior = incidents.get(host.id);
  if (prior?.level !== level)
    incidents.set(host.id, {
      at,
      dismissed: prior?.dismissed === true && level === "warn",
      level,
    });
};

const recordPressure = (
  active: Map<string, HealthTransition>,
  { health, id, name }: FleetHost,
  at: number,
): HealthTransition | undefined => {
  const previous = active.get(id)?.pressure;
  if (
    health?.pressure === undefined &&
    health?.diskPressure === "ok" &&
    previous?.level === "warn"
  ) {
    active.delete(id);
    return { at, id, name };
  }
  const pressure =
    health?.pressure ??
    (health?.diskPressure === "warn" && !active.has(id)
      ? ({ level: "warn", resources: ["disk"] } as const)
      : undefined);
  if (pressure === undefined) return undefined;
  if (pressure.level !== "warn" && pressure.level !== "overloaded")
    return active.delete(id) ? { at, id, name } : undefined;
  if (previous?.level === pressure.level) return undefined;
  const transition = { at, id, name, pressure };
  active.set(id, transition);
  return transition;
};

const withHost = (hosts: readonly FleetHost[], host: FleetHost) =>
  hosts.some(({ id }) => id === host.id)
    ? hosts.map((entry) => (entry.id === host.id ? host : entry))
    : [...hosts, host];

const forgetPressure = (previous: FleetState, id: string) => {
  const active = new Map(previous.active);
  const diskIncidents = new Map(previous.diskIncidents);
  active.delete(id);
  diskIncidents.delete(id);
  return {
    active,
    diskIncidents,
    transitions: previous.transitions.filter((entry) => entry.id !== id),
  };
};

const recordReading = (previous: FleetState, host: FleetHost, at: number) => {
  const active = new Map(previous.active);
  const diskIncidents = new Map(previous.diskIncidents);
  updateDisk(diskIncidents, host, at);
  const transition = recordPressure(active, host, at);
  return {
    active,
    diskIncidents,
    transitions:
      transition === undefined
        ? previous.transitions
        : [transition, ...previous.transitions].slice(0, NOTIFICATION_LIMIT),
  };
};

/** An unavailable reading keeps the last reported incident until the Node reports recovery. */
const applyReading = (
  previous: FleetState,
  { denied, host, now }: Extract<FleetUpdate, { kind: "reading" }>,
): FleetState => {
  const { health, id } = host;
  const at = health === undefined ? undefined : Date.parse(health.observedAt);
  const last = previous.observed.get(id);
  if (
    now < (last?.started ?? -Infinity) ||
    (at !== undefined && (!Number.isFinite(at) || at < (last?.at ?? -Infinity)))
  )
    return previous;
  const observed = new Map(previous.observed);
  const latest = at ?? last?.at;
  observed.set(id, {
    ...(latest === undefined ? {} : { at: latest }),
    started: now,
  });
  return {
    ...previous,
    ...(denied === true ? forgetPressure(previous, id) : {}),
    ...(at === undefined ? {} : recordReading(previous, host, at)),
    hosts: withHost(previous.hosts, host),
    now: Math.max(now, previous.now),
    observed,
  };
};

export const applyFleetUpdate = (
  previous: FleetState,
  update: FleetUpdate,
): FleetState => {
  if (update.kind === "reset") return EMPTY_FLEET;
  if (update.kind === "roster") return updateRoster(previous, update.hosts);
  if (update.kind === "reading") return applyReading(previous, update);
  const incident = previous.diskIncidents.get(update.id);
  if (incident?.at !== update.at) return previous;
  const diskIncidents = new Map(previous.diskIncidents);
  diskIncidents.set(update.id, { ...incident, dismissed: true });
  return { ...previous, diskIncidents };
};
