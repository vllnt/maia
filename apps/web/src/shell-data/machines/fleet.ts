import { Clock, Effect } from "effect";

import { type Fault, LOCAL_SHELL_NODE, type NodeEntry } from "../../connection";
import {
  type LiveSource,
  type NodeChoice,
  shownAgain,
  whenShown,
} from "../../host";
import type {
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

const askHost = (choice: NodeChoice | undefined, entry: NodeEntry) =>
  (entry.reachable
    ? (choice === undefined
        ? readHostStatus
        : choice.readOn(entry, readHostStatus)
      ).pipe(Effect.catch(() => Effect.undefined))
    : Effect.undefined
  ).pipe(
    Effect.map((status): FleetHost => {
      const health = healthOf(status?.hostHealth ?? status?.host);
      return {
        ...(health === undefined ? {} : { health }),
        ...hostOfEntry(entry),
        name:
          entry.key === LOCAL_SHELL_NODE.key
            ? (status?.hostName ?? entry.label)
            : entry.label,
      };
    }),
  );

export type FleetUpdate =
  | {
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
  read: Effect.andThen(
    whenShown,
    Effect.map(
      Effect.all({
        host: askHost(choice, entry),
        now: Clock.currentTimeMillis,
      }),
      ({ host, now }): FleetUpdate => ({ host, kind: "reading", now }),
    ),
  ),
  wake: shownAgain,
});

type FleetState = FleetHealth & { readonly overloaded: ReadonlySet<string> };
export const EMPTY_FLEET: FleetState = {
  hosts: [],
  now: 0,
  overloaded: new Set(),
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
    hosts: hosts.map((host) => held.get(host.id) ?? host),
    overloaded: new Set([...previous.overloaded].filter((id) => ids.has(id))),
  };
};

/** An unavailable reading keeps the last overload marker until the Node reports recovery. */
const applyReading = (
  previous: FleetState,
  { host, now }: Extract<FleetUpdate, { kind: "reading" }>,
): FleetState => {
  const { health, id, name } = host;
  const { pressure } = health ?? {};
  const overloaded = new Set(previous.overloaded);
  let transition: HealthTransition | undefined;
  if (pressure?.level === "overloaded" && !overloaded.has(id)) {
    overloaded.add(id);
    transition = { at: now, id, name, overload: pressure };
  } else if (
    pressure !== undefined &&
    pressure.level !== "overloaded" &&
    overloaded.delete(id)
  ) {
    transition = { at: now, id, name };
  }
  return {
    hosts: previous.hosts.some((entry) => entry.id === id)
      ? previous.hosts.map((entry) => (entry.id === id ? host : entry))
      : [...previous.hosts, host],
    now: Math.max(now, previous.now),
    overloaded,
    transitions:
      transition === undefined
        ? previous.transitions
        : [transition, ...previous.transitions].slice(0, NOTIFICATION_LIMIT),
  };
};

export const applyFleetUpdate = (
  previous: FleetState,
  update: FleetUpdate,
): FleetState => {
  if (update.kind === "reset") return EMPTY_FLEET;
  if (update.kind === "roster") return updateRoster(previous, update.hosts);
  return applyReading(previous, update);
};
