import type { ProjectSummary } from "../projects";
import type { SessionRow, SessionTone } from "../sessions";

import { projectHref } from "./navigation";

/** The Sessions a Project lists before "N more…". */
export const SESSIONS_SHOWN = 5;

/** `Web fixture` as `web-fixture`; a name with no letter or digit stays as given. */
export const projectSlug = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "") || name;

/** One Session under its Project in the sidebar. */
export type SidebarSession = {
  readonly href: string;
  readonly id: string;
  /** The state in words, for a screen reader: the dot says it in colour alone. */
  readonly state: string;
  readonly title: string;
  readonly tone: SessionTone;
};

/** One Project of the sidebar with its Sessions. */
export type SidebarProject = {
  readonly current: boolean;
  readonly href: string;
  readonly id: string;
  readonly sessions: readonly SidebarSession[];
  readonly slug: string;
};

/** What the sidebar lists: the Projects, the one the page works in and the Sessions read for each. */
export type SidebarInput = {
  readonly activeId?: string;
  readonly projects: readonly ProjectSummary[];
  readonly sessions: ReadonlyMap<string, readonly SessionRow[]>;
};

/**
 * The Projects of the sidebar, each with its Sessions; a Project whose
 * Sessions are not read yet lists none. Every row opens the Sessions page of
 * its Project, because a Session has no page of its own yet.
 */
export const sidebarProjects = ({
  activeId,
  projects,
  sessions,
}: SidebarInput): readonly SidebarProject[] =>
  projects.map(({ id, name }) => ({
    current: id === activeId,
    href: projectHref(id),
    id,
    sessions: (sessions.get(id) ?? []).map(
      ({ id: sessionId, state, title, tone }) => ({
        href: projectHref(id),
        id: sessionId,
        state,
        title,
        tone,
      }),
    ),
    slug: projectSlug(name),
  }));

/** The first Sessions of a list, and the count that waits behind "N more…". */
export const visibleSessions = (
  sessions: readonly SidebarSession[],
  expanded: boolean,
): { readonly hidden: number; readonly shown: readonly SidebarSession[] } => ({
  hidden: expanded ? 0 : Math.max(0, sessions.length - SESSIONS_SHOWN),
  shown: expanded ? sessions : sessions.slice(0, SESSIONS_SHOWN),
});

/** Places the sidebar lists with no screen behind them yet: muted, with a tooltip. */
export const OPERATIONS: readonly string[] = ["routines", "inbox", "skills"];

/** The row of the footer that has no screen yet. */
export const AGENTS_ROW = "Your agents";
