import { createHash } from "node:crypto";

import type {
  ProjectRegisterParameters,
  WorkspaceMembershipAttachParameters,
  WorkspaceRepositoryAttachParameters,
  WorkspaceSelectParameters,
} from "@maiaos/protocol";

type MutatingProjectWorkspaceRequest =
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

export const projectWorkspaceRequestDigest = (
  request: MutatingProjectWorkspaceRequest,
): string => {
  const canonical =
    request.method === "project.register" ||
    request.method === "workspace.repository.attach"
      ? canonicalProjectMutation(request)
      : canonicalContextMutation(request);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
};
