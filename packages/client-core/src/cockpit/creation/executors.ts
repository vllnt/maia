import {
  type Connection,
  type DetectedExecutor,
  EXECUTOR_IDS,
  orderExecutionWorkspaces,
  type Workspace,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CockpitClient,
  type CockpitError,
  read,
} from "../client/index.js";

import type { ExecutorKind } from "./model.js";

/** The executors a Session can run, as the protocol names them. */
export const EXECUTOR_KINDS: readonly ExecutorKind[] = [
  EXECUTOR_IDS.codex,
  EXECUTOR_IDS.claudeCode,
];

/** The executor a new Session starts on. */
export const DEFAULT_EXECUTOR: ExecutorKind = EXECUTOR_IDS.codex;

const EXECUTOR_LABELS: ReadonlyMap<string, string> = new Map([
  [EXECUTOR_IDS.claudeCode, "Claude Code"],
  [EXECUTOR_IDS.codex, "Codex"],
]);

/** An executor in its product name; a kind with no name shows as itself. */
export const executorLabel = (kind: string): string =>
  EXECUTOR_LABELS.get(kind) ?? kind;

/** A gateway serves every executor; a vendor account serves its own. */
export const connectionsFor = (
  connections: readonly Connection[],
  executor: ExecutorKind,
): readonly Connection[] =>
  connections.filter(
    (connection) =>
      connection.executor === executor || connection.executor === "gateway",
  );

/** A model is a choice on a gateway Connection, never on a vendor account. */
export const acceptsModel = (
  connections: readonly Pick<Connection, "connectionId" | "executor">[],
  connectionId?: string,
): boolean =>
  connections.some(
    (connection) =>
      connection.connectionId === connectionId &&
      connection.executor === "gateway",
  );

/**
 * Whether this machine can run an executor, from `connection.detect`:
 * its CLI is missing, signed out, not yet approved, or ready. `unknown`
 * when the Node could not tell its sign-in or did not answer detection.
 */
export type ExecutorReadiness =
  "not-approved" | "not-installed" | "ready" | "signed-out" | "unknown";

const readinessOf = (detected?: DetectedExecutor): ExecutorReadiness => {
  if (detected === undefined) return "unknown";
  if (!detected.binary.found) return "not-installed";
  if (detected.auth === "none") return "signed-out";
  if (!detected.executableApproved) return "not-approved";
  return detected.auth === "unknown" ? "unknown" : "ready";
};

/** The enabled accounts and gateways that can run one executor, counted. */
export type ExecutorStatus = {
  readonly accounts: number;
  readonly gateways: number;
  readonly kind: ExecutorKind;
  /** Absent without detection; `unknown` when it did not name this one. */
  readonly readiness?: ExecutorReadiness;
};

export const executorStatuses = (
  connections: readonly Connection[],
  /** Empty when `connection.detect` failed, so every executor is unknown. */
  detected?: readonly DetectedExecutor[],
): readonly ExecutorStatus[] =>
  EXECUTOR_KINDS.map((kind) => {
    const enabled = connectionsFor(connections, kind).filter(
      (connection) => connection.state === "enabled",
    );
    const gateways = enabled.filter(
      (connection) => connection.executor === "gateway",
    ).length;
    const found = detected?.find((executor) => executor.executor === kind);
    return {
      accounts: enabled.length - gateways,
      gateways,
      kind,
      ...(detected === undefined ? {} : { readiness: readinessOf(found) }),
    };
  });

/** Every account and gateway on the Node, for the creation sheet. */
export const listCreationConnections = (
  client: CockpitClient,
): Effect.Effect<readonly Connection[], CockpitError> =>
  read("connection.list", (options) =>
    client.listConnections({ limit: 50 }, options),
  ).pipe(Effect.map((page) => page.items));

/** What the Node sees of the installed executor CLIs (`connection.detect`). */
export const detectExecutors = (
  client: CockpitClient,
): Effect.Effect<readonly DetectedExecutor[], CockpitError> =>
  read("connection.detect", (options) =>
    client.detectConnections({}, options),
  ).pipe(Effect.map((result) => result.executors));

/** A named account or gateway a Session can bind to. */
export type ExecutorConnection = Connection;

/** What the Node sees of one installed executor CLI. */
export type ExecutorDetection = DetectedExecutor;

/** A Project checkout a Session runs in. */
export type ExecutionWorkspace = Workspace;

/** A Project's ready execution Workspaces, the main checkout first. */
export const listExecutionWorkspaces = (
  client: CockpitClient,
  projectId: string,
): Effect.Effect<readonly ExecutionWorkspace[], CockpitError> =>
  read("workspace.list", (options) =>
    client.listWorkspaces({ afterCursor: "0", limit: 20, projectId }, options),
  ).pipe(Effect.map((page) => orderExecutionWorkspaces(page.items)));
