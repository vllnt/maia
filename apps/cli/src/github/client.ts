import {
  type ConnectionGithubCreateParameters,
  connectionGithubCreateParametersSchema,
  type ConnectionGithubRevokeParameters,
  connectionGithubRevokeParametersSchema,
  type ConnectionGithubShowParameters,
  connectionGithubShowParametersSchema,
  type LocalNodeClient,
  type PrChecksLogReadParameters,
  prChecksLogReadParametersSchema,
  type PrChecksRerunConfirmParameters,
  prChecksRerunConfirmParametersSchema,
  type PrChecksRerunPreviewParameters,
  prChecksRerunPreviewParametersSchema,
  type PrLinkParameters,
  prLinkParametersSchema,
  type PrStatusParameters,
  prStatusParametersSchema,
  type PrUnlinkParameters,
  prUnlinkParametersSchema,
  type PrWatchParameters,
  prWatchParametersSchema,
  type SessionGitShipConfirmParameters,
  type SessionGitShipConfirmResult,
  type SessionGitShipPreviewParameters,
  type SessionGitShipPreviewResult,
  sessionShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

const connectionClient = (node: CliNodeOperations) => ({
  createGithubConnection: (input: ConnectionGithubCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubCreateParametersSchema,
      (client, parameters, options) =>
        client.createGithubConnection(parameters, options),
      { commandId: input.commandId },
    ),
  revokeGithubConnection: (input: ConnectionGithubRevokeParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubRevokeParametersSchema,
      (client, parameters, options) =>
        client.revokeGithubConnection(parameters, options),
      { commandId: input.commandId },
    ),
  showGithubConnections: (input: ConnectionGithubShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubShowParametersSchema,
      (client, parameters, options) =>
        client.showGithubConnections(parameters, options),
    ),
});

const pullRequestClient = (node: CliNodeOperations) => ({
  linkPullRequest: (input: PrLinkParameters) =>
    node.runValidatedNodeOperation(
      input,
      prLinkParametersSchema,
      (client, parameters, options) =>
        client.linkPullRequest(parameters, options),
      { commandId: input.commandId },
    ),
  showPullRequestStatus: (input: PrStatusParameters) =>
    node.runValidatedNodeOperation(
      input,
      prStatusParametersSchema,
      (client, parameters, options) =>
        client.showPullRequestStatus(parameters, options),
    ),
});

/** A linked pull request's changes: unlink it, watch it, and read the Session a watch wakes. */
const linkChangeClient = (node: CliNodeOperations) => ({
  showWatchedSession: (sessionId: string) =>
    node.runValidatedNodeOperation(
      { sessionId },
      sessionShowParametersSchema,
      (client, parameters, options) => client.showSession(parameters, options),
    ),
  unlinkPullRequest: (input: PrUnlinkParameters) =>
    node.runValidatedNodeOperation(
      input,
      prUnlinkParametersSchema,
      (client, parameters, options) =>
        client.unlinkPullRequest(parameters, options),
      { commandId: input.commandId },
    ),
  watchPullRequest: (input: PrWatchParameters) =>
    node.runValidatedNodeOperation(
      input,
      prWatchParametersSchema,
      (client, parameters, options) =>
        client.watchPullRequest(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A linked pull request's failed checks: read their logs, and rerun them after a preview. */
const checksClient = (node: CliNodeOperations) => ({
  confirmPullRequestChecksRerun: (input: PrChecksRerunConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      prChecksRerunConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmPullRequestChecksRerun(parameters, options),
      { commandId: input.commandId },
    ),
  previewPullRequestChecksRerun: (input: PrChecksRerunPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      prChecksRerunPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewPullRequestChecksRerun(parameters, options),
      { commandId: input.commandId },
    ),
  readPullRequestCheckLogs: (input: PrChecksLogReadParameters) =>
    node.runValidatedNodeOperation(
      input,
      prChecksLogReadParametersSchema,
      (client, parameters, options) =>
        client.readPullRequestCheckLogs(parameters, options),
    ),
});

type MergeName = "confirmPullRequestMerge" | "previewPullRequestMerge";
type MergeParameters<TName extends MergeName> = Parameters<
  LocalNodeClient[TName]
>[0];
/** Named, so the declaration refers to the SDK's result rather than spelling it out. */
type MergeResult<TName extends MergeName> = CliNodeEffect<
  Awaited<ReturnType<LocalNodeClient[TName]>>
>;

/** An open pull request's merge: a preview, then a person's confirmation of the head it read. */
const mergeClient = (node: CliNodeOperations) => ({
  confirmPullRequestMerge: (
    input: MergeParameters<"confirmPullRequestMerge">,
  ): MergeResult<"confirmPullRequestMerge"> =>
    node.runNodeClientOperation(
      (client, options) => client.confirmPullRequestMerge(input, options),
      { commandId: input.commandId },
    ),
  previewPullRequestMerge: (
    input: MergeParameters<"previewPullRequestMerge">,
  ): MergeResult<"previewPullRequestMerge"> =>
    node.runNodeClientOperation(
      (client, options) => client.previewPullRequestMerge(input, options),
      { commandId: input.commandId },
    ),
});

/** A coding Session's ship: a preview of the commit, push and pull request, then a person's confirmation. */
const shipClient = (node: CliNodeOperations) => ({
  confirmSessionGitShip: (
    input: SessionGitShipConfirmParameters,
  ): CliNodeEffect<SessionGitShipConfirmResult> =>
    node.runNodeClientOperation(
      (client, options) => client.confirmSessionGitShip(input, options),
      { commandId: input.commandId },
    ),
  previewSessionGitShip: (
    input: SessionGitShipPreviewParameters,
  ): CliNodeEffect<SessionGitShipPreviewResult> =>
    node.runNodeClientOperation(
      (client, options) => client.previewSessionGitShip(input, options),
      { commandId: input.commandId },
    ),
});

/**
 * GitHub through the public SDK: a Connection the operator creates, shows and
 * revokes, and a Session's pull request linked, read, watched and unlinked. A change
 * carries its command ID, so an unknown outcome names what to reconcile.
 */
export const makeGithubCliClient = (node: CliNodeOperations) => ({
  ...connectionClient(node),
  ...pullRequestClient(node),
  ...linkChangeClient(node),
  ...checksClient(node),
  ...mergeClient(node),
  ...shipClient(node),
});

export type GithubCliDependencies = ReturnType<typeof makeGithubCliClient>;
