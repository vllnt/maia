import { useEffect } from "react";

import { runInBrowser } from "../../../browser-store";
import { pathOf, type Route } from "../../../preview-shell";
import { useReplace } from "../../../preview-shell/navigation";
import {
  needsOnboarding,
  readDismissed,
} from "../../../preview-shell/onboarding";
import { SCREENS } from "../../../preview-shell/settings";
import { type LiveSnapshot, standInPathOf, workspacesOf } from "../..";
import { OPEN_PARAMETER } from "../../nodes";

/** What decides the first page: the stand-in address to leave, whether the address names no page, and the Node's Projects and first Workspace. */
export type FirstPage = {
  readonly atRoot: boolean;
  readonly first?: string;
  readonly projects?: number;
  readonly standIn?: string;
};

/** Whether the address asks for New Session once the Node answers (a pick of a Node from New Session). */
export const opensNewSession = (search: string) =>
  new URLSearchParams(search).get(OPEN_PARAMETER) === "new-session";

/**
 * Where the page goes once the Node answered: off the stand-in Workspace to
 * the real one, in place; from `/preview`, to onboarding for a Node with no
 * Project unless this browser dismissed it (read from the root alone), else to the first Workspace, at
 * New Session when the address asks for it. Nowhere otherwise.
 */
export const firstPageOf = (
  { atRoot, first, projects, standIn }: FirstPage,
  {
    dismissed,
    search,
  }: { readonly dismissed: () => boolean; readonly search: string },
): string | undefined => {
  if (standIn !== undefined) return `${standIn}${search}`;
  if (!atRoot || projects === undefined) return undefined;
  if (needsOnboarding(projects, dismissed())) return SCREENS.onboarding.href;
  if (first === undefined) return undefined;
  return pathOf({
    kind: opensNewSession(search) ? "new" : "workspace",
    workspaceId: first,
  });
};

/** What `firstPageOf` reads from one snapshot and the route. */
export const firstPageIn = (
  live: LiveSnapshot | undefined,
  route: Route | undefined,
  atRoot: boolean,
): FirstPage => {
  if (live === undefined) return { atRoot };
  const standIn = standInPathOf(live, route);
  const first = workspacesOf(live)[0]?.id;
  return {
    atRoot,
    projects: live.projects.length,
    ...(first === undefined ? {} : { first }),
    ...(standIn === undefined ? {} : { standIn }),
  };
};

/** Moves the address to the first page once the Node answered (`firstPageOf`); pages outside the routes, such as onboarding, stay where they are. */
export const useOpenFirstPage = (
  live: LiveSnapshot | undefined,
  route: Route | undefined,
  atRoot: boolean,
) => {
  const replace = useReplace();
  const { first, projects, standIn } = firstPageIn(live, route, atRoot);
  useEffect(() => {
    const search = globalThis.location.search;
    const next = firstPageOf(
      {
        atRoot,
        ...(first === undefined ? {} : { first }),
        ...(projects === undefined ? {} : { projects }),
        ...(standIn === undefined ? {} : { standIn }),
      },
      { dismissed: () => runInBrowser(readDismissed), search },
    );
    if (next !== undefined) replace(next);
  }, [atRoot, first, projects, replace, standIn]);
};
