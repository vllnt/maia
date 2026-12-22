import type { Connection } from "@maiaos/protocol";
import { Schema } from "effect";

/**
 * Minutes an unstarted Session reserves its account's slot while the Node
 * picks accounts, so a burst of creates spreads across accounts.
 */
export const PENDING_START_MINUTES = 10;

export type ExecutorCandidate = {
  readonly connection: Connection;
  /** Sessions holding or acquiring a runtime: the cap bounds these alone. */
  readonly live: number;
  /** Recent unstarted Sessions: they order the choice and never fill an account. */
  readonly pending: number;
};

/**
 * The highest share of a live 5-hour or weekly window the vendor reported.
 * A window past its reset counts as unused, and so does an account Maia has
 * no usage snapshot for yet.
 */
export const liveWindows = (connection: Connection, now: string) =>
  (connection.usage?.windows ?? []).filter(
    (window) =>
      window.kind !== "other" &&
      (window.resetsAt === undefined || window.resetsAt > now),
  );

export const usagePressure = (connection: Connection, now: string): number =>
  Math.max(
    0,
    ...liveWindows(connection, now).map((window) => window.usedPercent),
  );

/** Why an account cannot take a new Session now; waiting clears the first three. */
export type ExecutorExclusion =
  "disabled" | "exhausted" | "full" | "limited" | "signed_out";

export const executorExclusion = (
  candidate: ExecutorCandidate,
  now: string,
): ExecutorExclusion | undefined => {
  const { connection, live } = candidate;
  if (connection.state !== "enabled") return "disabled";
  if (connection.usage?.unavailable?.reason === "signed_out")
    return "signed_out";
  if (connection.limitedUntil !== null && connection.limitedUntil > now)
    return "limited";
  if (usagePressure(connection, now) >= 100) return "exhausted";
  return live < connection.maxConcurrentSessions ? undefined : "full";
};

/** Code-unit order, independent of the host locale. */
const byName = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

/** Slots neither a runtime nor a recent unstarted Session holds. */
const freeSlots = (candidate: ExecutorCandidate): number =>
  candidate.connection.maxConcurrentSessions -
  candidate.live -
  candidate.pending;

const reserved = (candidate: ExecutorCandidate): number =>
  freeSlots(candidate) > 0 ? 0 : 1;

/**
 * An account with an unreserved slot first, then least used, then most free
 * slots, then name: the same state always picks the same account. When
 * unstarted Sessions reserve every slot, the Session still binds; its start
 * waits for a live slot.
 */
export const pickExecutorCandidate = (
  candidates: readonly ExecutorCandidate[],
  now: string,
): ExecutorCandidate | undefined =>
  candidates
    .filter((candidate) => executorExclusion(candidate, now) === undefined)
    .toSorted(
      (left, right) =>
        reserved(left) - reserved(right) ||
        usagePressure(left.connection, now) -
          usagePressure(right.connection, now) ||
        freeSlots(right) - freeSlots(left) ||
        byName(left.connection.name, right.connection.name),
    )[0];

const countSchema = Schema.Struct({ value: Schema.Number });

export const decodeCount = Schema.decodeUnknownSync(countSchema);

export const pendingSince = (recordedAt: string): string =>
  new Date(
    Date.parse(recordedAt) - PENDING_START_MINUTES * 60_000,
  ).toISOString();
