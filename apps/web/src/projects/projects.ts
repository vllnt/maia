import { readEveryPage } from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";

import { type Fault, readNode } from "../connection";
import type { Loaded } from "../host";

/** What the app shows of a Project: the name a person picks it by. */
export type ProjectSummary = {
  readonly id: string;
  readonly name: string;
};

/** The address parameter that names the active Project. */
export const PROJECT_PARAMETER = "project";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/**
 * The Node's Projects, from `project.list`: every page, up to the pages a
 * list read follows (`MAX_LIST_PAGES`, 1,000 Projects).
 */
export const listProjects = readEveryPage((afterCursor) =>
  readNode((client, options) =>
    client.listProjects(
      {
        ...(afterCursor === undefined ? {} : { afterCursor }),
        limit: PAGE_SIZE,
      },
      options,
    ),
  ),
).pipe(
  Effect.map(({ items }): readonly ProjectSummary[] =>
    items.map(({ id, name }) => ({ id, name })),
  ),
);

/**
 * The Project the page works in: the one the address names, else the first
 * the Node lists. None when the Node lists none.
 */
export const activeProject = (
  projects: readonly ProjectSummary[],
  requestedId?: string,
): ProjectSummary | undefined =>
  projects.find(({ id }) => id === requestedId) ?? projects[0];

/** What the top bar names as the active Project, and why when there is none. */
export const projectLabel = (
  projects: Loaded<readonly ProjectSummary[], Fault>,
  active?: ProjectSummary,
): string => {
  if (active !== undefined) return active.name;
  if (projects.status === "loading") return "Loading Projects";
  return projects.status === "failed" ? "Projects unavailable" : "No Project";
};
