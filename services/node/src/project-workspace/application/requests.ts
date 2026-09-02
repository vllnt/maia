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
import type { NodeDatabaseResource } from "../../storage/node-database.js";
import { RepositoryInspector } from "../repository/inspector.js";
import { projectWorkspaceRequestDigest } from "../storage/request-digest.js";
import {
  projectRegisterResultFromCommand,
  workspaceAttachResultFromCommand,
} from "../storage/store.js";

type ProjectWorkspaceControlRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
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

const rejectMultiProjectWorkspaceRequest = Effect.fn(
  "ProjectWorkspace.rejectMultiProjectWorkspaceRequest",
)(() =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "Multi-project Workspace authority is not source-enabled by this node.",
    ),
  ),
);

type ProjectWorkspaceRequestEffect = Effect.fn.Return<
  ProjectWorkspaceResult | ReceiptGetResult | ReceiptListResult,
  NodeRuntimeError,
  RepositoryInspector
>;

export const executeProjectWorkspaceRequest = Effect.fn(
  "ProjectWorkspace.executeRequest",
)(function* (
  database: NodeDatabaseResource,
  request: ProjectWorkspaceControlRequest,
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
    case "workspace.membership.attach":
    case "workspace.select":
      return yield* rejectMultiProjectWorkspaceRequest();
    case "workspace.list":
      return yield* database.listWorkspaces(request.parameters);
    case "workspace.repository.attach":
      return yield* attachRepositoryRequest(database, request);
    case "workspace.show":
      return yield* database.showWorkspace(request.parameters.workspaceId);
  }
});
