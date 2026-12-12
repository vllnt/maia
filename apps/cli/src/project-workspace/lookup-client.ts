import type { LocalNodeClient } from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

type InputOf<TName extends keyof LocalNodeClient> = Parameters<
  LocalNodeClient[TName]
>[0];

/**
 * The SDK's result, named so the published declaration refers to it through
 * `@maiaos/sdk` instead of spelling out its shape or importing the protocol.
 */
type ResultOf<TName extends keyof LocalNodeClient> = Awaited<
  ReturnType<LocalNodeClient[TName]>
>;

/**
 * Reads that look for repositories on the Node's machine or at a
 * Workspace's code host, on the Node `--node` names. They change nothing.
 */
export const makeProjectLookupClient = (node: CliNodeOperations) => ({
  discoverProjects: (
    input: InputOf<"discoverProjects">,
  ): CliNodeEffect<ResultOf<"discoverProjects">> =>
    node.runNodeClientOperation((client, options) =>
      client.discoverProjects(input, options),
    ),
  listWorkspaceCodeHostIssues: (
    input: InputOf<"listWorkspaceCodeHostIssues">,
  ): CliNodeEffect<ResultOf<"listWorkspaceCodeHostIssues">> =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostIssues(input, options),
    ),
  listWorkspaceCodeHostPullRequests: (
    input: InputOf<"listWorkspaceCodeHostPullRequests">,
  ): CliNodeEffect<ResultOf<"listWorkspaceCodeHostPullRequests">> =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostPullRequests(input, options),
    ),
  showWorkspaceCodeHostAccess: (
    input: InputOf<"showWorkspaceCodeHostAccess">,
  ): CliNodeEffect<ResultOf<"showWorkspaceCodeHostAccess">> =>
    node.runNodeClientOperation((client, options) =>
      client.showWorkspaceCodeHostAccess(input, options),
    ),
});

export type ProjectLookupCliDependencies = ReturnType<
  typeof makeProjectLookupClient
>;
