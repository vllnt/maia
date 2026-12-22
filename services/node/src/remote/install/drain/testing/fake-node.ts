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
  const calls: string[] = [];
  const confirmations: string[] = [];
  const polls = [...busyPolls];
  const active = new Set<string>();
  const confirms = new Map<string, number>();
  let listCalls = 0;
  const holds = new Map<string, string>();
  const holdFor = (commandId: string) =>
    holds.get(commandId) ?? `hold_${String(holds.size + 1)}`;
  const lost = (kind: string) => {
    const count = (confirms.get(kind) ?? 0) + 1;
    confirms.set(kind, count);
    return (
      faults.lostEveryResponse === true ||
      (faults.lostFirstResponse === true && count === 1)
    );
  };
  const connect = (): DrainClient => {
    let dropped = false;
    const live = <TValue>(run: () => TValue): Effect.Effect<TValue, Error> =>
      Effect.suspend(() =>
        dropped ? Effect.fail(new Error("connection closed")) : ok(run()),
      );
    return {
      confirmHoldPlace: (parameters) =>
        Effect.suspend(() => {
          calls.push(`place:${String(parameters.targets.length)}`);
          if (dropped) return Effect.fail(new Error("connection closed"));
          confirmations.push(JSON.stringify(parameters));
          if (parameters.targets.length === faults.refuseTargets)
            return Effect.fail(new Error("refused"));
          const id = holdFor(parameters.commandId);
          holds.set(parameters.commandId, id);
          active.add(id);
          if (faults.dropConnection === true && confirms.size === 0) {
            confirms.set("place", 1);
            dropped = true;
            return Effect.fail(new Error("connection closed"));
          }
          if (faults.hangPlace === true) return Effect.never;
          if (faults.lostPlace === true)
            return Effect.fail(new Error("response lost"));
          return lost("place")
            ? Effect.fail(new Error("response lost"))
            : ok({ hold: { id, revision: "1" } });
        }),
      confirmHoldRelease: (parameters) =>
        Effect.suspend(() => {
          calls.push(`release:${parameters.holdId}`);
          if (dropped) return Effect.fail(new Error("connection closed"));
          confirmations.push(JSON.stringify(parameters));
          if (faults.stuckRelease === true)
            return Effect.fail(new Error("unreachable"));
          active.delete(parameters.holdId);
          return lost("release")
            ? Effect.fail(new Error("response lost"))
            : ok({});
        }),
      listHolds: () =>
        Effect.suspend(() => {
          listCalls += 1;
          return listCalls <= (faults.listFailures ?? 0)
            ? Effect.fail(new Error("lookup failed"))
            : live(() => ({ items: [...active].map((id) => ({ id })) }));
        }),
      listProjects: () =>
        live(() => ({
          items: Array.from({ length: projects }, (_, index) => ({
            id: `p${String(index)}`,
          })),
        })),
      listSessions: (parameters) =>
        live(() => {
          if (parameters.states.includes("running")) {
            return {
              items: (faults.running ?? []).map((_turns, index) => ({
                id: `r${String(index)}`,
              })),
            };
          }
          const count =
            polls.length > 1 ? (polls.shift() ?? 0) : (polls[0] ?? 0);
          calls.push(`busy:${String(count)}`);
          return {
            items: Array.from({ length: count }, (_, index) => ({
              id: `s${String(index)}`,
            })),
          };
        }),
      listTurnQueue: ({ sessionId }) =>
        live(() => {
          const turns = (faults.running ?? [])[Number(sessionId.slice(1))];
          return {
            ...(turns?.active === true ? { activeTurn: { id: "turn_1" } } : {}),
            queue: Array.from({ length: turns?.queued ?? 0 }, () => ({})),
          };
        }),
      previewHoldPlace: (parameters) =>
        live(() => ({
          ...CONFIRMATION,
          holdId: holdFor(parameters.commandId),
        })),
      previewHoldRelease: () => live(() => CONFIRMATION),
    };
  };
  const shared = connect();
  return {
    calls,
    client: shared,
    confirmations,
    held: () => [...active],
    open: (use) => use(connect()),
  };
};
