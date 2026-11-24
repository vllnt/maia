import { PROJECT_PARAMETER } from "../projects";

/** One place of the app, as the sidebar lists it. */
export type Section = {
  readonly href: string;
  readonly id: string;
  /** False for a place a later slice builds: its page says so. */
  readonly live: boolean;
  readonly title: string;
};

/** The places of the app, in the order the sidebar lists them. */
export const SECTIONS: readonly Section[] = [
  { href: "/sessions", id: "sessions", live: true, title: "Sessions" },
  { href: "/updates", id: "updates", live: true, title: "Updates" },
  { href: "/agents", id: "agents", live: false, title: "Agents" },
  { href: "/routines", id: "routines", live: false, title: "Routines" },
  { href: "/inbox", id: "inbox", live: false, title: "Inbox" },
  { href: "/skills", id: "skills", live: false, title: "Skills" },
  {
    href: "/projects",
    id: "projects",
    live: false,
    title: "Projects & Workspaces",
  },
  { href: "/settings", id: "settings", live: false, title: "Settings" },
];

/** The places a later slice builds. */
export const LATER_SECTIONS: readonly Section[] = SECTIONS.filter(
  ({ live }) => !live,
);

/** The place a path belongs to, by its first segment. */
export const sectionOf = (pathname: string): Section | undefined => {
  const [, first] = pathname.split("/");
  return SECTIONS.find(({ id }) => id === first);
};

/** The address parameter that names the Session drilled into. */
export const SESSION_PARAMETER = "session";

/** The Sessions page of a Project: it opens on the Project's major Session. */
export const projectHref = (projectId: string): string =>
  `/sessions?${PROJECT_PARAMETER}=${encodeURIComponent(projectId)}`;

/** The Sessions page drilled into one Session of a Project. */
export const sessionHref = (projectId: string, sessionId: string): string =>
  `${projectHref(projectId)}&${SESSION_PARAMETER}=${encodeURIComponent(sessionId)}`;
