/**
 * The preview's local mock state: what starting a Session changes when no
 * Node stands behind the page. Pure functions over `PreviewData`, so the
 * frame keeps one state value and the transitions stay testable. The real
 * shell replaces these with SDK operations (`session.create`).
 */

import type { Machine, PreviewData, SessionRow } from "../..";
import type { Route } from "../routes";
/** The longest title a first message gives a new Session. */
export const TITLE_MAX = 60;

/** A Session's title from its first message: the first line, trimmed and cut. */
export const titleOf = (text: string) => {
  const line = (text.trim().split("\n")[0] ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1)}…`;
};

const newSession = (id: string, text: string): SessionRow => ({
  age: "now",
  executor: "alpha",
  id,
  result: "",
  status: "running",
  statusLine: "Working",
  title: titleOf(text),
  when: "just now",
});

/** Puts a running Session first in its Project's list, or in the list of Sessions in no Project. */
const startSession = (
  data: PreviewData,
  projectId: string | undefined,
  session: SessionRow,
): PreviewData =>
  projectId === undefined
    ? { ...data, looseSessions: [session, ...(data.looseSessions ?? [])] }
    : {
        ...data,
        projects: data.projects.map((project) =>
          project.id === projectId
            ? { ...project, sessions: [session, ...project.sessions] }
            : project,
        ),
      };

/** Where a New Session page starts its Session (a Project's id, none for no Project) and the page it opens. */
const startOf = (data: PreviewData, route: Route) => {
  if (route.kind === "new-loose")
    return {
      at: undefined,
      opens: (sessionId: string): Route => ({
        kind: "loose-session",
        sessionId,
        workspaceId: route.workspaceId,
      }),
    };
  if (
    route.kind !== "new-session" ||
    !data.projects.some(({ id }) => id === route.projectId)
  )
    return;
  return {
    at: route.projectId,
    opens: (sessionId: string): Route => ({
      ...route,
      kind: "session",
      sessionId,
    }),
  };
};

export type Draft = {
  /** Makes the new message and Session ids unique. */
  readonly seq: number;
  readonly text: string;
};

export type SendResult = {
  readonly data: PreviewData;
  /** Where the frame goes next: a started Session replaces the empty one. */
  readonly route: Route;
};

/**
 * Sends a person's message. On a New Session it starts a running Session,
 * holding the message, at the top of its Project (or of the Sessions in no
 * Project) and opens it. Anywhere else the conversation view shows the
 * message itself, so nothing changes here; blank text or an unknown Project
 * changes nothing either.
 */
export const sendMessage = (
  data: PreviewData,
  route: Route,
  { seq, text }: Draft,
): SendResult => {
  const start = startOf(data, route);
  if (start === undefined || text.trim() === "") return { data, route };
  const sessionId = `local-s${seq}`;
  const started = startSession(data, start.at, newSession(sessionId, text));
  return {
    data: {
      ...started,
      conversations: {
        ...started.conversations,
        [sessionId]: [
          { id: `local-m${seq}`, kind: "person", text: text.trim() },
        ],
      },
    },
    route: start.opens(sessionId),
  };
};

/**
 * The Workspace's default Agent with first messages drawn from this
 * Workspace: one names its first Project, so another Workspace's Project
 * never shows. Sample copy until the Node suggests them.
 */
export const withWorkspaceSuggestions = (data: PreviewData): PreviewData => {
  const { assistant, projects } = data;
  if (assistant?.suggestions === undefined) return data;
  const first = projects[0]?.name;
  return {
    ...data,
    assistant: {
      ...assistant,
      suggestions: [
        "What needs me today?",
        first === undefined ? "Start a Session" : `Start a Session in ${first}`,
        "Summarise yesterday's work",
      ],
    },
  };
};

/**
 * The data with one Session on another machine, wherever it sits: in a
 * Project or in none. Sample state until the Node moves Sessions (R-MV1).
 */
export const withSessionMachine = (
  data: PreviewData,
  sessionId: string,
  machine: Machine,
): PreviewData => {
  const move = (sessions: readonly SessionRow[]) =>
    sessions.map((session) =>
      session.id === sessionId ? { ...session, machine } : session,
    );
  const { looseSessions, projects } = data;
  return {
    ...data,
    projects: projects.map((project) => ({
      ...project,
      sessions: move(project.sessions),
    })),
    ...(looseSessions === undefined
      ? {}
      : { looseSessions: move(looseSessions) }),
  };
};
