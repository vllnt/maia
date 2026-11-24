import type { ProjectSummary } from "../projects";

import { projectHref } from "./navigation";
import { projectSlug } from "./sidebar";

/** One step of the top bar's title; the last has no link. */
export type Crumb = {
  readonly href?: string;
  readonly label: string;
};

/**
 * The top bar's title. A Project's major Session reads as the Project's name;
 * a Session drilled into reads `#project › title`, with the Project a link
 * back. With no Project, `fallback` says why.
 */
export const breadcrumb = ({
  fallback,
  project,
  sessionTitle,
}: {
  readonly fallback: string;
  readonly project?: ProjectSummary;
  readonly sessionTitle?: string;
}): readonly Crumb[] => {
  if (project === undefined) return [{ label: fallback }];
  if (sessionTitle === undefined) return [{ label: project.name }];
  return [
    { href: projectHref(project.id), label: `#${projectSlug(project.name)}` },
    { label: sessionTitle },
  ];
};
