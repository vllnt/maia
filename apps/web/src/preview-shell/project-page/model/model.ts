import type { StatusTone } from "@maiaos/client-core/status-tone";
import {
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPage,
  type ProjectPageActor,
  type ProjectPageHistoryResult,
  type ProjectPageLive,
  type ProjectPageShowResult,
  type ProjectPageSummary,
} from "@maiaos/protocol";

import { nodeActorOf, nodeAskOf } from "../../inbox";

export type PageHistoryEntry = ProjectPageHistoryResult["entries"][number];

/**
 * A Project's page at its current revision, its latest revisions,
 * newest first, and what the Node read for its live and metric blocks as
 * this reader.
 */
export type PageView = {
  readonly history: readonly PageHistoryEntry[];
  /** Each live block's rows, or the code the Node refused its read with. */
  readonly live: ProjectPageShowResult["live"];
  /** Each metric that declares a freshness: whether it reads stale now. */
  readonly metrics: ProjectPageShowResult["metrics"];
  /** The revision the next older chunk of history starts before; absent when `history` reaches the first. */
  readonly olderBefore?: string;
  readonly page: ProjectPage;
};

/** One chunk of a page's revisions, newest first, and where the next older chunk starts. */
export type HistoryChunk = {
  readonly entries: readonly PageHistoryEntry[];
  readonly olderBefore?: string;
};

/** An older chunk of a page's history: read, in flight, or why there is none. */
export type HistoryRead =
  | { readonly chunk: HistoryChunk; readonly status: "ready" }
  | {
      readonly retry?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "loading" };

/**
 * One change a person makes to the Project's pages. Each is reversible:
 * another move undoes a move, a restore undoes an archive, and every change
 * keeps a revision the History drawer restores.
 */
export type PageChange =
  | {
      readonly kind: "archive";
      readonly pageId: string;
      /** The page's revision as read: the Node refuses an archive of a page that changed since. */
      readonly revision: string;
    }
  | {
      readonly kind: "create";
      readonly purpose: string;
      readonly slug: string;
      readonly title: string;
    }
  | {
      readonly kind: "move";
      readonly pageId: string;
      readonly place: { readonly after: string } | { readonly before: string };
    }
  | {
      readonly kind: "rename";
      readonly pageId: string;
      readonly purpose: string;
      /** The page's structure revision as read: the Node refuses a rename of a page renamed since. */
      readonly structureRevision: string;
      readonly title: string;
    }
  | {
      readonly kind: "restore";
      readonly pageId: string;
      readonly revision: string;
      readonly toRevision: string;
    };

/** What a change left: the page at its new revision; a move names none. */
export type PageChanged = { readonly page?: ProjectPage };

/** Where a person's change stands: not sent, in flight, made, or refused with the Node's words. */
export type PageWriteState =
  | { readonly status: "done"; readonly value: PageChanged }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/** A person's changes to the Project's pages, one at a time. */
export type PageWriter = {
  /** Whether there is a Node to change the pages through; without one the tab offers no change. */
  readonly offered: boolean;
  /** Forgets the last answer, so a refusal's words leave the screen. */
  readonly reset: () => void;
  readonly run: (
    change: PageChange,
    onDone?: (changed: PageChanged) => void,
  ) => void;
  readonly state: PageWriteState;
};

/** One row of a live block: what names it, its state and a short detail. */
export type LiveRow = {
  readonly detail?: string;
  readonly key: string;
  readonly label: string;
  readonly state: string;
};

type LiveResult = Extract<
  ProjectPageLive,
  { readonly result: unknown }
>["result"];

type ResultOf<TMethod extends LiveResult["method"]> = Extract<
  LiveResult,
  { readonly method: TMethod }
>;

const goalRows = ({ items }: ResultOf<"goal.list">): readonly LiveRow[] =>
  items.map((goal) => ({
    detail: `${String(goal.dod.done)}/${String(goal.dod.total)} done`,
    key: goal.sessionId,
    label: goal.text,
    state: goal.state,
  }));

/** An Inbox item's state in a person's words. */
const INBOX_STATE = {
  open: "Open",
  settled: "Done",
  snoozed: "Snoozed",
} as const satisfies Record<
  ResultOf<"inbox.list">["items"][number]["state"],
  string
>;

/** The title of a Session the page lists, by its id; absent where the page lists none. */
export type SessionTitleOf = (sessionId: string) => string | undefined;

/** Each item as the Inbox names it: who it comes from, then what it asks, never its raw kind. */
const inboxRows = (
  { items }: ResultOf<"inbox.list">,
  titleOf?: SessionTitleOf,
): readonly LiveRow[] =>
  items.map((item) => ({
    key: item.itemId,
    label: `${nodeActorOf(item, item.sessionId === undefined ? undefined : titleOf?.(item.sessionId))} ${nodeAskOf(item).summary}`,
    state: INBOX_STATE[item.state],
  }));

const pullRows = ({ statuses }: ResultOf<"pr.status">): readonly LiveRow[] =>
  statuses.map(({ link, observation }) => ({
    key: link.linkId,
    label: `#${String(link.number)}`,
    state: observation?.state ?? "not observed",
  }));

const routineRows = ({ items }: ResultOf<"routine.list">): readonly LiveRow[] =>
  items.map(({ id, name, state }) => ({ key: id, label: name, state }));

/** The rows a bound read returned, in its order, each in the same three columns. */
export const liveRowsOf = (
  result: LiveResult,
  titleOf?: SessionTitleOf,
): readonly LiveRow[] => {
  switch (result.method) {
    case "board.task.list":
      return result.items.map(({ id, state, title }) => ({
        key: id,
        label: title,
        state,
      }));
    case "goal.list":
      return goalRows(result);
    case "inbox.list":
      return inboxRows(result, titleOf);
    case "pr.status":
      return pullRows(result);
    case "routine.list":
      return routineRows(result);
    case "session.list":
      return result.items.map(({ id, state, title }) => ({
        key: id,
        label: title ?? id,
        state,
      }));
  }
};

/** Why a live block shows no rows, in a person's words; the Node's code stays in the markup, not the text. */
export const refusalText = (code: string): string => {
  if (code === "role_denied") return "You may not read this.";
  if (code === "frame_invalid")
    return "Its binding names another Project or parameters the read refuses.";
  if (code === "command_not_implemented")
    return "Maia reads this for a Session's own Page view, not yet for a person.";
  if (code === "frame_too_large")
    return "The page read more rows than one answer holds.";
  if (code === "deadline_exceeded")
    return "The read took too long; the page tries again on its next read.";
  return "Maia could not read it.";
};

/** What the open page shows: the page, a read in flight, or why there is none. */
export type PageRead =
  | {
      /** Reads again now; absent where there is no Node to ask. */
      readonly retry?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | {
      readonly refresh: () => void;
      readonly status: "ready";
      readonly view: PageView;
    }
  | { readonly status: "loading" };

/** The Project's pages the tab can open, or why it has no list. */
export type PagesRead =
  | {
      /** Every page, archived ones too. */
      readonly pages: readonly ProjectPageSummary[];
      /** Reads again now, after a change of this tab's own. */
      readonly refresh?: () => void;
      readonly status: "ready";
    }
  | {
      /** Reads again now; absent where there is no Node to ask. */
      readonly retry?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "loading" };

const homeFirst = (
  left: ProjectPageSummary,
  right: ProjectPageSummary,
): number =>
  Number(right.slug === PROJECT_PAGE_HOME_SLUG) -
    Number(left.slug === PROJECT_PAGE_HOME_SLUG) || left.order - right.order;

/** The page tabs: the active pages, the Home first, then the others in the Project's order. */
export const pageChoicesOf = (
  pages: readonly ProjectPageSummary[],
): readonly ProjectPageSummary[] =>
  pages.filter(({ state }) => state === "active").sort(homeFirst);

/** The archived pages, in the Project's order: a restore brings each back. */
export const archivedPagesOf = (
  pages: readonly ProjectPageSummary[],
): readonly ProjectPageSummary[] =>
  pages.filter(({ state }) => state === "archived").sort(homeFirst);

/** The longest slug the Node takes. */
const SLUG_LENGTH = 48;

/**
 * The slug of a new page, from its title: lowercase letters and digits
 * joined by single hyphens, as the Node requires, with `-2`, `-3`… when a
 * page of the Project, archived or not, holds it already. A title with no
 * letter or digit gives `page`.
 */
export const slugFor = (title: string, taken: readonly string[]): string => {
  const base =
    title
      .normalize("NFKD")
      .replaceAll(/\p{M}/gu, "")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .slice(0, SLUG_LENGTH - 4)
      .replaceAll(/^-+|-+$/gu, "") || "page";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  const free = Array.from(
    { length: taken.length + 1 },
    (_, index) => `${base}-${String(index + 2)}`,
  ).find((slug) => !used.has(slug));
  return free ?? `${base}-${String(taken.length + 2)}`;
};

/**
 * Where a page goes one step left or right among the page tabs: before the
 * page on its left, or after the page on its right. None past either end,
 * and never left of the Home, which stays first.
 */
export const stepOf = (
  pages: readonly ProjectPageSummary[],
  pageId: string,
  direction: "left" | "right",
): Extract<PageChange, { readonly kind: "move" }>["place"] | undefined => {
  const index = pages.findIndex(({ id }) => id === pageId);
  if (index < 0 || pages[index]?.slug === PROJECT_PAGE_HOME_SLUG)
    return undefined;
  const neighbour = pages[direction === "left" ? index - 1 : index + 1];
  if (neighbour === undefined || neighbour.slug === PROJECT_PAGE_HOME_SLUG)
    return undefined;
  return direction === "left"
    ? { before: neighbour.id }
    : { after: neighbour.id };
};

/**
 * Where a page dropped on another tab goes: before it when it came from the
 * right, after it when it came from the left. Dropped on the Home, it goes
 * right after the Home; dropped on itself, nowhere.
 */
export const dropOf = (
  pages: readonly ProjectPageSummary[],
  pageId: string,
  targetId: string,
): Extract<PageChange, { readonly kind: "move" }>["place"] | undefined => {
  const from = pages.findIndex(({ id }) => id === pageId);
  const to = pages.findIndex(({ id }) => id === targetId);
  if (
    from < 0 ||
    to < 0 ||
    from === to ||
    pages[from]?.slug === PROJECT_PAGE_HOME_SLUG
  )
    return undefined;
  if (pages[to]?.slug === PROJECT_PAGE_HOME_SLUG) return { after: targetId };
  return from > to ? { before: targetId } : { after: targetId };
};

/**
 * Who made a revision, by name: the name the Node gives it, the Session's
 * title wherever that Session runs, with the routine that drove it. Without
 * one, from an older Node: the title when the page knows that Session, else
 * its Agent, else the person, a bot or the Node. The Session's id stays out
 * of the text; the tab offers it on hover.
 */
export const authorOf = (
  { agent, name, principal, sessionId }: ProjectPageActor,
  sessionTitle?: string,
): string => {
  if (name !== undefined) return name;
  if (sessionId !== undefined && sessionTitle !== undefined)
    return sessionTitle;
  if (agent !== undefined) return `Agent ${agent}`;
  if (sessionId !== undefined) return "A Session";
  if (principal.kind === "node") return "Maia";
  return principal.kind === "bot" ? `Bot ${principal.id}` : "A person";
};

/** The page's tones as the app's: green reads ok, yellow needs someone, red reads broken, gray reads off. */
export const TONE_OF: Readonly<
  Record<"gray" | "green" | "red" | "yellow", StatusTone>
> = {
  gray: "off",
  green: "ok",
  red: "broken",
  yellow: "needs-you",
};

/** "3 min ago", "2 h ago" or "under a minute ago"; empty before the first clock reading or for an unreadable instant. */
export const agoOf = (instant: string, now?: number): string => {
  if (now === undefined) return "";
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "under a minute ago";
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? `${String(hours)} h ago`
    : `${String(Math.floor(hours / 24))} d ago`;
};
