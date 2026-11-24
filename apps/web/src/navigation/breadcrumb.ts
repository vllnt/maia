import type { ProjectSummary } from "../projects";

import { projectHref } from "./navigation";
import { projectSlug } from "./sidebar";

/** One step of the top bar's breadcrumb; the last has no link. */
export type Crumb = {
  readonly href?: string;
  readonly label: string;
};

/**
 * `#project / title`: the active Project (a link to its Sessions) then the
 * page's title. With no Project, `fallback` says why and the title follows.
 */
export const breadcrumb = ({
  fallback,
  project,
  title,
}: {
  readonly fallback: string;
  readonly project?: ProjectSummary;
  readonly title: string;
}): readonly Crumb[] => [
  project === undefined
    ? { label: fallback }
    : {
        href: projectHref(project.id),
        label: `#${projectSlug(project.name)}`,
      },
  { label: title },
];
