import {
  type ConnectionGithubCreateParameters,
  connectionGithubCreateResultSchema,
  type ConnectionGithubRevokeParameters,
  connectionGithubRevokeResultSchema,
  type ConnectionGithubShowParameters,
  connectionGithubShowResultSchema,
  type PrChecksLogReadParameters,
  prChecksLogReadResultSchema,
  type PrChecksRerunConfirmParameters,
  prChecksRerunConfirmResultSchema,
  type PrChecksRerunPreviewParameters,
  prChecksRerunPreviewResultSchema,
  type PrLinkParameters,
  prLinkResultSchema,
  type PrMergeConfirmParameters,
  prMergeConfirmResultSchema,
  type PrMergePreviewParameters,
  prMergePreviewResultSchema,
  type PrStatusParameters,
  prStatusResultSchema,
  type PrUnlinkParameters,
  prUnlinkResultSchema,
  type PrWatchParameters,
  prWatchResultSchema,
  PULL_REQUEST_TARGET_TYPE,
  pullRequestOfUrl,
  pullRequestTargetId,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { GithubClient } from "./github.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The GitHub response did not match the request.",
    );
};

/** GitHub names are case-insensitive, and the Node keeps logins in lower case. */
const lower = (values: readonly string[]): readonly string[] =>
  values.map((value) => value.toLowerCase()).toSorted();

const parseCreate = (
  value: unknown,
  input: ConnectionGithubCreateParameters,
) => {
  const result = connectionGithubCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.connection.name === input.name &&
      result.connection.appId === input.appId &&
      result.connection.installationId === input.installationId,
  );
  return result;
};

const parseShow = (value: unknown, input: ConnectionGithubShowParameters) => {
  const result = connectionGithubShowResultSchema.parse(value);
  requireMatch(
    input.connectionId === undefined ||
      (result.connections.length <= 1 &&
        result.connections.every(
          ({ connectionId }) => connectionId === input.connectionId,
        )),
  );
  return result;
};

const parseRevoke = (
  value: unknown,
  input: ConnectionGithubRevokeParameters,
) => {
  const result = connectionGithubRevokeResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.connection.connectionId === input.connectionId &&
      result.expectedRevision === input.expectedRevision,
  );
  return result;
};

const parseLink = (value: unknown, input: PrLinkParameters) => {
  const result = prLinkResultSchema.parse(value);
  const target =
    input.url === undefined
      ? { number: input.number, repository: input.repository }
      : pullRequestOfUrl(input.url);
  requireMatch(
    result.commandId === input.commandId &&
      result.link.connectionId === input.connectionId &&
      result.link.sessionId === input.sessionId &&
      result.link.number === target?.number &&
      result.link.repository.toLowerCase() === target.repository?.toLowerCase(),
  );
  return result;
};

const parseUnlink = (value: unknown, input: PrUnlinkParameters) => {
  const result = prUnlinkResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.link.linkId === input.linkId,
  );
  return result;
};

const parseStatus = (value: unknown, input: PrStatusParameters) => {
  const result = prStatusResultSchema.parse(value);
  requireMatch(result.sessionId === input.sessionId);
  return result;
};

const parseWatch = (value: unknown, input: PrWatchParameters) => {
  const result = prWatchResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.link.linkId === input.linkId &&
      result.link.watching === input.watching &&
      lower(result.link.allowedAuthors).join(",") ===
        lower(input.allowedAuthors).join(","),
  );
  return result;
};

const parseLogRead = (value: unknown, input: PrChecksLogReadParameters) => {
  const result = prChecksLogReadResultSchema.parse(value);
  requireMatch(
    result.linkId === input.linkId &&
      (input.checkRunId === undefined ||
        result.logs.every(({ checkRunId }) => checkRunId === input.checkRunId)),
  );
  return result;
};

const parseRerunPreview = (
  value: unknown,
  input: PrChecksRerunPreviewParameters,
) => {
  const result = prChecksRerunPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId && result.linkId === input.linkId,
  );
  return result;
};

const parseRerunConfirm = (
  value: unknown,
  input: PrChecksRerunConfirmParameters,
) => {
  const result = prChecksRerunConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.linkId === input.linkId &&
      result.inputDigest === input.inputDigest,
  );
  return result;
};

/** A merge preview echoes the command and the pull request it read. */
const parseMergePreview = (value: unknown, input: PrMergePreviewParameters) => {
  const result = prMergePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.repository === input.repository &&
      result.number === input.number,
  );
  return result;
};

/** A merge's receipt is the confirmation's own: its command ID and method, and the pull request, head and method the confirmation named. */
const parseMergeConfirm = (value: unknown, input: PrMergeConfirmParameters) => {
  const result = prMergeConfirmResultSchema.parse(value);
  const { commandId, method, target } = result.receipt;
  requireMatch(
    result.commandId === input.commandId &&
      commandId === input.commandId &&
      method === result.method &&
      result.repository === input.repository &&
      result.number === input.number &&
      result.headRevision === input.headRevision &&
      result.mergeMethod === input.mergeMethod &&
      target.type === PULL_REQUEST_TARGET_TYPE &&
      target.id === pullRequestTargetId(input.repository, input.number),
  );
  return result;
};

type Operations<TError, TKey extends keyof GithubClient> = Pick<
  EffectClient<GithubClient, MaiaClientError | TError>,
  TKey
>;

/** The Connection's changes: create it with the App's key, revoke it. */
const makeConnectionOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<TError, "createGithubConnection" | "revokeGithubConnection"> => ({
  createGithubConnection: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "connection.github.create", parameters },
        { parse: (value) => parseCreate(value, parameters) },
        options,
      ),
      options,
    ),
  revokeGithubConnection: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "connection.github.revoke", parameters },
        { parse: (value) => parseRevoke(value, parameters) },
        options,
      ),
      options,
    ),
});

/** A Session's pull request: link it and read its status. */
const makeLinkOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<TError, "linkPullRequest" | "showPullRequestStatus"> => ({
  linkPullRequest: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "pr.link", parameters },
        { parse: (value) => parseLink(value, parameters) },
        options,
      ),
      options,
    ),
  showPullRequestStatus: (parameters, options) =>
    request(
      { method: "pr.status", parameters },
      { parse: (value) => parseStatus(value, parameters) },
      options,
    ),
});

/** A linked pull request's changes: watch it, unlink it. */
const makeLinkChanges = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<TError, "unlinkPullRequest" | "watchPullRequest"> => ({
  unlinkPullRequest: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "pr.unlink", parameters },
        { parse: (value) => parseUnlink(value, parameters) },
        options,
      ),
      options,
    ),
  watchPullRequest: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "pr.watch", parameters },
        { parse: (value) => parseWatch(value, parameters) },
        options,
      ),
      options,
    ),
});

/** A linked pull request's checks: read their logs, preview and confirm a rerun. */
const makeCheckOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<
  TError,
  | "confirmPullRequestChecksRerun"
  | "previewPullRequestChecksRerun"
  | "readPullRequestCheckLogs"
> => ({
  confirmPullRequestChecksRerun: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "pr.checks.rerun.confirm", parameters },
        { parse: (value) => parseRerunConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewPullRequestChecksRerun: (parameters, options) =>
    request(
      { method: "pr.checks.rerun.preview", parameters },
      { parse: (value) => parseRerunPreview(value, parameters) },
      options,
    ),
  readPullRequestCheckLogs: (parameters, options) =>
    request(
      { method: "pr.checks.log.read", parameters },
      { parse: (value) => parseLogRead(value, parameters) },
      options,
    ),
});

/** An open pull request's merge: preview it, then a person confirms that head. */
const makeMergeOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<
  TError,
  "confirmPullRequestMerge" | "previewPullRequestMerge"
> => ({
  confirmPullRequestMerge: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "pr.merge.confirm", parameters },
        { parse: (value) => parseMergeConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewPullRequestMerge: (parameters, options) =>
    request(
      { method: "pr.merge.preview", parameters },
      { parse: (value) => parseMergePreview(value, parameters) },
      options,
    ),
});

/**
 * GitHub pull requests through a GitHub App Connection. A mutation with an
 * unknown outcome reports `outcome_unknown`; the App's private key travels in
 * the create request alone and no result carries it.
 */
export const makeGithubOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<GithubClient, MaiaClientError | TError> => ({
  ...makeConnectionOperations(request),
  ...makeLinkOperations(request),
  ...makeLinkChanges(request),
  ...makeCheckOperations(request),
  ...makeMergeOperations(request),
  showGithubConnections: (parameters, options) =>
    request(
      { method: "connection.github.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
