import { Effect } from "effect";

import {
  executeGithubRequestAs,
  type GithubRequestServices,
  type GithubResult,
} from "../../github/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";

import {
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

type OwnPullRequestRequest = Extract<
  SessionControlRequest,
  {
    readonly method:
      | "pr.checks.log.read"
      | "pr.checks.rerun.preview"
      | "pr.link"
      | "pr.status"
      | "pr.unlink";
  }
>;

const OWN_PULL_REQUEST_METHODS: ReadonlySet<string> = new Set([
  "pr.checks.log.read",
  "pr.checks.rerun.preview",
  "pr.link",
  "pr.status",
  "pr.unlink",
]);

export const isOwnPullRequestRequest = (
  request: SessionControlRequest,
): request is OwnPullRequestRequest =>
  OWN_PULL_REQUEST_METHODS.has(request.method);

/**
 * Passes for a live link of the principal's own Session. Another Session's
 * link, an unknown one and one unlinked already are `role_denied` alike, so a
 * refusal reveals nothing about other Sessions.
 */
const requireOwnLink = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  linkId: string,
) =>
  github.database
    .executeGithubRequest(sessionActorId(principal), {
      method: "pr.status",
      parameters: { sessionId: principal.sessionId },
    })
    .pipe(
      Effect.flatMap((status) =>
        status.method === "pr.status" &&
        status.statuses.some(({ link }) => link.linkId === linkId)
          ? Effect.void
          : roleDenied(
              principal,
              "reaches its own Session's pull requests only.",
            ),
      ),
    );

/** A retried unlink replays its first result before the ownership check, as a person's retry does. */
const unlinkOwnPullRequest = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  request: Extract<OwnPullRequestRequest, { readonly method: "pr.unlink" }>,
) => {
  const actorId = sessionActorId(principal);
  return github.database
    .replayGithubRequest(actorId, request)
    .pipe(
      Effect.flatMap((replayed) =>
        replayed === undefined
          ? requireOwnLink(github, principal, request.parameters.linkId).pipe(
              Effect.andThen(executeGithubRequestAs(github, actorId, request)),
            )
          : Effect.succeed(replayed),
      ),
    );
};

/** What a Session sees of a result: a rerun preview without the proof it could never confirm with. */
const withoutProof = (result: GithubResult): GithubResult => {
  if (result.method !== "pr.checks.rerun.preview") return result;
  const { proof: _unconfirmable, ...preview } = result;
  return preview;
};

/**
 * A check log read or a rerun preview of one of the Session's own links;
 * another link is `role_denied`. The preview binds the Session's actor, and
 * a person confirms, never a Session, so the Session gets no proof.
 */
const ownLinkChecks = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  request: Extract<
    OwnPullRequestRequest,
    { readonly method: "pr.checks.log.read" | "pr.checks.rerun.preview" }
  >,
) =>
  requireOwnLink(github, principal, request.parameters.linkId).pipe(
    Effect.andThen(
      executeGithubRequestAs(github, sessionActorId(principal), request),
    ),
    Effect.map(withoutProof),
  );

/**
 * The Session's own pull requests, as the Session: it links one to itself,
 * reads its own links and their check logs, previews a rerun and unlinks one
 * of them. Watching and confirming a rerun stay a person's call. A retried
 * unlink replays its first result before the ownership check, as a person's
 * retry does.
 */
export const executeOwnPullRequests = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: OwnPullRequestRequest,
) => {
  const { github } = services;
  if (github === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node keeps no pull request links.",
      ),
    );
  if (request.method === "pr.unlink")
    return unlinkOwnPullRequest(github, principal, request);
  if (
    request.method === "pr.checks.log.read" ||
    request.method === "pr.checks.rerun.preview"
  )
    return ownLinkChecks(github, principal, request);
  return request.parameters.sessionId === principal.sessionId
    ? executeGithubRequestAs(github, sessionActorId(principal), request)
    : roleDenied(
        principal,
        "links and reads its own Session's pull requests only.",
      );
};
