import type { LocalNodeClient } from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

type InputOf<TName extends keyof LocalNodeClient> = Parameters<
  LocalNodeClient[TName]
>[0];

/** Named so the declaration refers to the SDK's result instead of spelling out its schema-inferred shape. */
type DiscoveredProjects = Awaited<
  ReturnType<LocalNodeClient["discoverProjects"]>
>;

/**
 * Reads that look for repositories on the Node's machine or at a
 * Workspace's code host, on the Node `--node` names. They change nothing.
 */
export const makeProjectLookupClient = (node: CliNodeOperations) => ({
  discoverProjects: (
    input: InputOf<"discoverProjects">,
  ): CliNodeEffect<DiscoveredProjects> =>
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
