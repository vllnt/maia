import type { StatusTone } from "@maiaos/client-core/status-tone";
import type {
  ProjectPage,
  ProjectPageActor,
  ProjectPageHistoryResult,
  ProjectPageLive,
  ProjectPageShowResult,
  ProjectPageSummary,
} from "@maiaos/protocol";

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
  /** There are older revisions than the ones `history` holds. */
  readonly olderRevisions: boolean;
  readonly page: ProjectPage;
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

const inboxRows = ({ items }: ResultOf<"inbox.list">): readonly LiveRow[] =>
  items.map(({ itemId, kind, state, title }) => ({
    ...(title === undefined ? {} : { detail: kind }),
    key: itemId,
    label: title ?? kind,
    state,
  }));

const pullRows = ({ statuses }: ResultOf<"pr.status">): readonly LiveRow[] =>
  statuses.map(({ link, observation }) => ({
    key: link.linkId,
    label: `#${String(link.number)}`,
    state: observation?.state ?? "not observed",
  }));

/** The rows a bound read returned, in its order, each in the same three columns. */
export const liveRowsOf = (result: LiveResult): readonly LiveRow[] => {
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
      return inboxRows(result);
    case "pr.status":
      return pullRows(result);
    case "routine.list":
      return result.items.map(({ id, name, state }) => ({
        key: id,
        label: name,
        state,
      }));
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

/** What the Page tab shows: the page, a read in flight, or why there is none. */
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
      /** Reads again now; absent where there is no Node to ask. */
      readonly retry?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | {
      readonly pages: readonly ProjectPageSummary[];
      readonly status: "ready";
    }
  | { readonly status: "loading" };

/** The Home's slug: the one page each Project has from its start. */
export const HOME_SLUG = "home";

/** The pages the tab offers: the active ones, the Home first, then the others by title. */
export const pageChoicesOf = (
  pages: readonly ProjectPageSummary[],
): readonly ProjectPageSummary[] =>
  pages
    .filter(({ state }) => state === "active")
    .sort(
      (left, right) =>
        Number(right.slug === HOME_SLUG) - Number(left.slug === HOME_SLUG) ||
        left.title.localeCompare(right.title),
    );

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
