import { Duration, Effect, Layer } from "effect";

import { RemoteCommand } from "../../../command/index.js";
import type { ServiceDefinition } from "../../../host/index.js";
import type { DrainClient, OpenClient } from "../client.js";
import { DEFAULT_DRAIN } from "../idle.js";

const CONFIRMATION = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
} as const;
export const FAST = {
  idleWait: Duration.zero,
  poll: Duration.millis(1),
  wait: Duration.millis(500),
};
export const IDLE_WAIT = Duration.minutes(10);
export const WITH_IDLE_WAIT = { ...DEFAULT_DRAIN, idleWait: IDLE_WAIT };
export const SERVICE: ServiceDefinition = {
  entryPath: "/srv/maia/current/bin/maia-node.mjs",
  environment: [],
  execStart: ["/srv/maia/current/bin/maia-node.mjs"],
  helperUnitName: "maia-helpers.service",
  helperUnitPath: "/srv/maia/maia-helpers.service",
  launcherPath: "/srv/maia/launch.sh",
  unitName: "maia-node.service",
  unitPath: "/srv/maia/maia-node.service",
  workingDirectory: "/srv/maia",
};
export const NO_COMMAND = Layer.succeed(RemoteCommand, {
  run: () => Effect.die("no command in this test"),
  spawn: () => Effect.die("no process in this test"),
  target: "test-host",
});

const ok = <TValue>(value: TValue) => Effect.succeed(value);

type Fake = {
  readonly calls: string[];
  /** One connection, shared by every call; once it drops it stays dropped. */
  readonly client: DrainClient;
  /** Every confirmation the Node received, as sent. */
  readonly confirmations: string[];
  /** The holds the Node still keeps. */
  readonly held: () => readonly string[];
  /** A fresh connection for each call. */
  readonly open: OpenClient;
};

type Faults = {
  /** The first place confirm commits, then the connection drops. */
  readonly dropConnection?: boolean;
  /** Every place confirm commits, then never answers. */
  readonly hangPlace?: boolean;
  /** The first lookups of the active holds fail. */
  readonly listFailures?: number;
  /** Every confirm commits and no response ever arrives. */
  readonly lostEveryResponse?: boolean;
  /** The first confirm of each kind commits, then the Node drops its response. */
  readonly lostFirstResponse?: boolean;
  /** Every place confirm commits and its answer never arrives. */
  readonly lostPlace?: boolean;
  readonly refuseTargets?: number;
  /** Running Sessions and their turns. */
  readonly running?: readonly {
    readonly active: boolean;
    readonly queued: number;
  }[];
  readonly stuckRelease?: boolean;
};

/** What the fake Node keeps across every connection. */
type NodeState = {
  readonly active: Set<string>;
  readonly calls: string[];
  readonly confirmations: string[];
  readonly confirms: Map<string, number>;
  readonly faults: Faults;
  readonly holds: Map<string, string>;
  lookups: number;
  readonly polls: number[];
  readonly projects: number;
};

/** One connection: whether it dropped, and a way to drop it. */
type Link = { readonly drop: () => void; readonly dropped: () => boolean };

type PlaceParameters = Parameters<DrainClient["confirmHoldPlace"]>[0];
type ReleaseParameters = Parameters<DrainClient["confirmHoldRelease"]>[0];
type SessionParameters = Parameters<DrainClient["listSessions"]>[0];

const holdFor = (state: NodeState, commandId: string) =>
  state.holds.get(commandId) ?? `hold_${String(state.holds.size + 1)}`;

/** Counts a confirm of `kind` and says whether the Node drops its response. */
const lost = (state: NodeState, kind: string) => {
  const count = (state.confirms.get(kind) ?? 0) + 1;
  state.confirms.set(kind, count);
  return (
    state.faults.lostEveryResponse === true ||
    (state.faults.lostFirstResponse === true && count === 1)
  );
};

/** Runs `run` while the connection stands; fails once it dropped. */
const liveOn =
  (link: Link) =>
  <TValue>(run: () => TValue): Effect.Effect<TValue, Error> =>
    Effect.suspend(() =>
      link.dropped() ? Effect.fail(new Error("connection closed")) : ok(run()),
    );

const placeHold = (
  state: NodeState,
  link: Link,
  parameters: PlaceParameters,
): ReturnType<DrainClient["confirmHoldPlace"]> =>
  Effect.suspend(() => {
    state.calls.push(`place:${String(parameters.targets.length)}`);
    if (link.dropped()) return Effect.fail(new Error("connection closed"));
    state.confirmations.push(JSON.stringify(parameters));
    if (parameters.targets.length === state.faults.refuseTargets)
      return Effect.fail(new Error("refused"));
    const id = holdFor(state, parameters.commandId);
    state.holds.set(parameters.commandId, id);
    state.active.add(id);
    if (state.faults.dropConnection === true && state.confirms.size === 0) {
      state.confirms.set("place", 1);
      link.drop();
      return Effect.fail(new Error("connection closed"));
    }
    if (state.faults.hangPlace === true) return Effect.never;
    if (state.faults.lostPlace === true)
      return Effect.fail(new Error("response lost"));
    return lost(state, "place")
      ? Effect.fail(new Error("response lost"))
      : ok({ hold: { id, revision: "1" } });
  });

const releaseHold = (
  state: NodeState,
  link: Link,
  parameters: ReleaseParameters,
): ReturnType<DrainClient["confirmHoldRelease"]> =>
  Effect.suspend(() => {
    state.calls.push(`release:${parameters.holdId}`);
    if (link.dropped()) return Effect.fail(new Error("connection closed"));
    state.confirmations.push(JSON.stringify(parameters));
    if (state.faults.stuckRelease === true)
      return Effect.fail(new Error("unreachable"));
    state.active.delete(parameters.holdId);
    return lost(state, "release")
      ? Effect.fail(new Error("response lost"))
      : ok({});
  });

const listHolds = (
  state: NodeState,
  link: Link,
): ReturnType<DrainClient["listHolds"]> =>
  Effect.suspend(() => {
    state.lookups += 1;
    return state.lookups <= (state.faults.listFailures ?? 0)
      ? Effect.fail(new Error("lookup failed"))
      : liveOn(link)(() => ({
          items: [...state.active].map((id) => ({ id })),
        }));
  });

/** The running Sessions, or the next transitional count `busyPolls` gives. */
const sessionsOf = (state: NodeState, parameters: SessionParameters) => {
  if (parameters.states.includes("running")) {
    return {
      items: (state.faults.running ?? []).map((_turns, index) => ({
        id: `r${String(index)}`,
      })),
    };
  }
  const count =
    state.polls.length > 1 ? (state.polls.shift() ?? 0) : (state.polls[0] ?? 0);
  state.calls.push(`busy:${String(count)}`);
  return {
    items: Array.from({ length: count }, (_, index) => ({
      id: `s${String(index)}`,
    })),
  };
};

const turnQueueOf = (state: NodeState, sessionId: string) => {
  const turns = (state.faults.running ?? [])[Number(sessionId.slice(1))];
  return {
    ...(turns?.active === true ? { activeTurn: { id: "turn_1" } } : {}),
    queue: Array.from({ length: turns?.queued ?? 0 }, () => ({})),
  };
};

const connect = (state: NodeState): DrainClient => {
  let dropped = false;
  const link: Link = {
    drop: () => {
      dropped = true;
    },
    dropped: () => dropped,
  };
  const live = liveOn(link);
  return {
    confirmHoldPlace: (parameters) => placeHold(state, link, parameters),
    confirmHoldRelease: (parameters) => releaseHold(state, link, parameters),
    listHolds: () => listHolds(state, link),
    listProjects: () =>
      live(() => ({
        items: Array.from({ length: state.projects }, (_, index) => ({
          id: `p${String(index)}`,
        })),
      })),
    listSessions: (parameters) => live(() => sessionsOf(state, parameters)),
    listTurnQueue: ({ sessionId }) => live(() => turnQueueOf(state, sessionId)),
    previewHoldPlace: (parameters) =>
      live(() => ({
        ...CONFIRMATION,
        holdId: holdFor(state, parameters.commandId),
      })),
    previewHoldRelease: () => live(() => CONFIRMATION),
  };
};

/**
 * A Node with `projects` Projects whose transitional Session count follows
 * `busyPolls`. It keeps the holds it commits, so a lookup finds them. Every
 * effect changes state when it runs, so a retry runs the change again.
 */
export const fakeNode = (
  projects: number,
  busyPolls: readonly number[],
  faults: Faults = {},
): Fake => {
  const state: NodeState = {
    active: new Set<string>(),
    calls: [],
    confirmations: [],
    confirms: new Map<string, number>(),
    faults,
    holds: new Map<string, string>(),
    lookups: 0,
    polls: [...busyPolls],
    projects,
  };
  return {
    calls: state.calls,
    client: connect(state),
    confirmations: state.confirmations,
    held: () => [...state.active],
    open: (use) => use(connect(state)),
  };
};
