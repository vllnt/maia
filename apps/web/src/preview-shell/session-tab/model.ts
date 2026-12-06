import type {
  Session,
  SessionDiffResult,
  SessionGitStatusResult,
  SessionPlacementShowResult,
} from "@maiaos/protocol";

import { agoOf } from "../project-page";
import { checksToneOf, type PrBadge } from "../review";
import { cardPullRequestOf } from "../session-card";

/** What the live shell read for the tab; a part the Node refused or the shell did not ask stays out. */
export type SessionTabReading = {
  /** The direct children, oldest first; `more` when the Node holds more than the pages read. */
  readonly children?:
    undefined | { readonly items: readonly Session[]; readonly more: boolean };
  readonly diff?:
    | Pick<SessionDiffResult, "deletions" | "insertions" | "totalFiles">
    | undefined;
  readonly git?: SessionGitStatusResult | undefined;
  /** The clock at the read, in milliseconds. */
  readonly now: number;
  readonly placement?: Pick<SessionPlacementShowResult, "capacity"> | undefined;
};

export type TabLine = readonly [label: string, value: string];

/** The states in which a child no longer runs. */
const SETTLED = new Set(["failed", "idle", "interrupted", "stopped"]);

const runs = ({ state }: Session) => !SETTLED.has(state);

export const EARLIER_PAGE = 10;

const linesOf = (lines: readonly (readonly [string, string?])[]) =>
  lines.filter((line): line is TabLine => (line[1] ?? "") !== "");

const countsOf = (ahead?: number, behind?: number) =>
  ahead === undefined || behind === undefined
    ? undefined
    : `${String(ahead)} ahead, ${String(behind)} behind`;

const branchOf = (git?: SessionGitStatusResult) => {
  if (git === undefined) return [];
  const { ahead, baseRef, behind, branch, headRevision, upstream } = git;
  const base = countsOf(ahead, behind);
  const tracked = countsOf(upstream?.ahead, upstream?.behind);
  return linesOf([
    ["Branch", branch],
    ["Head", headRevision.slice(0, 7)],
    ["Base", base && `${baseRef}: ${base}`],
    [
      "Upstream",
      tracked ? `${upstream?.name ?? ""}: ${tracked}` : upstream?.name,
    ],
  ]);
};

/** The children that run now and the earlier ones, newest first, as their age and title. */
export const lineageOf = (
  children: SessionTabReading["children"],
  now: number,
) => {
  const newest = (children?.items ?? []).toReversed();
  const rowOf = (child: Session): TabLine => [
    agoOf(child.createdAt, now),
    child.title ?? child.id,
  ];
  return {
    earlier: newest.filter((child) => !runs(child)).map(rowOf),
    more: children?.more ?? false,
    running: newest.filter(runs).map(rowOf),
  };
};

/** One page of the earlier children, counted from 0 and held in range. */
export const earlierPageOf = <TRow>(earlier: readonly TRow[], page: number) => {
  const pages = Math.max(1, Math.ceil(earlier.length / EARLIER_PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const start = at * EARLIER_PAGE;
  return { page: at, pages, rows: earlier.slice(start, start + EARLIER_PAGE) };
};

/** The tab's sections, each line from what the Node gave, with the page's name for its Node and the Session's pull requests. */
export const sessionTabOf = (
  { children, diff, git, now, placement }: SessionTabReading,
  node?: string,
  pullRequests: readonly PrBadge[] = [],
) => {
  const capacity = placement?.capacity;
  return {
    branch: branchOf(git),
    changes: linesOf([
      [
        "Lines",
        diff && `+${String(diff.insertions)} −${String(diff.deletions)}`,
      ],
      ["Files", diff && String(diff.totalFiles)],
    ]),
    lineage: lineageOf(children, now),
    node: linesOf([
      ["Name", node?.trim()],
      [
        "Sessions",
        capacity &&
          `${String(capacity.activeSessions)} of ${String(capacity.maximumActiveSessions)} active`,
      ],
    ]),
    pullRequests: pullRequests.map((pr) => ({
      ...cardPullRequestOf(pr),
      checks: checksToneOf(pr),
    })),
  };
};

export type SessionTab = ReturnType<typeof sessionTabOf>;
