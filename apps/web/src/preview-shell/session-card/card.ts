import { STATE_WORDS } from "../../words";
import { executorNameOf } from "../executor-icon";
import { type PrBadge, stateOf } from "../review";

import type { Project, SessionRow, SessionStatus } from "..";

/** A pull request's state as the card shows it: an open draft reads as a draft. */
export type CardPullRequestState = "closed" | "draft" | "merged" | "open";

/** One linked pull request on the card; a state or title the Node has not read stays absent. */
export type CardPullRequest = {
  readonly number: number;
  readonly repository: string;
  readonly state?: CardPullRequestState;
  readonly title?: string;
  readonly url: string;
};

/** What a Session's card shows; a field the page has not read stays absent, and the card leaves its line out. */
export type SessionCard = {
  /** When the Session last changed: "19m ago", or a date. */
  readonly activity?: string;
  /** The harness's name, from the Session's executor. */
  readonly harness?: string;
  /** The MCP servers the Session started with, comma-separated; absent when it chose none. */
  readonly mcpServers?: string;
  /** The model the Session's executor names; absent when it names none. */
  readonly model?: string;
  /** The Node the Session runs on, as the page names it. */
  readonly node?: string;
  readonly project?: string;
  readonly pullRequests: readonly CardPullRequest[];
  readonly status: string;
  readonly title: string;
  /** The tool groups the Session started with, comma-separated; absent when it took the Node's own. */
  readonly tools?: string;
};

/** The Session's status in one or two words. */
export const cardStatusOf = (status: SessionStatus): string => {
  switch (status) {
    case "done":
      return STATE_WORDS.finished;
    case "failed":
      return STATE_WORDS.failed;
    case "needs-you":
      return STATE_WORDS.needsYou;
    case "running":
      return STATE_WORDS.working;
    case "idle":
    case "unread":
      return STATE_WORDS.ready;
  }
};

/** A linked pull request as the card lists it. */
export const cardPullRequestOf = (pr: PrBadge): CardPullRequest => {
  const state = stateOf(pr);
  const title = pr.summary?.title.trim();
  return {
    number: pr.number,
    repository: pr.repository,
    ...(state === undefined
      ? {}
      : {
          state:
            state === "open" && pr.summary?.draft === true ? "draft" : state,
        }),
    ...(title === undefined || title === "" ? {} : { title }),
    url: pr.url,
  };
};

/** What the page knows of a Session beside its row. */
export type CardSources = {
  /** The MCP servers the Session started with, from its picker. */
  readonly mcpServers?: readonly string[];
  /** The model of the Session's executor, from its picker; empty names none. */
  readonly model?: string;
  /** The Node the page reads, as its host names it. */
  readonly node?: string;
  readonly project?: string;
  readonly pullRequests?: readonly PrBadge[];
  readonly session: Pick<
    SessionRow,
    "executorId" | "status" | "title" | "when"
  >;
  /** The tool groups the Session started with, from its picker. */
  readonly tools?: readonly string[];
};

/** A list as one line; an explicit empty choice differs from Node defaults. */
const listed = (
  names: readonly string[] | undefined,
  empty: string,
): string | undefined => {
  if (names === undefined) return undefined;
  return names.length === 0 ? empty : names.join(", ");
};

/** The card's tool set lines: the groups and servers the Session started with, each absent when it chose none. */
const toolSetLines = ({
  mcpServers,
  tools,
}: Pick<CardSources, "mcpServers" | "tools">): Pick<
  SessionCard,
  "mcpServers" | "tools"
> => {
  const servers = listed(mcpServers, "None");
  const groups = listed(tools, "Core only");
  return {
    ...(servers === undefined ? {} : { mcpServers: servers }),
    ...(groups === undefined ? {} : { tools: groups }),
  };
};

const present = (text?: string): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

/** The card of a Session: each line from what the page read, none made up. */
export const sessionCardOf = ({
  mcpServers,
  model,
  node,
  project,
  pullRequests = [],
  session,
  tools,
}: CardSources): SessionCard => {
  const activity = present(session.when);
  const harness =
    session.executorId === undefined
      ? undefined
      : executorNameOf(session.executorId);
  const shownModel = present(model);
  const shownNode = present(node);
  const shownProject = present(project);
  return {
    ...(activity === undefined ? {} : { activity }),
    ...(harness === undefined ? {} : { harness }),
    ...(shownModel === undefined ? {} : { model: shownModel }),
    ...(shownNode === undefined ? {} : { node: shownNode }),
    ...(shownProject === undefined ? {} : { project: shownProject }),
    pullRequests: pullRequests.map(cardPullRequestOf),
    status: cardStatusOf(session.status),
    title: session.title,
    ...toolSetLines({ mcpServers, tools }),
  };
};

/**
 * The Node the card names: the shell's own name for the Node it reads
 * ("This machine", or a registered Node's name), else the name the Node
 * gives its host (`node.status`); none when neither names one.
 */
export const cardNodeOf = (
  shellLabel?: string,
  hostName?: string,
): string | undefined => present(shellLabel) ?? present(hostName);

/** The name of the Project that lists the Session; absent for a Session no Project lists. */
export const projectNameOf = (
  projects: readonly Pick<Project, "name" | "sessions">[],
  sessionId: string,
): string | undefined =>
  projects.find(({ sessions }) => sessions.some(({ id }) => id === sessionId))
    ?.name;

/** The Session the page lists by `sessionId`, in a Project or outside one; absent when the page lists none. */
export const listedSessionOf = (
  data: {
    readonly looseSessions?: readonly SessionRow[];
    readonly projects: readonly Pick<Project, "sessions">[];
  },
  sessionId: string,
): SessionRow | undefined =>
  [
    ...data.projects.flatMap(({ sessions }) => sessions),
    ...(data.looseSessions ?? []),
  ].find(({ id }) => id === sessionId);
