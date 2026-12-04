import type {
  CodeHostAccess,
  WorkspaceCodeHostShowResult,
} from "@maiaos/protocol";

import type { GhReadReason } from "../host/index.js";

type Refused = Extract<CodeHostAccess, { readonly reason: string }>;
type RefusedState = Extract<
  Refused["state"],
  | "gh_missing"
  | "gh_signed_out"
  | "host_authority_off"
  | "no_access"
  | "rate_limited"
  | "unavailable"
>;

const SIGN_IN = "gh auth login";

/** An owner and a repository name as GitHub accepts them; anything else is never sent. */
const REPOSITORY =
  /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/u;

/** The owner and name of an `owner/name` path; none for any other path. */
export const repositoryNameOf = (
  repository: string,
): undefined | { readonly name: string; readonly owner: string } => {
  const match = REPOSITORY.exec(repository);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { name: match[2], owner: match[1] };
};

/** What each refusal says, and the one command that fixes it when there is one. */
const REFUSALS: Readonly<
  Record<
    RefusedState,
    {
      readonly command?: string;
      readonly reason: (repository: string) => string;
    }
  >
> = {
  ["gh_missing"]: {
    reason: () =>
      "The gh CLI is not on this Node's PATH. Install it, then sign in with gh auth login as the user the Node runs as.",
  },
  ["gh_signed_out"]: {
    command: SIGN_IN,
    reason: () =>
      "The gh CLI on this Node has no sign-in to github.com, or GitHub refused it. Sign in as the user the Node runs as.",
  },
  ["host_authority_off"]: {
    reason: () =>
      'Reading GitHub through the host\'s gh CLI needs host authority, which is off on this Node. Its owner sets host_authority = "enabled" under [node] in config.toml and restarts the Node.',
  },
  ["no_access"]: {
    command: "gh auth status",
    reason: (repository) =>
      `GitHub answers that the account gh uses on this Node cannot read ${repository}. Check which account that is, and sign in with one that can read it.`,
  },
  ["rate_limited"]: {
    reason: () =>
      "GitHub limited the rate of reads for gh's sign-in on this Node. Maia reads again after a pause.",
  },
  ["unavailable"]: {
    reason: () =>
      "GitHub did not answer in time, or gh could not reach it. Maia reads again on the next request.",
  },
};

/** A repository on GitHub that Maia may not read now, and why. */
export const refusedAccess = (
  state: RefusedState,
  host: string,
  repository: string,
): CodeHostAccess => {
  const { command, reason } = REFUSALS[state];
  return {
    ...(command === undefined ? {} : { command }),
    host,
    reason: reason(repository),
    repository,
    state,
  };
};

const STATE_OF_READ: Readonly<Record<GhReadReason, RefusedState>> = {
  forbidden: "no_access",
  ["gh_missing"]: "gh_missing",
  ["host_authority_off"]: "host_authority_off",
  ["not_found"]: "no_access",
  ["rate_limited"]: "rate_limited",
  ["signed_out"]: "gh_signed_out",
  unavailable: "unavailable",
};

/** The access state a refused `gh` read means. */
export const accessOfRead = (
  reason: GhReadReason,
  host: string,
  repository: string,
): CodeHostAccess => refusedAccess(STATE_OF_READ[reason], host, repository);

/** Whether a refusal may pass with a retry alone, so an older answer may stand meanwhile. */
export const isTransient = (
  reason: GhReadReason,
): reason is "rate_limited" | "unavailable" =>
  reason === "rate_limited" || reason === "unavailable";

const notSupportedReason = (
  remote: string,
  host: string | undefined,
  kind: WorkspaceCodeHostShowResult["kind"],
): string => {
  if (host === undefined)
    return `The remote ${remote} is not on a code host Maia reads: its address names no host.`;
  return kind === "github"
    ? `The remote ${remote} on ${host} names no owner/name repository.`
    : `The remote ${remote} is on ${host}, a code host Maia does not read yet.`;
};

/** A GitHub repository the Node may ask about. */
export type CodeHostTarget = {
  readonly host: string;
  readonly name: { readonly name: string; readonly owner: string };
  readonly repository: string;
};

/**
 * The repository a checkout's detected code host lets the Node ask GitHub
 * about, or the access that answers without asking: none without a remote,
 * none on a host Maia does not read, and none on GitHub for a path that names
 * no `owner/name` repository.
 */
export const targetOf = (
  codeHost: WorkspaceCodeHostShowResult,
): CodeHostAccess | CodeHostTarget => {
  const { host, kind, remote, repository } = codeHost;
  if (remote === undefined)
    return {
      reason:
        "The checkout has no remote: its current branch tracks none, and it has no origin. Add one with git remote add origin and the repository's address.",
      state: "no_remote",
    };
  const name =
    repository === undefined ? undefined : repositoryNameOf(repository);
  if (
    kind === "github" &&
    host !== undefined &&
    repository !== undefined &&
    name !== undefined
  )
    return { host, name, repository };
  return {
    ...(host === undefined ? {} : { host }),
    reason: notSupportedReason(remote, host, kind),
    remote,
    ...(repository === undefined ? {} : { repository }),
    state: "not_supported",
  };
};
