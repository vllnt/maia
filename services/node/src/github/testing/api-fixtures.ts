/**
 * GitHub REST payloads as the API documents them for the four reads the Node
 * makes, trimmed to what a test varies and redacted to neutral names. They are
 * hand-built from the public API reference, not recorded from a live App.
 */
export const REPOSITORY = "example-org/example-repo";
export const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
export const NEXT_HEAD_SHA = "89abcdef0123456789abcdef0123456789abcdef";
export const APP_ID = 12_345;
export const INSTALLATION_ID = 67_890;
export const PULL_NUMBER = 7;
/** The address GitHub gives for the pull request, in the pull request's `html_url`. */
export const PULL_WEB_URL =
  "https://github.com/example-org/example-repo/pull/7";
/** Dated before every comment and check the fixtures hold, so a test links later. */
export const LINKED_AT = "2026-11-20T10:00:00.000Z";

/** GitHub reports an unfinished check run's conclusion and a not yet computed mergeability as JSON null. */
const NOT_YET: unknown = JSON.parse("null");

const user = (login: string) => ({
  id: 1001,
  login,
  ["node_id"]: "U_redacted",
  type: login.endsWith("[bot]") ? "Bot" : "User",
});

export const pullPayload = (
  overrides: {
    /** GitHub computes mergeability on demand and answers null until it has. */
    readonly computing?: boolean;
    readonly headSha?: string;
    /** What the host gives as the address; a test sets one a broken or hostile host would give. */
    readonly htmlUrl?: unknown;
    readonly mergeable?: boolean;
    /** GitHub's merge state; `clean` unless a test sets another. */
    readonly mergeableState?: string;
    readonly merged?: boolean;
    readonly state?: "closed" | "open";
  } = {},
) => ({
  base: { ref: "main", sha: "fedcba9876543210fedcba9876543210fedcba98" },
  head: { ref: "feature", sha: overrides.headSha ?? HEAD_SHA },
  ["html_url"]: "htmlUrl" in overrides ? overrides.htmlUrl : PULL_WEB_URL,
  id: 5001,
  mergeable:
    overrides.computing === true ? NOT_YET : (overrides.mergeable ?? true),
  ["mergeable_state"]: overrides.mergeableState ?? "clean",
  merged: overrides.merged ?? false,
  number: PULL_NUMBER,
  state: overrides.state ?? "open",
  title: "Example change",
  user: user("alice"),
});

export const checkRunPayload = (input: {
  /** Leave out for a run that has not finished. */
  readonly conclusion?: string;
  readonly id: number;
  readonly name: string;
  /** The run's own report, which a run no Actions job ran shows instead of a log. */
  readonly output?: {
    readonly summary?: string;
    readonly text?: string;
    readonly title?: string;
  };
  /** The app that ran it; an Actions job's run names `github-actions`. */
  readonly slug?: string;
  readonly status?: string;
}) => ({
  ["app"]: { id: 15_368, slug: input.slug ?? "example-ci" },
  conclusion: input.conclusion ?? NOT_YET,
  ["head_sha"]: HEAD_SHA,
  id: input.id,
  name: input.name,
  output: input.output ?? { summary: NOT_YET, text: NOT_YET, title: NOT_YET },
  status: input.status ?? "completed",
});

export const commentPayload = (input: {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly id: number;
}) => ({
  ["author_association"]: "CONTRIBUTOR",
  body: input.body,
  ["created_at"]: input.createdAt,
  id: input.id,
  ["updated_at"]: input.createdAt,
  user: user(input.author),
});

/** A submitted review; GitHub gives a pending one no submission time. */
export const reviewPayload = (input: {
  readonly author: string;
  readonly id: number;
  readonly state: string;
  readonly submittedAt?: string;
}) => ({
  ["author_association"]: "MEMBER",
  body: `Review ${String(input.id)}.`,
  ["commit_id"]: HEAD_SHA,
  id: input.id,
  state: input.state,
  ["submitted_at"]:
    input.state === "PENDING"
      ? undefined
      : (input.submittedAt ?? "2026-11-20T10:07:00.000Z"),
  user: user(input.author),
});

export const tokenPayload = (token: string, expiresAt: string) => ({
  ["expires_at"]: expiresAt,
  permissions: { checks: "read", ["pull_requests"]: "read" },
  ["repository_selection"]: "selected",
  token,
});
