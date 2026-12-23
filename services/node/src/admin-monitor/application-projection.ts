import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  activity,
  type AdminMonitorApplicationReads,
  CHILD_PAGE_LIMIT,
  collect,
  type Data,
  edges,
  MAX_APPLICATION_READS,
  nodes,
  PROJECT_LIMIT,
  RUN_PAGE_LIMIT,
  summary,
  TASK_PAGE_LIMIT,
} from "./application-projection/index.js";
import type { AdminMonitorSnapshotReader } from "./service/index.js";
export { type AdminMonitorApplicationReads } from "./application-projection/index.js";

const projection = (data: Data) => ({
  activity: activity(data),
  graph: { edges: edges(data), nodes: nodes(data) },
  projects: data.projects.map((item) => ({
    id: item.id,
    name: item.name,
    revision: item.revision,
    status: "available",
  })),
  runtimes: data.profiles.map((item) => ({
    id: item.id,
    kind: "execution-profile",
    name: item.name,
    status: "unavailable",
  })),
  sessions: data.sessions.map((item) => ({
    id: item.id,
    revision: item.revision,
    state: item.state,
  })),
  summary: summary(data),
});

const readSnapshot = Effect.fn("AdminMonitor.readApplicationSnapshot")(
  function* (reads: AdminMonitorApplicationReads) {
    const data = yield* collect(reads);
    if (data.applicationReadCount > MAX_APPLICATION_READS) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "Admin monitor application read budget exceeded.",
        ),
      );
    }
    return projection(data);
  },
);

export const makeAdminMonitorSnapshotReader =
  (reads: AdminMonitorApplicationReads): AdminMonitorSnapshotReader =>
  () =>
    readSnapshot(reads);

export const adminMonitorReadLimits = {
  childPage: CHILD_PAGE_LIMIT,
  projects: PROJECT_LIMIT,
  runPage: RUN_PAGE_LIMIT,
  taskPage: TASK_PAGE_LIMIT,
  total: MAX_APPLICATION_READS,
} as const;
