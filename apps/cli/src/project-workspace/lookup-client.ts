import type { LocalNodeClient } from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

type InputOf<TName extends keyof LocalNodeClient> = Parameters<
  LocalNodeClient[TName]
>[0];

/**
 * Reads that look for repositories on the Node's machine or at a
 * Workspace's code host, on the Node `--node` names. They change nothing.
 */
export const makeProjectLookupClient = (node: CliNodeOperations) => ({
  discoverProjects: (input: InputOf<"discoverProjects">) =>
    node.runNodeClientOperation((client, options) =>
      client.discoverProjects(input, options),
    ),
  listWorkspaceCodeHostIssues: (
    input: InputOf<"listWorkspaceCodeHostIssues">,
  ) =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostIssues(input, options),
    ),
  listWorkspaceCodeHostPullRequests: (
    input: InputOf<"listWorkspaceCodeHostPullRequests">,
  ) =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostPullRequests(input, options),
    ),
  showWorkspaceCodeHostAccess: (
    input: InputOf<"showWorkspaceCodeHostAccess">,
  ) =>
    node.runNodeClientOperation((client, options) =>
      client.showWorkspaceCodeHostAccess(input, options),
    ),
});

export type ProjectLookupCliDependencies = ReturnType<
  typeof makeProjectLookupClient
>;
