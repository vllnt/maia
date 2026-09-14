import { createHash } from "node:crypto";

import type {
  ProjectContextRecordParameters,
  ProjectRegisterParameters,
  WorkspaceMembershipAttachParameters,
  WorkspaceRepositoryAttachParameters,
  WorkspaceSelectParameters,
} from "@maiaos/protocol";

type MutatingProjectWorkspaceRequest =
  | {
      readonly method: "project.context.record";
      readonly parameters: ProjectContextRecordParameters;
    }
  | {
      readonly method: "project.register";
      readonly parameters: ProjectRegisterParameters;
    }
  | {
      readonly method: "workspace.membership.attach";
      readonly parameters: WorkspaceMembershipAttachParameters;
    }
  | {
      readonly method: "workspace.repository.attach";
      readonly parameters: WorkspaceRepositoryAttachParameters;
    }
  | {
      readonly method: "workspace.select";
      readonly parameters: WorkspaceSelectParameters;
    };

const canonicalProjectMutation = (
  request: Extract<
    MutatingProjectWorkspaceRequest,
    { method: "project.register" | "workspace.repository.attach" }
  >,
): readonly string[] => [
  request.method,
  request.parameters.commandId,
  request.parameters.expectedRevision,
  request.parameters.name,
  request.parameters.rootPath,
  ...(request.method === "workspace.repository.attach"
    ? [request.parameters.workspaceId]
    : []),
];

const canonicalContextMutation = (
  request: Extract<
    MutatingProjectWorkspaceRequest,
    { method: "workspace.membership.attach" | "workspace.select" }
  >,
): readonly string[] => [
  request.method,
  request.parameters.commandId,
  ...(request.method === "workspace.select"
    ? [
        request.parameters.expectedActiveContextRevision,
        request.parameters.expectedActiveWorkspaceId,
      ]
    : []),
  request.parameters.expectedContextRevision,
  request.parameters.expectedWorkspaceRevision,
  request.parameters.projectId,
  request.parameters.repositoryId,
  request.parameters.workspaceId,
];

const canonicalProjectContextMutation = (
  request: Extract<
    MutatingProjectWorkspaceRequest,
    { method: "project.context.record" }
  >,
): readonly string[] => [
  request.method,
  request.parameters.attribution,
  request.parameters.body,
  request.parameters.commandId,
  request.parameters.projectId,
];

const canonicalMutation = (
  request: MutatingProjectWorkspaceRequest,
): readonly string[] => {
  if (request.method === "project.context.record") {
    return canonicalProjectContextMutation(request);
  }
  if (
    request.method === "project.register" ||
    request.method === "workspace.repository.attach"
  ) {
    return canonicalProjectMutation(request);
  }
  return canonicalContextMutation(request);
};

export const projectWorkspaceRequestDigest = (
  request: MutatingProjectWorkspaceRequest,
): string =>
  createHash("sha256")
    .update(JSON.stringify(canonicalMutation(request)))
    .digest("hex");
