import { createHash, randomBytes } from "node:crypto";
import type { Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import type { MonitorBootstrapCreateResult } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { AdminMonitorSnapshotReader } from "../application-projection/index.js";

export const MAX_HEADER_BYTES = 8 * 1024;
export const MAX_HEADER_COUNT = 32;
export const MAX_URL_BYTES = 1024;
export const MAX_BODY_CHUNKS = 32;
export const TOKEN_LENGTH = 43;
const TOKEN_BYTES = 32;

export type AdminMonitorPolicy = {
  readonly bootstrapTtlMs: number;
  readonly closeGraceMs: number;
  readonly housekeepingIntervalMs: number;
  readonly idleCloseMs: number;
  readonly maximumConnections: number;
  readonly maximumSessions: number;
  readonly refreshIntervalMs: number;
  readonly requestTimeoutMs: number;
  readonly sessionAbsoluteTtlMs: number;
  readonly sessionIdleTtlMs: number;
  readonly snapshotTimeoutMs: number;
};

const PRODUCTION_POLICY: AdminMonitorPolicy = {
  bootstrapTtlMs: 60_000,
  closeGraceMs: 2000,
  housekeepingIntervalMs: 1000,
  idleCloseMs: 30_000,
  maximumConnections: 8,
  maximumSessions: 2,
  refreshIntervalMs: 2000,
  requestTimeoutMs: 5000,
  sessionAbsoluteTtlMs: 30 * 60_000,
  sessionIdleTtlMs: 5 * 60_000,
  snapshotTimeoutMs: 5000,
};

export type BootstrapAuthority = {
  readonly digest: Buffer;
  readonly expiresAt: number;
};

export type BrowserSession = {
  readonly absoluteExpiresAt: number;
  readonly lastUsedAt: number;
  readonly listenerGeneration: string;
  readonly listenerPort: number;
  readonly sseActive: boolean;
};

export type Listener = {
  readonly generation: string;
  readonly origin: string;
  readonly port: number;
  readonly server: Server;
  readonly sockets: Set<Socket>;
  readonly streams: Map<ServerResponse, string>;
};

export type MonitorState = {
  activeRequests: number;
  bootstrap?: BootstrapAuthority;
  closed: boolean;
  idleSince?: number;
  listener?: Listener;
  readonly sessions: Map<string, BrowserSession>;
};

export type AdminMonitorBootstrap = MonitorBootstrapCreateResult;

export type AdminMonitorService = {
  readonly close: Effect.Effect<void, NodeRuntimeError>;
  readonly createBootstrap: Effect.Effect<
    AdminMonitorBootstrap,
    NodeRuntimeError
  >;
};

export type AdminMonitorServiceOptions = {
  readonly instanceId: string;
  readonly readSnapshot: AdminMonitorSnapshotReader;
  /** Deterministic lifecycle seams for focused ownership tests. */
  readonly testOnlyHooks?: {
    readonly afterListenerBind?: (listener: Listener) => Effect.Effect<void>;
    readonly beforeListenerRelease?: (
      reason: "idle" | "service",
      listener: Listener,
    ) => Effect.Effect<void>;
  };
  /** Test timing and capacity reductions; product composition must omit it. */
  readonly testOnlyPolicy?: Partial<AdminMonitorPolicy>;
};

export const digest = (value: string): Buffer =>
  createHash("sha256").update(value, "utf8").digest();

export const token = (): string =>
  randomBytes(TOKEN_BYTES).toString("base64url");

export const normalizePolicy = (
  override: Partial<AdminMonitorPolicy> | undefined,
): AdminMonitorPolicy => {
  const policy = { ...PRODUCTION_POLICY, ...override };
  const invalid = Object.entries(policy).find(
    ([, value]) => !Number.isSafeInteger(value) || value <= 0,
  );
  if (invalid !== undefined) {
    throw new TypeError(`Admin monitor policy ${invalid[0]} must be positive.`);
  }
  return policy;
};
