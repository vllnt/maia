/** What `pr.status` last read of a linked pull request; absent until the Node first polled it. */
export type PrObservation = {
  readonly checks: {
    readonly failed: number;
    readonly passed: number;
    readonly pending: number;
  };
  readonly headSha: string;
  readonly mergeable: "conflicting" | "mergeable" | "unknown";
  readonly observedAt: string;
  readonly state: "closed" | "merged" | "open";
};

/** What the Workspace's code host read of a linked pull request as `pr.status` answered, watched or not. */
export type PrSummary = {
  readonly checks?: "failing" | "passing" | "pending";
  readonly draft: boolean;
  readonly mergeable?: "conflicting" | "mergeable";
  readonly review?: "approved" | "changes_requested" | "review_required";
  readonly state: "closed" | "merged" | "open";
  readonly title: string;
  readonly updatedAt?: string;
};

/** One pull request linked to a Session (`pr.link`), with what the Node last read of it (`pr.status`). */
export type PrBadge = {
  /** The logins whose comments may wake the Session; `pr.watch` keeps them. */
  readonly allowedAuthors: readonly string[];
  readonly linkId: string;
  readonly number: number;
  readonly observation?: PrObservation;
  /** Why the Node's last poll failed, in words; absent when it succeeded. */
  readonly pollError?: string;
  readonly repository: string;
  /** The link's revision, which `pr.watch` and `pr.unlink` bind to. */
  readonly revision: string;
  /** The code host's read of it; absent for a link through a GitHub App Connection, or when the read failed. */
  readonly summary?: PrSummary;
  /** Why the code host's read failed, in words. */
  readonly summaryError?: string;
  /** The pull request's page on the code host. */
  readonly url: string;
  /** The Node wakes the Session on new checks and comments, so the agent fixes CI. */
  readonly watching: boolean;
};

/** Where a Session with a pull request sits in the Sessions panel beside its status. */
export type ReviewLane = "landing" | "ready";

/**
 * The lane of a Session's pull requests. An open one that the Node watches,
 * or whose checks still run, is Landing: on its way in. An open one
 * with settled checks and no watch is Ready for review: the next step is a
 * person's. Merged, closed or unread pull requests give no lane.
 */
export const laneOf = (prs: readonly PrBadge[]): ReviewLane | undefined => {
  const open = prs.filter((pr) => stateOf(pr) === "open");
  if (open.length === 0) return undefined;
  return open.some((pr) => pr.watching || checksToneOf(pr) === "pending")
    ? "landing"
    : "ready";
};

/** The pull request's state: the watch's last poll, else the code host's read; absent before either. */
export const stateOf = (pr: PrBadge): PrSummary["state"] | undefined =>
  pr.observation?.state ?? pr.summary?.state;

/** The pull request a badge stands for: the first open one, else the newest link. */
export const leadOf = (prs: readonly PrBadge[]): PrBadge | undefined =>
  prs.find((pr) => stateOf(pr) === "open") ?? prs.at(-1);

/** Selects a linked pull request by `linkId`, falling back to `leadOf` when unlinked or unset. */
export const selectedLinkOf = (
  prs: readonly PrBadge[],
  linkId: string | undefined,
): PrBadge | undefined =>
  (linkId === undefined ? undefined : prs.find((pr) => pr.linkId === linkId)) ??
  leadOf(prs);

/** The checks as `4/5`: passed of all; absent before a reading or with no checks. */
export const checksLineOf = (pr: PrBadge): string | undefined => {
  const checks = pr.observation?.checks;
  if (checks === undefined) return undefined;
  const total = checks.failed + checks.passed + checks.pending;
  return total === 0 ? undefined : `${String(checks.passed)}/${String(total)}`;
};

const SUMMARY_TONE = {
  failing: "failed",
  passing: "passed",
  pending: "pending",
} as const;

/** How a badge's checks read at a glance: any failure fails, else pending, else passed; the code host's read when the Node never polled. */
export const checksToneOf = (
  pr: PrBadge,
): "failed" | "passed" | "pending" | undefined => {
  const checks = pr.observation?.checks;
  if (checks === undefined)
    return pr.summary?.checks === undefined
      ? undefined
      : SUMMARY_TONE[pr.summary.checks];
  if (checks.failed > 0) return "failed";
  if (checks.pending > 0) return "pending";
  return checks.passed > 0 ? "passed" : undefined;
};

/** The badge in words, for a screen reader and a tooltip. */
export const badgeLabelOf = (pr: PrBadge): string => {
  const state = stateOf(pr) ?? "not read yet";
  const checks = pr.observation?.checks;
  const parts = [
    `Pull request #${String(pr.number)} in ${pr.repository}, ${state}`,
    checks === undefined || checks.failed + checks.passed + checks.pending === 0
      ? ""
      : `${String(checks.passed)} passed, ${String(checks.failed)} failing, ${String(checks.pending)} pending`,
    pr.watching ? "watched" : "",
  ];
  return parts.filter((part) => part !== "").join(", ");
};

/** A pull request a person names: its repository and number. */
export type PullRequestRef = {
  readonly number: number;
  readonly repository: string;
};

/** The repository rule `pr.link` checks: `owner/name`. */
const REPOSITORY =
  /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/u;

/** `pr.link` takes a number from 1 to 2^31 − 1. */
const MAX_NUMBER = 2_147_483_647;

/**
 * The pull request a person pasted or typed: a pull request page address
 * (`https://<host>/owner/name/pull/12`, any trailing path), `owner/name#12`
 * or `owner/name/pull/12`. Anything else is not one.
 */
export const pullRequestRefOf = (text: string): PullRequestRef | undefined => {
  const trimmed = text
    .trim()
    .replace(/[?#].*$/u, (rest) =>
      rest.startsWith("#") && /^#\d+$/u.test(rest) ? rest : "",
    );
  const match =
    /^(?:https?:\/\/[^/]+\/)?([^/#\s]+\/[^/#\s]+)(?:\/pulls?\/|#)(\d+)(?:\/.*)?$/u.exec(
      trimmed,
    );
  const repository = match?.[1];
  const number = Number(match?.[2]);
  if (repository === undefined || !REPOSITORY.test(repository))
    return undefined;
  return Number.isSafeInteger(number) && number >= 1 && number <= MAX_NUMBER
    ? { number, repository }
    : undefined;
};
