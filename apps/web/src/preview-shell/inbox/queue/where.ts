/**
 * Where an Inbox item lives, as crumbs (Workspace › Project › Session or
 * goal), and the page Enter opens. The item names its place by ids; the
 * crumbs carry the names the shell's data gives, and say what a part is
 * when the data does not name it.
 */

import { EMPTY_DATA, type PreviewData } from "../..";
import {
  goalPath,
  projectPath,
  sessionPath,
  workspacePath,
} from "../../mentions";
import type { InboxPlace } from "../model";

export type Crumb = { readonly href: string; readonly label: string };

/** The names `data` gives the Workspace, Project and Session of a place, with a plain word where it gives none. */
const namesOf = (
  { projectId, sessionId, workspaceId }: InboxPlace,
  { projects, workspaces = [] }: PreviewData,
) => ({
  project: projects.find(({ id }) => id === projectId)?.name ?? "Project",
  session:
    projects
      .flatMap(({ sessions }) => sessions)
      .find(({ id }) => id === sessionId)?.title ?? "Session",
  workspace:
    workspaces.find(({ id }) => id === workspaceId)?.name ?? "Workspace",
});

/** The crumbs of a place, named from `data`; the list drops a part the place does not name. */
export const crumbsOf = (
  place: InboxPlace,
  data: PreviewData = EMPTY_DATA,
): readonly Crumb[] => {
  const { goalId, projectId, sessionId, workspaceId } = place;
  const names = namesOf(place, data);
  return [
    { href: workspacePath(workspaceId), label: names.workspace },
    projectId === undefined
      ? undefined
      : { href: projectPath(workspaceId, projectId), label: names.project },
    sessionId === undefined
      ? undefined
      : {
          href: sessionPath(workspaceId, sessionId, projectId),
          label: names.session,
        },
    goalId === undefined
      ? undefined
      : { href: goalPath(workspaceId, goalId), label: "Task" },
  ].filter((crumb) => crumb !== undefined);
};

/** The page Enter opens: the deepest crumb (the Session, goal or Project). */
export const targetOf = (place: InboxPlace) =>
  crumbsOf(place).at(-1)?.href ?? workspacePath(place.workspaceId);
