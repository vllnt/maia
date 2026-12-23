import type { IncomingMessage, ServerResponse } from "node:http";

import type { Semaphore, SynchronizedRef } from "effect";

import type { AdminMonitorSnapshotReader } from "../application-projection/index.js";

import { send } from "./http.js";
import type { AdminMonitorFork } from "./listener.js";
import type { AdminMonitorPolicy, Listener, MonitorState } from "./model.js";

export type AdminMonitorRouteContext = {
  readonly policy: AdminMonitorPolicy;
  readonly readSnapshot: AdminMonitorSnapshotReader;
  readonly runFork: AdminMonitorFork;
  readonly snapshotPermits: Semaphore.Semaphore;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
};

export type RouteRequest = {
  readonly listener: Listener;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

export const methodNotAllowed = (
  response: ServerResponse,
  allow: string,
): void => {
  response.setHeader("Allow", allow);
  send(response, {
    body: JSON.stringify({ error: "method_not_allowed" }),
    status: 405,
  });
};
