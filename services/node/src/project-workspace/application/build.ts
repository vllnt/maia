import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { RepositoryInspector } from "../repository/index.js";
import {
  projectContextRecordResultFromCommand,
  projectRegisterResultFromCommand,
  projectWorkspaceRequestDigest,
  workspaceAttachResultFromCommand,
  workspaceMembershipResultFromCommand,
  workspaceSelectResultFromCommand,
} from "../storage/index.js";

export type ProjectWorkspaceControlRequest = Extract<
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

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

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

export const recordProjectContextRequest = Effect.fn(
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

export const registerProjectRequest = Effect.fn(
  "ProjectWorkspace.registerProject",
)(function* (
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
  const inspected = yield* inspector.inspect(projectInspectionRequest(request));
  return yield* database.registerProject({
    actorId: LOCAL_USER_ACTOR_ID,
    inspected,
    parameters: request.parameters,
    requestDigest,
    verifyRepositoryIdentity: inspector.revalidate(inspected),
  });
});

export const attachRepositoryRequest = Effect.fn(
  "ProjectWorkspace.attachRepository",
)(function* (database: NodeDatabaseResource, request: AttachRepositoryRequest) {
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
});

export const attachMembershipRequest = Effect.fn(
  "ProjectWorkspace.attachMembership",
)(function* (database: NodeDatabaseResource, request: AttachMembershipRequest) {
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
});

export const selectWorkspaceRequest = Effect.fn(
  "ProjectWorkspace.selectWorkspace",
)(function* (database: NodeDatabaseResource, request: SelectWorkspaceRequest) {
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
});
