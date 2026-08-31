import { createHash } from "node:crypto";

import type {
  ProjectRegisterParameters,
  WorkspaceRepositoryAttachParameters,
} from "@maiaos/protocol";

type MutatingProjectWorkspaceRequest =
  | {
      readonly method: "project.register";
      readonly parameters: ProjectRegisterParameters;
    }
  | {
      readonly method: "workspace.repository.attach";
      readonly parameters: WorkspaceRepositoryAttachParameters;
    };

export const projectWorkspaceRequestDigest = (
  request: MutatingProjectWorkspaceRequest,
): string => {
  const canonical =
    request.method === "project.register"
      ? [
          request.method,
          request.parameters.commandId,
          request.parameters.expectedRevision,
          request.parameters.name,
          request.parameters.rootPath,
        ]
      : [
          request.method,
          request.parameters.commandId,
          request.parameters.expectedRevision,
          request.parameters.name,
          request.parameters.rootPath,
          request.parameters.workspaceId,
        ];
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
};
