import type {
  LocalNodeRequestPayload,
  ProjectWorkspaceResult,
  ReceiptGetResult,
  ReceiptListResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { NodeDatabaseResource } from "../../storage/database/node-database.js";
import type { ContainerRequest } from "../container-contract.js";
import type { ProjectMetadataRequest } from "../project-metadata-contract.js";
import { RepositoryInspector } from "../repository/inspector.js";
import {
  workspaceMembershipResultFromCommand,
  workspaceSelectResultFromCommand,
} from "../storage/context.js";
import { projectContextRecordResultFromCommand } from "../storage/project-context.js";
import { projectWorkspaceRequestDigest } from "../storage/request-digest.js";
import {
  projectRegisterResultFromCommand,
  workspaceAttachResultFromCommand,
} from "../storage/store.js";

type ProjectWorkspaceControlRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "project.context.list"
      | "project.context.record"
      | "project.context.show"
      | "project.list"
      | "project.register"
      | "project.show"
      | "receipt.get"
      | "receipt.list"
      | "workspace.context.show"
      | "workspace.list"
      | "workspace.membership.attach"
      | "workspace.repository.attach"
      | "workspace.select"
      | "workspace.show";
  }
>;

type ProjectWorkspaceRequest = Exclude<
  ProjectWorkspaceControlRequest,
  { readonly method: "receipt.get" | "receipt.list" }
>;

type AttachRepositoryRequest = Extract<
  ProjectWorkspaceRequest,
  { method: "workspace.repository.attach" }
>;
type AttachMembershipRequest = Extract<
  ProjectWorkspaceRequest,
  { method: "workspace.membership.attach" }
>;
type SelectWorkspaceRequest = Extract<
  ProjectWorkspaceRequest,
  { method: "workspace.select" }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

const decodePersistedProjectRegistration = Effect.fn(
  "ProjectWorkspace.decodePersistedProjectRegistration",
)(
  (
    commandId: string,
    persisted: Parameters<typeof projectRegisterResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted project registration result is invalid.",
        ),
      try: () => projectRegisterResultFromCommand(commandId, persisted),
    }),
);

const decodePersistedRepositoryAttachment = Effect.fn(
  "ProjectWorkspace.decodePersistedRepositoryAttachment",
)(
  (
    commandId: string,
    persisted: Parameters<typeof workspaceAttachResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted repository attachment result is invalid.",
        ),
      try: () => workspaceAttachResultFromCommand(commandId, persisted),
    }),
);

const decodePersistedMembershipAttachment = Effect.fn(
  "ProjectWorkspace.decodePersistedMembershipAttachment",
)(
  (
    commandId: string,
    persisted: Parameters<typeof workspaceMembershipResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted Workspace membership result is invalid.",
        ),
      try: () => workspaceMembershipResultFromCommand(commandId, persisted),
    }),
);

const decodePersistedWorkspaceSelection = Effect.fn(
  "ProjectWorkspace.decodePersistedWorkspaceSelection",
)(
  (
    commandId: string,
    persisted: Parameters<typeof workspaceSelectResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted Workspace selection result is invalid.",
        ),
      try: () => workspaceSelectResultFromCommand(commandId, persisted),
    }),
);

const projectInspectionRequest = (
  request: Extract<ProjectWorkspaceRequest, { method: "project.register" }>,
) => ({
  owner: {
    commandId: request.parameters.commandId,
    kind: "git-inspection" as const,
  },
  rootPath: request.parameters.rootPath,
});

const attachmentInspectionRequest = (request: AttachRepositoryRequest) => ({
  owner: {
    commandId: request.parameters.commandId,
    kind: "git-inspection" as const,
    workspaceId: request.parameters.workspaceId,
  },
  rootPath: request.parameters.rootPath,
});

const decodePersistedProjectContextRecord = Effect.fn(
  "ProjectWorkspace.decodePersistedProjectContextRecord",
)(
  (
    commandId: string,
    persisted: Parameters<typeof projectContextRecordResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted project context record is invalid.",
        ),
      try: () => projectContextRecordResultFromCommand(commandId, persisted),
    }),
);

const recordProjectContextRequest = Effect.fn(
  "ProjectWorkspace.recordProjectContext",
)(function* (
  database: NodeDatabaseResource,
  request: Extract<
    ProjectWorkspaceRequest,
    { method: "project.context.record" }
  >,
) {
  const requestDigest = projectWorkspaceRequestDigest(request);
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest,
  });
  if (existing !== undefined) {
    return yield* decodePersistedProjectContextRecord(
      request.parameters.commandId,
      existing,
    );
  }
  return yield* database.recordProjectContext({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest,
  });
});

const registerProjectRequest = Effect.fn("ProjectWorkspace.registerProject")(
  function* (
    database: NodeDatabaseResource,
    request: Extract<ProjectWorkspaceRequest, { method: "project.register" }>,
  ) {
    const requestDigest = projectWorkspaceRequestDigest(request);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      return yield* decodePersistedProjectRegistration(
        request.parameters.commandId,
        existing,
      );
    }
    const inspector = yield* RepositoryInspector;
    const inspected = yield* inspector.inspect(
      projectInspectionRequest(request),
    );
    return yield* database.registerProject({
      actorId: LOCAL_USER_ACTOR_ID,
      inspected,
      parameters: request.parameters,
      requestDigest,
      verifyRepositoryIdentity: inspector.revalidate(inspected),
    });
  },
);

const attachRepositoryRequest = Effect.fn("ProjectWorkspace.attachRepository")(
  function* (database: NodeDatabaseResource, request: AttachRepositoryRequest) {
    const requestDigest = projectWorkspaceRequestDigest(request);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      return yield* decodePersistedRepositoryAttachment(
        request.parameters.commandId,
        existing,
      );
    }
    const inspector = yield* RepositoryInspector;
    const inspected = yield* inspector.inspect(
      attachmentInspectionRequest(request),
    );
    return yield* database.attachWorkspaceRepository({
      actorId: LOCAL_USER_ACTOR_ID,
      inspected,
      parameters: request.parameters,
      requestDigest,
      verifyRepositoryIdentity: inspector.revalidate(inspected),
    });
  },
);

const attachMembershipRequest = Effect.fn("ProjectWorkspace.attachMembership")(
  function* (database: NodeDatabaseResource, request: AttachMembershipRequest) {
    const requestDigest = projectWorkspaceRequestDigest(request);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      return yield* decodePersistedMembershipAttachment(
        request.parameters.commandId,
        existing,
      );
    }
    return yield* database.attachWorkspaceMembership({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      requestDigest,
    });
  },
);

const selectWorkspaceRequest = Effect.fn("ProjectWorkspace.selectWorkspace")(
  function* (database: NodeDatabaseResource, request: SelectWorkspaceRequest) {
    const requestDigest = projectWorkspaceRequestDigest(request);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      return yield* decodePersistedWorkspaceSelection(
        request.parameters.commandId,
        existing,
      );
    }
    return yield* database.selectWorkspace({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      requestDigest,
    });
  },
);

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
