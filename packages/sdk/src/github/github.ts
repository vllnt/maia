import type {
  ConnectionGithubCreateParameters,
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeParameters,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowParameters,
  ConnectionGithubShowResult,
  PrLinkParameters,
  PrLinkResult,
  PrStatusParameters,
  PrStatusResult,
  PrUnlinkParameters,
  PrUnlinkResult,
  PrWatchParameters,
  PrWatchResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type GithubClient = {
  readonly createGithubConnection: (
    parameters: ConnectionGithubCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGithubCreateResult>;
  readonly linkPullRequest: (
    parameters: PrLinkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrLinkResult>;
  readonly revokeGithubConnection: (
    parameters: ConnectionGithubRevokeParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGithubRevokeResult>;
  readonly showGithubConnections: (
    parameters: ConnectionGithubShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGithubShowResult>;
  readonly showPullRequestStatus: (
    parameters: PrStatusParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrStatusResult>;
  readonly unlinkPullRequest: (
    parameters: PrUnlinkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrUnlinkResult>;
  readonly watchPullRequest: (
    parameters: PrWatchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrWatchResult>;
};
