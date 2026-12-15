import type { SessionPlacementShowResult } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import type { LocalNodeStatusResult, RemoteNodeListResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { type Fault, FAULT_MESSAGES, readNode } from "../../connection";
import { type LiveSource, shownAgain, whenShown } from "../../host";
import type { SessionEntry } from "../../session-state";
import { listSessions } from "../../sessions";

/** One part of a reading: the Node's answer, or its words for why there is none. */
export type Answer<TValue> =
  | { readonly ok: false; readonly text: string }
  | { readonly ok: true; readonly value: TValue };

const answer = <TValue, TContext>(
  read: Effect.Effect<TValue, Fault, TContext>,
): Effect.Effect<Answer<TValue>, never, TContext> =>
  read.pipe(
    Effect.match({
      onFailure: (fault): Answer<TValue> => ({
        ok: false,
        text: FAULT_MESSAGES[fault],
      }),
      onSuccess: (value): Answer<TValue> => ({ ok: true, value }),
    }),
  );

export type Placement = SessionPlacementShowResult;

/** The vendor executors a placement read asks this Node about. */
export const PLACED_EXECUTORS = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
] as const;

/** This Node's status and the clock at the read: its host readings refresh every 5 seconds. */
export type HostReading = {
  readonly now: number;
  readonly status: LocalNodeStatusResult;
};

/** The machine list's slower parts: the registry, this Node's Sessions and its placements. */
export type MachinesReading = {
  /** The clock at the read, in milliseconds: ages count from it. */
  readonly now: number;
  readonly placements: Answer<readonly Placement[]>;
  readonly remote: Answer<RemoteNodeListResult>;
  readonly sessions: Answer<readonly SessionEntry[]>;
};

export const readHostStatus = readNode((client, options) =>
  client.status({ ...options, hostHealth: "pressure" }),
);

const readStatus = Effect.all({
  now: Clock.currentTimeMillis,
  status: readHostStatus,
}).pipe(Effect.map((reading): HostReading => reading));

/** What this Node says of one more Session of an executor (`session.placement.show`); it places nothing. */
export const readPlacement = (executor: string) =>
  readNode((client, options) =>
    client.showSessionPlacement({ executor }, options),
  );

/** One read of the slower parts, side by side; a refused part leaves the others. */
export const readMachines = Effect.all(
  {
    now: Clock.currentTimeMillis,
    placements: answer(
      Effect.forEach(PLACED_EXECUTORS, readPlacement, {
        concurrency: "unbounded",
      }),
    ),
    remote: answer(
      readNode((client, options) => client.listRemoteNodes({}, options)),
    ),
    sessions: answer(listSessions().pipe(Effect.map(({ items }) => items))),
  },
  { concurrency: "unbounded" },
).pipe(Effect.map((reading): MachinesReading => reading));

/** How often the host readings refresh while the page is on screen: the owner's 5-second ceiling. */
export const HOST_EVERY = "5 seconds";

/**
 * This machine's CPU, memory and disk, read every 5 seconds while the page
 * is on screen and at once when the page appears again. A hidden page waits
 * before the read, so it sends nothing. Push from the Node later sets `wake`
 * to its stream, and no view changes.
 */
export const hostSource: LiveSource<HostReading, Fault> = {
  every: HOST_EVERY,
  onDefect: "offline",
  read: Effect.andThen(whenShown, readStatus),
  wake: shownAgain,
};

/**
 * The registry, Sessions and placements: every 30 seconds while on screen,
 * every 5 while the page waits for a new machine to arrive.
 */
export const machinesSource = (
  fast: boolean,
): LiveSource<MachinesReading, Fault> => ({
  every: fast ? "5 seconds" : "30 seconds",
  onDefect: "offline",
  read: Effect.andThen(whenShown, readMachines),
  wake: shownAgain,
});
