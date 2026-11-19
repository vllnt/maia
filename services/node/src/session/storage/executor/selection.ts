import type { DatabaseSync } from "node:sqlite";

import type { Connection } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  type ConnectionChoice,
  listStoredExecutorConnections,
  readStoredConnection,
  resolveConnectionChoice,
} from "../../../connection/index.js";
import {
  isVendorExecutor,
  type VendorExecutorKind,
} from "../../../harness/registry/index.js";
import { findActiveHold, heldError } from "../../../hold/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
} from "../../../runtime/errors/index.js";

import type { SessionExecutor } from "./binding.js";
import { liveExecutorSessions } from "./capacity.js";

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
const decodeCount = Schema.decodeUnknownSync(countSchema);

const pendingSince = (recordedAt: string): string =>
  new Date(
    Date.parse(recordedAt) - PENDING_START_MINUTES * 60_000,
  ).toISOString();

const pendingSessions = (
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
           AND activation.session_id IS NULL AND sessions.state = 'idle'
           AND binding.created_at >= ?`,
      )
      .get(connectionId, pendingSince(recordedAt)),
  ).value;

const vendorCommand = (kind: VendorExecutorKind): string =>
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
    return `full ${String(candidate.live)}/${String(candidate.connection.maxConcurrentSessions)}`;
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
  kind: VendorExecutorKind,
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  const release = firstRelease(candidates, now);
  const full = reasons.includes("full")
    ? ` Stop a finished Session, add an account with 'maia login ${vendorCommand(kind)} --name <name>', or raise a cap with 'maia connection capacity set'.`
    : "";
  return makeSaturatedError(
    "account",
    `Every ${kind} account is busy, limited or used up (${accountStates(candidates, reasons)})${release === undefined ? "" : `; the first frees up at ${release}`}.${full}`,
  );
};

/** The step that adds an account: a host-authority Session needs a system-default one, which 'maia login' does not create. */
const signInStep = (kind: VendorExecutorKind, systemDefault: boolean) =>
  systemDefault
    ? `run 'maia setup' or 'maia connection create --name <name> --executor ${kind} --root system-default' if none exists`
    : `sign one in with 'maia login ${vendorCommand(kind)} --name <name>' if none exists`;

/** No account reaches the Project: name the grant that adds one. */
const missingGrant = (
  kind: VendorExecutorKind,
  projectId: string,
  systemDefault: boolean,
) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No ${systemDefault ? "system-default " : ""}${kind} account is granted to Project ${projectId}, its Workspace or its pool: ${signInStep(kind, systemDefault)}, then run 'maia connection grant set <name> --project ${projectId}'.`,
  );

const noCandidate = (
  kind: VendorExecutorKind,
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const vendor = vendorCommand(kind);
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  if (
    !reasons.some((reason) => reason !== undefined && waitingClears.has(reason))
  )
    return makeNodeRuntimeError(
      "configuration_invalid",
      `Every ${kind} account is disabled or signed out: sign one in with 'maia login ${vendor} --name <name>', or reread its usage with 'maia connection usage show <name> --refresh'.`,
    );
  return saturatedError(kind, candidates, now);
};

/** A hold on an account keeps new Sessions off it; when every account has one, the error names it. */
const unheldConnections = (
  database: DatabaseSync,
  input: {
    readonly kind: SessionExecutor["kind"];
    readonly systemDefault: boolean;
  },
  choice: ConnectionChoice,
): readonly Connection[] => {
  const connections = listStoredExecutorConnections(
    database,
    input.kind,
  ).filter(
    (connection) =>
      choice.connectionIds.has(connection.connectionId) &&
      (!input.systemDefault || connection.configRoot.kind === "system-default"),
  );
  const holds = connections.map((connection) =>
    findActiveHold(database, { connectionId: connection.connectionId }),
  );
  const firstHold = holds.find((hold) => hold !== undefined);
  const unheld = connections.filter((_, index) => holds[index] === undefined);
  if (unheld.length === 0 && firstHold !== undefined)
    throw heldError(firstHold);
  return unheld;
};

/** An id with no vendor account has none to pick: a gateway account serves it, named with `--connection`. */
const requireVendor = (kind: string): VendorExecutorKind => {
  if (isVendorExecutor(kind)) return kind;
  throw makeNodeRuntimeError(
    "configuration_invalid",
    `The ${kind} executor has no vendor account to pick: name a gateway account that serves it with '--connection'.`,
  );
};

/**
 * Picks the account a new executor Session of a Project binds to, among the
 * accounts granted to the Project or its Workspace and narrowed by their pool
 * (`single` is a pool of one). It fails closed when none can take the Session.
 */
export const selectExecutorConnection = (
  database: DatabaseSync,
  input: {
    readonly kind: SessionExecutor["kind"];
    readonly projectId: string;
    readonly recordedAt: string;
    /** A host-authority Session runs on the user's own configuration: system-default accounts qualify, and Maia-managed ones do not. */
    readonly systemDefault?: boolean;
  },
): SessionExecutor => {
  const { projectId, recordedAt } = input;
  const kind = requireVendor(input.kind);
  const systemDefault = input.systemDefault === true;
  const choice = resolveConnectionChoice(database, projectId);
  const candidates = unheldConnections(
    database,
    { kind, systemDefault },
    choice,
  ).map((connection) => ({
    connection,
    live: liveExecutorSessions(database, connection.connectionId),
    pending: pendingSessions(database, connection.connectionId, recordedAt),
  }));
  if (candidates.length === 0)
    throw missingGrant(kind, projectId, systemDefault);
  const chosen = pickExecutorCandidate(candidates, recordedAt);
  if (chosen === undefined) throw noCandidate(kind, candidates, recordedAt);
  return { connectionId: chosen.connection.connectionId, kind };
};

/**
 * Requires a host-authority Session to bind a system-default account, by any
 * route that names one: it runs on the user's own configuration, which a
 * Maia-managed account or a gateway does not carry.
 */
export const requireHostAccount = (
  database: DatabaseSync,
  executor: SessionExecutor | undefined,
): void => {
  if (executor === undefined) return;
  const bound = readStoredConnection(database, executor.connectionId);
  if (bound.configRoot.kind !== "system-default")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `A host-authority Session runs on the user's own ${executor.kind} configuration: bind a system-default account, not '${bound.name}'.`,
    );
};
