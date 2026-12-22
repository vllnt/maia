import type { DatabaseSync } from "node:sqlite";

import type { Connection } from "@maiaos/protocol";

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
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import type { SessionExecutor } from "./binding.js";
import { liveExecutorSessions } from "./capacity.js";
import {
  accountsLogin,
  decodeCount,
  type ExecutorCandidate,
  executorExclusion,
  type ExecutorPlacement,
  missingAccount,
  missingGrant,
  noCandidate,
  notVendorError,
  pendingSince,
  pickExecutorCandidate,
  requireVendor,
} from "./selection/index.js";
export {
  type ExecutorCandidate,
  type ExecutorExclusion,
  executorExclusion,
  PENDING_START_MINUTES,
  pickExecutorCandidate,
  usagePressure,
} from "./selection/index.js";
export { type ExecutorPlacement } from "./selection/index.js";

const pendingSessions = (
  database: DatabaseSync,
  connectionId: string,
  recordedAt: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_current_binding AS binding
         JOIN sessions USING (session_id)
         LEFT JOIN session_runtime_activations AS activation USING (session_id)
         WHERE binding.connection_id = ?
           AND activation.session_id IS NULL AND sessions.state = 'idle'
           AND binding.created_at >= ?`,
      )
      .get(connectionId, pendingSince(recordedAt)),
  ).value;

/** A hold on an account keeps new Sessions off it; when every account has one, the error names it. */
const unheldConnections = (
  database: DatabaseSync,
  input: {
    readonly kind: SessionExecutor["kind"];
    readonly systemDefault: boolean;
  },
  choice?: ConnectionChoice,
): readonly Connection[] => {
  const connections = listStoredExecutorConnections(
    database,
    input.kind,
  ).filter(
    (connection) =>
      (choice === undefined ||
        choice.connectionIds.has(connection.connectionId)) &&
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

/** The unheld accounts of an executor, each with its load; a Project's choice narrows them. */
const candidatesOf = (
  database: DatabaseSync,
  input: {
    readonly kind: VendorExecutorKind;
    readonly recordedAt: string;
    readonly systemDefault: boolean;
  },
  choice?: ConnectionChoice,
): readonly ExecutorCandidate[] =>
  unheldConnections(database, input, choice).map((connection) => ({
    connection,
    live: liveExecutorSessions(database, connection.connectionId),
    pending: pendingSessions(
      database,
      connection.connectionId,
      input.recordedAt,
    ),
  }));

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
  const candidates = candidatesOf(
    database,
    { kind, recordedAt, systemDefault },
    resolveConnectionChoice(database, projectId),
  );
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

/** The accounts that can take a Session now, or the refusal a create gives for lack of one. */
const readAccounts = (
  database: DatabaseSync,
  kind: VendorExecutorKind,
  recordedAt: string,
): Pick<ExecutorPlacement, "accounts" | "refusal"> => {
  try {
    const candidates = candidatesOf(database, {
      kind,
      recordedAt,
      systemDefault: false,
    });
    const accounts = candidates.filter(
      (candidate) => executorExclusion(candidate, recordedAt) === undefined,
    ).length;
    if (accounts > 0) return { accounts };
    return {
      accounts,
      refusal:
        candidates.length === 0
          ? missingAccount(kind)
          : noCandidate(kind, candidates, recordedAt),
    };
  } catch (error) {
    // Every account held: the hold's own error, as a create gives it.
    if (error instanceof NodeRuntimeError)
      return { accounts: 0, refusal: error };
    throw error;
  }
};

/**
 * The account side of a Session create for an executor, read without writing:
 * the same candidates and exclusions `selectExecutorConnection` decides with,
 * over every unheld account because no Project narrows them. The create still
 * needs the Project's grant.
 */
export const readExecutorPlacement = (
  database: DatabaseSync,
  input: { readonly kind: string; readonly recordedAt: string },
): ExecutorPlacement => {
  const { kind, recordedAt } = input;
  if (!isVendorExecutor(kind))
    return { accounts: 0, login: "unknown", refusal: notVendorError(kind) };
  return {
    ...readAccounts(database, kind, recordedAt),
    login: accountsLogin(listStoredExecutorConnections(database, kind)),
  };
};
