import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

const GITHUB_METHODS = [
  "connection.github.create",
  "connection.github.revoke",
  "connection.github.show",
  "pr.link",
  "pr.status",
  "pr.unlink",
  "pr.watch",
] as const;

export type GithubRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof GITHUB_METHODS)[number] }
>;
export type GithubMutationRequest = Exclude<
  GithubRequest,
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

export const isGithubRequest = (
  request: LocalNodeRequestPayload,
): request is GithubRequest => GITHUB_METHOD_SET.has(request.method);

/** Each Connection and each linked pull request keeps its own journal stream. */
export const GITHUB_CONNECTION_AGGREGATE = "github-connection";
export const PR_LINK_AGGREGATE = "pr-link";
