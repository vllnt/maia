import type {
  ConnectionGithubCreateParameters,
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeParameters,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowParameters,
  ConnectionGithubShowResult,
  PrChecksLogReadParameters,
  PrChecksLogReadResult,
  PrChecksRerunConfirmParameters,
  PrChecksRerunConfirmResult,
  PrChecksRerunPreviewParameters,
  PrChecksRerunPreviewResult,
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
  /** Reruns the failed check runs a preview showed; a person confirms it, never an agent. */
  readonly confirmPullRequestChecksRerun: (
    parameters: PrChecksRerunConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrChecksRerunConfirmResult>;
  readonly createGithubConnection: (
    parameters: ConnectionGithubCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionGithubCreateResult>;
  readonly linkPullRequest: (
    parameters: PrLinkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrLinkResult>;
  /** Previews a rerun of a linked pull request's failed check runs; it changes nothing. */
  readonly previewPullRequestChecksRerun: (
    parameters: PrChecksRerunPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrChecksRerunPreviewResult>;
  /** The end of a linked pull request's failed check runs' logs, as untrusted text. */
  readonly readPullRequestCheckLogs: (
    parameters: PrChecksLogReadParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PrChecksLogReadResult>;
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
