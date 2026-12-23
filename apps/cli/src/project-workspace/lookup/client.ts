import type { LocalNodeClient } from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

type Lookups = Pick<
  LocalNodeClient,
  | "discoverProjects"
  | "listWorkspaceCodeHostIssues"
  | "listWorkspaceCodeHostPullRequests"
  | "showWorkspaceCodeHostAccess"
>;

/**
 * The SDK's result of one read, named through `@maiaos/sdk` so a published
 * declaration neither spells out its shape nor imports the protocol.
 */
export type ProjectLookupResult<TName extends keyof Lookups> = Awaited<
  ReturnType<Lookups[TName]>
>;

/** Each read with the SDK's own input and result. */
export type ProjectLookupCliDependencies = {
  [TName in keyof Lookups]: (
    input: Parameters<Lookups[TName]>[0],
  ) => CliNodeEffect<ProjectLookupResult<TName>>;
};

/**
 * Reads that look for repositories on the Node's machine or at a
 * Workspace's code host, on the Node `--node` names. They change nothing.
 */
export const makeProjectLookupClient = (
  node: CliNodeOperations,
): ProjectLookupCliDependencies => ({
  discoverProjects: (input) =>
    node.runNodeClientOperation((client, options) =>
      client.discoverProjects(input, options),
    ),
  listWorkspaceCodeHostIssues: (input) =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostIssues(input, options),
    ),
  listWorkspaceCodeHostPullRequests: (input) =>
    node.runNodeClientOperation((client, options) =>
      client.listWorkspaceCodeHostPullRequests(input, options),
    ),
  showWorkspaceCodeHostAccess: (input) =>
    node.runNodeClientOperation((client, options) =>
      client.showWorkspaceCodeHostAccess(input, options),
    ),
});
