import type { LocalNodeStatusResult } from "@maiaos/protocol";

import {
  type Data,
  type Dispatch,
  edge,
  key,
  type Profile,
  type Project,
  type Run,
  type Session,
  type Task,
  type Workspace,
} from "./levels.js";

export const activity = (data: Data) =>
  [
    ...data.sessions.map((item) => ({
      id: item.id,
      kind: "session",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.runs.map((item) => ({
      id: item.id,
      kind: "run",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.tasks.map((item) => ({
      id: item.id,
      kind: "task",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.dispatches.map((item) => ({
      id: item.id,
      kind: "dispatch",
      observedAt: item.updatedAt,
      state: item.state,
    })),
  ]
    .toSorted((a, b) => b.observedAt.localeCompare(a.observedAt))
    .slice(0, 12);

const rootNodes = (status: LocalNodeStatusResult) => [
  {
    durability: "ephemeral",
    id: status.instanceId,
    key: key("node-instance", status.instanceId),
    kind: "node-instance",
    state: status.lifecycle,
  },
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("node", "unavailable"),
    kind: "node",
    reason: "durable_node_identity_unavailable",
  },
];

const projectNodes = (items: readonly Project[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("project", item.id),
    kind: "project",
    revision: item.revision,
  }));

const workspaceNodes = (items: readonly Workspace[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("workspace", item.id),
    kind: "workspace",
    revision: item.revision,
    state: item.state,
  }));

const sessionNodes = (items: readonly Session[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("session", item.id),
    kind: "session",
    revision: item.revision,
    state: item.state,
  }));

const runNodes = (items: readonly Run[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("run", item.id),
    kind: "run",
    revision: item.revision,
    state: item.state,
  }));

const taskNodes = (items: readonly Task[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("task", item.id),
    kind: "task",
    revision: item.revision,
    state: item.state,
  }));

const dispatchNodes = (items: readonly Dispatch[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("dispatch", item.id),
    kind: "dispatch",
    revision: item.revision,
    state: item.state,
  }));

const profileNodes = (items: readonly Profile[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("execution-profile", item.id),
    kind: "execution-profile",
    providerId: item.providerId,
    revision: item.revision,
  }));

const unavailableNodes = () => [
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("execution-instance", "unavailable"),
    kind: "execution-instance",
    reason: "execution_instances_unimplemented",
  },
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("runtime-process", "unavailable"),
    kind: "runtime-process",
    reason: "runtime_process_identity_unavailable",
  },
];

export const nodes = (data: Data) => [
  ...rootNodes(data.root.status),
  ...projectNodes(data.projects),
  ...workspaceNodes(data.workspaces),
  ...sessionNodes(data.sessions),
  ...runNodes(data.runs),
  ...taskNodes(data.tasks),
  ...dispatchNodes(data.dispatches),
  ...profileNodes(data.profiles),
  ...unavailableNodes(),
];

const structureEdges = (data: Data) => [
  ...data.projects.map((item) =>
    edge(
      key("node-instance", data.root.status.instanceId),
      "observes-project",
      key("project", item.id),
    ),
  ),
  ...data.workspaces.map((item) =>
    edge(key("project", item.projectId), "owns", key("workspace", item.id)),
  ),
  ...data.sessions.map((item) =>
    edge(
      key("workspace", item.workspaceId),
      "has-session",
      key("session", item.id),
    ),
  ),
];

const orchestrationEdges = (data: Data) => [
  ...data.runs.map((item) =>
    edge(key("workspace", item.workspaceId), "has-run", key("run", item.id)),
  ),
  ...data.tasks.map((item) =>
    edge(key("run", item.runId), "has-task", key("task", item.id)),
  ),
  ...data.dispatches.map((item) =>
    edge(key("run", item.runId), "has-dispatch", key("dispatch", item.id)),
  ),
];

const executionEdges = (data: Data) =>
  data.execution.map((item) =>
    edge(
      key("workspace", item.workspace.id),
      `${item.resolution.status}:${item.resolution.reason}`,
      key("execution-profile", item.resolution.selectedProfileId),
    ),
  );

export const edges = (data: Data) => [
  ...structureEdges(data),
  ...orchestrationEdges(data),
  ...executionEdges(data),
];
