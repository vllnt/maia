import type {
  ProjectWorkspaceResult,
  ReceiptGetResult,
  ReceiptListResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type {
  ContainerRequest,
  ProjectMetadataRequest,
} from "../contract/index.js";
import type { RepositoryInspector } from "../repository/index.js";

import {
  attachMembershipRequest,
  attachRepositoryRequest,
  LOCAL_USER_ACTOR_ID,
  type ProjectWorkspaceControlRequest,
  recordProjectContextRequest,
  registerProjectRequest,
  selectWorkspaceRequest,
} from "./build.js";

type ProjectWorkspaceRequestEffect = Effect.fn.Return<
  ProjectWorkspaceResult | ReceiptGetResult | ReceiptListResult,
  NodeRuntimeError,
  RepositoryInspector
>;

const executeProjectContextRequest = Effect.fn(
  "ProjectWorkspace.executeProjectContextRequest",
)(function* (
  database: NodeDatabaseResource,
  request: Extract<
    ProjectWorkspaceControlRequest,
    {
      readonly method:
        | "project.context.list"
        | "project.context.record"
        | "project.context.show";
    }
  >,
): ProjectWorkspaceRequestEffect {
  switch (request.method) {
    case "project.context.list":
      return yield* database.listProjectContext(request.parameters);
    case "project.context.record":
      return yield* recordProjectContextRequest(database, request);
    case "project.context.show":
      return yield* database.showProjectContext(request.parameters);
  }
});

const isProjectContextRequest = (
  request: ProjectWorkspaceControlRequest,
): request is Extract<
  ProjectWorkspaceControlRequest,
  {
    readonly method:
      | "project.context.list"
      | "project.context.record"
      | "project.context.show";
  }
> => request.method.startsWith("project.context.");

type LegacyProjectWorkspaceRequest = Exclude<
  ProjectWorkspaceControlRequest,
  {
    readonly method:
      | "project.context.list"
      | "project.context.record"
      | "project.context.show";
  }
>;

const executeLegacyProjectWorkspaceRequest = Effect.fn(
  "ProjectWorkspace.executeLegacyRequest",
)(function* (
  database: NodeDatabaseResource,
  request: LegacyProjectWorkspaceRequest,
): ProjectWorkspaceRequestEffect {
  switch (request.method) {
    case "project.list":
      return yield* database.listProjects(request.parameters);
    case "project.register":
      return yield* registerProjectRequest(database, request);
    case "project.show":
      return yield* database.showProject(request.parameters.projectId);
    case "receipt.get":
      return yield* database.getReceipt(request.parameters.commandId);
    case "receipt.list":
      return yield* database.listReceipts(request.parameters);
    case "workspace.context.show":
      return yield* database.showActiveWorkspaceContext();
    case "workspace.membership.attach":
      return yield* attachMembershipRequest(database, request);
    case "workspace.select":
      return yield* selectWorkspaceRequest(database, request);
    case "workspace.list":
      return yield* database.listWorkspaces(request.parameters);
    case "workspace.repository.attach":
      return yield* attachRepositoryRequest(database, request);
    case "workspace.show":
      return yield* database.showWorkspace(request.parameters.workspaceId);
  }
});

export const executeProjectWorkspaceContainerRequest = Effect.fn(
  "ProjectWorkspace.executeContainerRequest",
)(
  (
    database: Pick<NodeDatabaseResource, "executeContainerRequest">,
    request: ContainerRequest,
  ) => database.executeContainerRequest(LOCAL_USER_ACTOR_ID, request),
);

export const executeProjectMetadataRequest = Effect.fn(
  "ProjectWorkspace.executeProjectMetadataRequest",
)(
  (
    database: Pick<NodeDatabaseResource, "executeProjectMetadataRequest">,
    request: ProjectMetadataRequest,
  ) => database.executeProjectMetadataRequest(LOCAL_USER_ACTOR_ID, request),
);

export const executeProjectWorkspaceRequest = Effect.fn(
  "ProjectWorkspace.executeRequest",
)(function* (
  database: NodeDatabaseResource,
  request: ProjectWorkspaceControlRequest,
): ProjectWorkspaceRequestEffect {
  return isProjectContextRequest(request)
    ? yield* executeProjectContextRequest(database, request)
    : yield* executeLegacyProjectWorkspaceRequest(database, request);
});
