import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import { namedRuntimeSchema } from "../../runtime-schema/index.js";

import {
  codeHostAccessEffectSchema,
  codeHostIssueEffectSchema,
  codeHostPullRequestEffectSchema,
  workspaceCodeHostAccessShowParametersEffectSchema,
  workspaceCodeHostAccessShowResultEffectSchema,
  workspaceCodeHostIssuesListParametersEffectSchema,
  workspaceCodeHostIssuesListResultEffectSchema,
  workspaceCodeHostPullRequestsListParametersEffectSchema,
  workspaceCodeHostPullRequestsListResultEffectSchema,
} from "./effect-schema.js";

export const codeHostAccessSchema = makeEffectRuntimeSchema(
  codeHostAccessEffectSchema,
);
/** Whether Maia may read a Workspace's repository on its code host, and if not, why. */
export type CodeHostAccess = InferRuntimeSchema<typeof codeHostAccessSchema>;
export const codeHostPullRequestSchema = makeEffectRuntimeSchema(
  codeHostPullRequestEffectSchema,
);
export type CodeHostPullRequest = InferRuntimeSchema<
  typeof codeHostPullRequestSchema
>;
export const codeHostIssueSchema = makeEffectRuntimeSchema(
  codeHostIssueEffectSchema,
);
export type CodeHostIssue = InferRuntimeSchema<typeof codeHostIssueSchema>;
/** How fresh a cached code host answer is. */
type CodeHostFreshness = {
  readonly observedAt: string;
  readonly refreshError?: "rate_limited" | "unavailable" | undefined;
  readonly refreshing: boolean;
  readonly workspaceId: string;
};
type CodeHostList<TMethod extends string, TItem> = CodeHostFreshness & {
  readonly access: CodeHostAccess;
  readonly items: readonly TItem[];
  readonly method: TMethod;
  readonly nextCursor?: string | undefined;
};
export const workspaceCodeHostAccessShowParametersSchema =
  makeEffectRuntimeSchema(workspaceCodeHostAccessShowParametersEffectSchema);
export type WorkspaceCodeHostAccessShowParameters = InferRuntimeSchema<
  typeof workspaceCodeHostAccessShowParametersSchema
>;
export type WorkspaceCodeHostAccessShowResult = CodeHostFreshness & {
  readonly access: CodeHostAccess;
  readonly method: "workspace.code-host.access.show";
};
export const workspaceCodeHostAccessShowResultSchema =
  namedRuntimeSchema<WorkspaceCodeHostAccessShowResult>()(
    makeEffectRuntimeSchema(workspaceCodeHostAccessShowResultEffectSchema),
  );
export const workspaceCodeHostPullRequestsListParametersSchema =
  makeEffectRuntimeSchema(
    workspaceCodeHostPullRequestsListParametersEffectSchema,
  );
export type WorkspaceCodeHostPullRequestsListParameters = InferRuntimeSchema<
  typeof workspaceCodeHostPullRequestsListParametersSchema
>;
export type WorkspaceCodeHostPullRequestsListResult = CodeHostList<
  "workspace.code-host.pull-requests.list",
  CodeHostPullRequest
>;
export const workspaceCodeHostPullRequestsListResultSchema =
  namedRuntimeSchema<WorkspaceCodeHostPullRequestsListResult>()(
    makeEffectRuntimeSchema(
      workspaceCodeHostPullRequestsListResultEffectSchema,
    ),
  );
export const workspaceCodeHostIssuesListParametersSchema =
  makeEffectRuntimeSchema(workspaceCodeHostIssuesListParametersEffectSchema);
export type WorkspaceCodeHostIssuesListParameters = InferRuntimeSchema<
  typeof workspaceCodeHostIssuesListParametersSchema
>;
export type WorkspaceCodeHostIssuesListResult = CodeHostList<
  "workspace.code-host.issues.list",
  CodeHostIssue
>;
export const workspaceCodeHostIssuesListResultSchema =
  namedRuntimeSchema<WorkspaceCodeHostIssuesListResult>()(
    makeEffectRuntimeSchema(workspaceCodeHostIssuesListResultEffectSchema),
  );
