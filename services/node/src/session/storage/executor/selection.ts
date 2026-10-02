import type { DatabaseSync } from "node:sqlite";

import type { Connection } from "@maiaos/protocol";
import { Schema } from "effect";

import { listStoredExecutorConnections } from "../../../connection/index.js";
import { findActiveHold, heldError } from "../../../hold/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type { SessionExecutor } from "./binding.js";

/**
 * Minutes an unstarted Session keeps its account's slot while the Node picks
 * accounts, so a burst of creates spreads across accounts.
 */
export const PENDING_START_MINUTES = 10;

export type ExecutorCandidate = {
  readonly connection: Connection;
  /** Sessions holding a slot: active runtimes plus recent unstarted Sessions. */
  readonly load: number;
};

/**
 * The highest share of a live 5-hour or weekly window the vendor reported.
 * A window past its reset counts as unused, and so does an account Maia has
 * no usage snapshot for yet.
 */
const liveWindows = (connection: Connection, now: string) =>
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
  const { connection, load } = candidate;
  if (connection.state !== "enabled") return "disabled";
  if (connection.usage?.unavailable?.reason === "signed_out")
    return "signed_out";
  if (connection.limitedUntil !== null && connection.limitedUntil > now)
    return "limited";
  if (usagePressure(connection, now) >= 100) return "exhausted";
  return load < connection.maxConcurrentSessions ? undefined : "full";
};

/** Code-unit order, independent of the host locale. */
const byName = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const freeSlots = (candidate: ExecutorCandidate): number =>
  candidate.connection.maxConcurrentSessions - candidate.load;

/**
 * Least used first, then most free slots, then name: the same state always
 * picks the same account.
 */
export const pickExecutorCandidate = (
  candidates: readonly ExecutorCandidate[],
  now: string,
): ExecutorCandidate | undefined =>
  candidates
    .filter((candidate) => executorExclusion(candidate, now) === undefined)
    .toSorted(
      (left, right) =>
        usagePressure(left.connection, now) -
          usagePressure(right.connection, now) ||
        freeSlots(right) - freeSlots(left) ||
        byName(left.connection.name, right.connection.name),
    )[0];

const countSchema = Schema.Struct({ value: Schema.Number });
const decodeCount = Schema.decodeUnknownSync(countSchema);

const pendingSince = (recordedAt: string): string =>
  new Date(
    Date.parse(recordedAt) - PENDING_START_MINUTES * 60_000,
  ).toISOString();

const selectionLoad = (
  database: DatabaseSync,
  connectionId: string,
  recordedAt: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_executor_bindings AS binding
         JOIN sessions USING (session_id)
         LEFT JOIN session_runtime_activations AS activation USING (session_id)
         WHERE binding.connection_id = ?
           AND (activation.status IN ('queued', 'launching', 'recovering', 'ready')
             OR (activation.session_id IS NULL AND sessions.state = 'idle'
               AND binding.created_at >= ?))`,
      )
      .get(connectionId, pendingSince(recordedAt)),
  ).value;

const vendorCommand = (kind: SessionExecutor["kind"]): string =>
  kind === "codex-cli" ? "codex" : "claude";

/** The earliest moment a limited or exhausted account frees up again. */
const firstRelease = (
  candidates: readonly ExecutorCandidate[],
  now: string,
): string | undefined =>
  candidates
    .flatMap((candidate) => [
      ...(candidate.connection.limitedUntil === null
        ? []
        : [candidate.connection.limitedUntil]),
      ...liveWindows(candidate.connection, now)
        .filter((window) => window.usedPercent >= 100)
        .flatMap((window) =>
          window.resetsAt === undefined ? [] : [window.resetsAt],
        ),
    ])
    .filter((moment) => moment > now)
    .toSorted()[0];

const waitingClears = new Set<ExecutorExclusion>([
  "exhausted",
  "full",
  "limited",
]);

const exclusionText = (
  candidate: ExecutorCandidate,
  reason: ExecutorExclusion | undefined,
): string => {
  if (reason === "full")
    return `full ${String(candidate.load)}/${String(candidate.connection.maxConcurrentSessions)}`;
  return reason === "signed_out" ? "signed out" : (reason ?? "free");
};

const MAX_NAMED_ACCOUNTS = 4;

/** Each account and why it cannot take the Session, so the caller can act on the right one. */
const accountStates = (
  candidates: readonly ExecutorCandidate[],
  reasons: readonly (ExecutorExclusion | undefined)[],
): string => {
  const named = candidates
    .slice(0, MAX_NAMED_ACCOUNTS)
    .map(
      (candidate, index) =>
        `${candidate.connection.name}: ${exclusionText(candidate, reasons[index])}`,
    );
  const more = candidates.length - named.length;
  return [...named, ...(more > 0 ? [`${String(more)} more`] : [])].join(", ");
};

/** Waiting clears at least one account: name each one's state and the next step. */
const saturatedError = (
  kind: SessionExecutor["kind"],
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  const release = firstRelease(candidates, now);
  const full = reasons.includes("full")
    ? ` Stop a finished Session, add an account with 'maia login ${vendorCommand(kind)} --name <name>', or raise a cap with 'maia connection limit'.`
    : "";
  return makeNodeRuntimeError(
    "saturated",
    `Every ${kind} account is busy, limited or used up (${accountStates(candidates, reasons)})${release === undefined ? "" : `; the first frees up at ${release}`}.${full}`,
    true,
  );
};

const noCandidate = (
  kind: SessionExecutor["kind"],
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const vendor = vendorCommand(kind);
  if (candidates.length === 0)
    return makeNodeRuntimeError(
      "resource_not_found",
      `No ${kind} account exists: add one with 'maia login ${vendor}'.`,
    );
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  if (
    !reasons.some((reason) => reason !== undefined && waitingClears.has(reason))
  )
    return makeNodeRuntimeError(
      "configuration_invalid",
      `Every ${kind} account is disabled or signed out: sign one in with 'maia login ${vendor} --name <name>', or reread its usage with 'maia connection usage <name> --refresh'.`,
    );
  return saturatedError(kind, candidates, now);
};

/** A hold on an account keeps new Sessions off it; when every account has one, the error names it. */
const unheldConnections = (
  database: DatabaseSync,
  kind: SessionExecutor["kind"],
): readonly Connection[] => {
  const connections = listStoredExecutorConnections(database, kind);
  const holds = connections.map((connection) =>
    findActiveHold(database, { connectionId: connection.connectionId }),
  );
  const firstHold = holds.find((hold) => hold !== undefined);
  const unheld = connections.filter((_, index) => holds[index] === undefined);
  if (unheld.length === 0 && firstHold !== undefined)
    throw heldError(firstHold);
  return unheld;
};

/** Picks the account a new executor Session binds to; fails closed when none can take it. */
export const selectExecutorConnection = (
  database: DatabaseSync,
  kind: SessionExecutor["kind"],
  recordedAt: string,
): SessionExecutor => {
  const candidates = unheldConnections(database, kind).map((connection) => ({
    connection,
    load: selectionLoad(database, connection.connectionId, recordedAt),
  }));
  const chosen = pickExecutorCandidate(candidates, recordedAt);
  if (chosen === undefined) throw noCandidate(kind, candidates, recordedAt);
  return { connectionId: chosen.connection.connectionId, kind };
};
