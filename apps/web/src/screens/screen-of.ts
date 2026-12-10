/**
 * Which screen an address under `/preview` names. The `/preview` tree is
 * one client route tree (D-378): no route file per screen, so a static
 * export holds the whole tree in one HTML file, and this function stands
 * where Next's file routes stood. It reads the route with the frame's own
 * parser (`routeOfSegments`) and adds the screens that parser leaves out
 * (Settings' own pages, an Agent's settings, onboarding).
 */

import { pathOf, type Route, routeOfSegments } from "../preview-shell/frame";
import { shellSegmentsOf } from "../preview-shell/navigation";
import {
  movedOf,
  type MovedTo,
  type SectionId,
  sectionOf,
} from "../preview-shell/settings";

/**
 * A page of Settings: a section, the Machines list, one machine, the old
 * address of a section that moved (it opens the new home), or an address
 * that names none.
 */
export type SettingsScreen =
  | { readonly id: SectionId; readonly kind: "section"; readonly title: string }
  | { readonly id: string; readonly kind: "machine" }
  | { readonly kind: "default" }
  | { readonly kind: "machines" }
  | { readonly kind: "missing" }
  | { readonly kind: "moved"; readonly to: MovedTo };

export type Screen =
  | {
      readonly agentId: string;
      readonly kind: "agent-settings";
      readonly workspaceId: string;
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "onboarding" }
  | { readonly kind: "opening" }
  | {
      readonly kind: "project-routines";
      readonly projectId: string;
      readonly workspaceId: string;
    }
  | { readonly kind: "route"; readonly route: ScreenRoute }
  | { readonly kind: "settings"; readonly page: SettingsScreen };

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const settingsScreenOf = (rest: readonly string[]): SettingsScreen => {
  const [first, second, ...more] = rest;
  if (first === undefined) return { kind: "default" };
  if (first === "machines" && more.length === 0)
    return second === undefined
      ? { kind: "machines" }
      : { id: second, kind: "machine" };
  if (second !== undefined) return { kind: "missing" };
  const entry = sectionOf(first);
  if (entry !== undefined)
    return { id: entry.id, kind: "section", title: entry.title };
  const moved = movedOf(first);
  return moved === undefined
    ? { kind: "missing" }
    : { kind: "moved", to: moved };
};

/** A Workspace page's segment as the route spells it: the Tasks page's old `goals` reads as `tasks`. */
const spelledAs = (segment: string | undefined, index: number) =>
  index === 2 && segment === "goals" ? "tasks" : segment;

/**
 * Whether the route's own path spells the same segments: the parser
 * forgives extra segments (`tasks/<id>/x`), and Next's file routes did not.
 */
const spellsRoute = (route: Route, segments: readonly string[]) => {
  const own = shellSegmentsOf(pathOf(route).split("?")[0] ?? "").map(decode);
  return (
    own.length === segments.length &&
    own.every((segment, index) => segment === spelledAs(segments[index], index))
  );
};

/** The screen of the segments under `/preview` (`useShellSegments`). */
export const screenOf = (raw: readonly string[]): Screen => {
  const segments = raw.map(decode);
  const [scope, workspaceId, page, id, tail, ...more] = segments;
  if (scope === undefined) return { kind: "opening" };
  if (scope === "onboarding" && workspaceId === undefined)
    return { kind: "onboarding" };
  if (scope === "settings")
    return { kind: "settings", page: settingsScreenOf(segments.slice(1)) };
  if (scope === "w" && workspaceId !== undefined && id !== undefined) {
    if (page === "agents" && tail === "settings" && more.length === 0)
      return { agentId: id, kind: "agent-settings", workspaceId };
    if (page === "p" && tail === "routines" && more.length === 0)
      return { kind: "project-routines", projectId: id, workspaceId };
  }
  const route = routeOfSegments(raw);
  return route === undefined ||
    route.kind === "settings" ||
    !spellsRoute(route, segments)
    ? { kind: "not-found" }
    : { kind: "route", route };
};

type ScreenRoute = Exclude<Route, { readonly kind: "settings" }>;

const routeTitleOf = (route: ScreenRoute) => {
  switch (route.kind) {
    case "agent":
      return route.sessionId === undefined ? "Agent" : "Session";
    case "loose-session":
    case "session":
      return "Session";
    case "new":
    case "new-loose":
    case "new-session":
      return "New Session";
    case "project-routine":
    case "routine":
      return "Routine";
    case "agents":
      return "Agents";
    case "goal":
      return "Task";
    case "goals":
      return "Tasks";
    case "inbox":
      return "Inbox";
    case "project":
      return "Project";
    case "routines":
      return "Routines";
    case "workspace":
      return "Workspace";
  }
};

const settingsTitleOf = (page: SettingsScreen) => {
  switch (page.kind) {
    case "section":
      return `${page.title} · Settings`;
    case "machine":
      return "Machine · Machines · Settings";
    case "machines":
      return "Machines · Settings";
    case "default":
    case "missing":
    case "moved":
      return "Settings";
  }
};

const partOf = (screen: Screen): string | undefined => {
  switch (screen.kind) {
    case "agent-settings":
      return "Agent settings";
    case "project-routines":
      return "Project";
    case "route":
      return routeTitleOf(screen.route);
    case "settings":
      return settingsTitleOf(screen.page);
    case "not-found":
    case "onboarding":
    case "opening":
      return undefined;
  }
};

/** The document title a screen shows, as the route files' metadata named it. */
export const documentTitleOf = (screen: Screen): string => {
  const part = partOf(screen);
  return part === undefined ? "Maia" : `${part} · Maia`;
};
