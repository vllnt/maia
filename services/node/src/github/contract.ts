import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

const GITHUB_METHODS = [
  "connection.github.create",
  "connection.github.revoke",
  "connection.github.show",
  "pr.checks.log.read",
  "pr.checks.rerun.confirm",
  "pr.checks.rerun.preview",
  "pr.link",
  "pr.status",
  "pr.unlink",
  "pr.watch",
] as const;

export type GithubRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof GITHUB_METHODS)[number] }
>;
/** A linked pull request's checks: their logs and a rerun, which the checks module runs, never the store. */
export type GithubChecksRequest = Extract<
  GithubRequest,
  {
    readonly method:
      | "pr.checks.log.read"
      | "pr.checks.rerun.confirm"
      | "pr.checks.rerun.preview";
  }
>;
/** What the GitHub store runs: the Connections and the links. */
export type GithubStoreRequest = Exclude<GithubRequest, GithubChecksRequest>;
export type GithubMutationRequest = Exclude<
  GithubStoreRequest,
  { readonly method: "connection.github.show" | "pr.status" }
>;
export type GithubResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof GITHUB_METHODS)[number] }
>;

export type GithubStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly newId: (prefix: "githubconn" | "prlink") => string;
  readonly now: string;
};

const GITHUB_METHOD_SET: ReadonlySet<string> = new Set(GITHUB_METHODS);

const CHECKS_METHODS: ReadonlySet<string> = new Set([
  "pr.checks.log.read",
  "pr.checks.rerun.confirm",
  "pr.checks.rerun.preview",
]);

export const isGithubChecksRequest = (
  request: GithubRequest,
): request is GithubChecksRequest => CHECKS_METHODS.has(request.method);

export const isGithubRequest = (
  request: LocalNodeRequestPayload,
): request is GithubRequest => GITHUB_METHOD_SET.has(request.method);

/** Each Connection and each linked pull request keeps its own journal stream. */
export const GITHUB_CONNECTION_AGGREGATE = "github-connection";
export const PR_LINK_AGGREGATE = "pr-link";
