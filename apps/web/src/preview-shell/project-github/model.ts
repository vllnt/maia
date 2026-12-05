import type {
  CodeHostAccess,
  CodeHostIssue,
  CodeHostPullRequest,
} from "@maiaos/protocol";

/**
 * The GitHub tab's view model, as the Node holds it: the access to the
 * Workspace's repository (`workspace.code-host.access.show`) and one page of
 * its pull requests or issues, with how fresh the Node's answer is.
 */

export type GithubItem = CodeHostIssue | CodeHostPullRequest;

export type GithubKind = "issues" | "pull-requests";

/** Drafts, the others, or both: a pull request filter. */
export type GithubDraft = "any" | "draft" | "ready";

/** The list a person asks for: pull requests or issues, open or closed, theirs or everyone's. */
export type GithubQuery = {
  /** For pull requests; an issue list ignores it. */
  readonly draft: GithubDraft;
  readonly kind: GithubKind;
  readonly mine: boolean;
  readonly state: "closed" | "open";
};

/** The tab opens on this, so a list shows without a press. */
export const DEFAULT_QUERY: GithubQuery = {
  draft: "any",
  kind: "pull-requests",
  mine: false,
  state: "open",
};

/** One key per list the Node answers, so a list read starts again when the person changes what it shows. */
export const queryKeyOf = ({ draft, kind, mine, state }: GithubQuery) =>
  [
    kind,
    state,
    mine ? "mine" : "anyone",
    kind === "pull-requests" ? draft : "any",
  ].join(":");

/** How fresh the Node's answer is: when it read the host, whether a newer read is under way, and why the last one failed. */
type Freshness = {
  readonly observedAt: string;
  readonly refreshError?: "rate_limited" | "unavailable";
  readonly refreshing: boolean;
};

export type GithubAccessAnswer = Freshness & {
  readonly access: CodeHostAccess;
};

/** A list holds no items unless the access is `connected`. */
export type GithubList = GithubAccessAnswer & {
  readonly items: readonly GithubItem[];
  /** The cursor of the next page; absent on the last one. */
  readonly nextCursor?: string;
};

/** The access read: the Node's answer, and a call that asks the host again now. */
export type GithubAccessRead =
  | Failed
  | {
      readonly answer: GithubAccessAnswer;
      readonly refresh: () => void;
      readonly status: "ready";
    }
  | { readonly status: "loading" };

/** The Workspace the tab reads the repository of; `workspaceId` is absent when the Project has no ready Workspace. */
export type GithubWorkspaceRead =
  | Failed
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly workspaceId?: string };

/** A read that failed: why, and the control that reads it again now; none where no Node could answer it. */
export type Failed = {
  readonly retry?: () => void;
  readonly status: "failed";
  readonly text: string;
};

/** Where "Load more" stands. */
export type MoreState =
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "idle" }
  | { readonly status: "loading" };

/** One list read: the items so far, "Load more" for the next page, and a refresh that asks the host now. */
export type GithubListRead =
  | Failed
  | {
      readonly list: GithubList;
      readonly loadMore: () => void;
      readonly more: MoreState;
      readonly refresh: () => void;
      readonly status: "ready";
    }
  | { readonly status: "loading" };

/**
 * The next page after the held ones. An item the new page repeats (the list
 * moved between two reads) shows once; the held page's read time stays: that
 * time dates the list.
 */
export const appendPage = (held: GithubList, next: GithubList): GithubList => {
  const shown = new Set(held.items.map(({ number }) => number));
  const { nextCursor, ...rest } = held;
  return {
    ...rest,
    access: next.access,
    items: [
      ...held.items,
      ...next.items.filter(({ number }) => !shown.has(number)),
    ],
    ...(next.nextCursor === undefined ? {} : { nextCursor: next.nextCursor }),
  };
};

/** Seconds, minutes, hours or days since the instant, as `12 s ago`; none for a string that names no instant. */
export const agoText = (instant: string, now: number): string | undefined => {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return undefined;
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${String(seconds)} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  return `${String(Math.floor(hours / 24))} d ago`;
};

/** Why the list on screen is the older one. */
export const refreshErrorText = (
  error: NonNullable<Freshness["refreshError"]>,
): string =>
  error === "rate_limited"
    ? "GitHub is rate limiting the Node, so this is the last list it read."
    : "GitHub did not answer, so this is the last list it read.";
