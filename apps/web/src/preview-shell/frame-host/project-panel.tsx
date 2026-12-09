"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useSearchParams } from "next/navigation";

import { type PaneKind, useDock } from "../dock";
import {
  pathOf,
  projectPageHrefOf,
  type ProjectView,
  projectViewOf,
  type Route,
} from "../frame";
import { useReplace } from "../navigation";
import { ProjectHome, type ProjectHomeProps } from "../project-page";

const isProjectView = (pane: PaneKind | undefined): pane is ProjectView =>
  pane === "home" ||
  pane === "automation" ||
  pane === "github" ||
  pane === "settings";

/**
 * Keeps a Project page's `?panel=` and the dock's Project tab in step: the
 * URL picks the tab on arrival and on back/forward, and picking a tab
 * replaces the URL. The search param alone changes, so the chat in the
 * centre never remounts. It replaces the URL in place: a router navigation
 * landed late under load and pulled the dock back to the tab it named.
 */
export const ProjectPanelSync = ({ route }: { readonly route?: Route }) => {
  const panel = projectViewOf(useSearchParams().get("panel") ?? undefined);
  const dock = useDock();
  const replace = useReplace();
  const project = route?.kind === "project" ? route : undefined;
  const projectId = project?.projectId;
  const active = [dock.layout.right.active, dock.layout.bottom.active].find(
    isProjectView,
  );
  const seen = useRef(active);
  const showPanel = useEffectEvent((view: ProjectView) => {
    dock.activate(view);
  });
  const followTab = useEffectEvent((tab: ProjectView | undefined) => {
    const changed = seen.current !== tab;
    seen.current = tab;
    if (!changed || project === undefined || tab === undefined) return;
    if (tab !== panel) replace(pathOf({ ...project, view: tab }));
  });
  // Keyed on the Project's id, not the route object: the frame builds a new
  // route on every store update, and `activate` always sets a new layout, so
  // an object key re-ran this effect on each update until React gave up.
  useEffect(() => {
    if (projectId !== undefined) showPanel(panel);
  }, [panel, projectId]);
  useEffect(() => {
    followTab(active);
  }, [active]);
  return null;
};

/**
 * A Project's Home with the page its address names: on a Project's page the
 * open page lives in `?page=<slug>`, so a link, a reload and Back keep it,
 * and opening another replaces the address in place. Elsewhere (a Session
 * beside its Project's panel) the Home keeps the open page itself.
 */
export const ProjectHomeAt = ({
  route,
  ...props
}: Omit<ProjectHomeProps, "onOpenSlug" | "openSlug"> & {
  readonly route?: Route;
}) => {
  const addressed = useSearchParams().get("page") ?? undefined;
  const replace = useReplace();
  const [kept, setKept] = useState<{
    readonly projectId: string;
    readonly slug?: string;
  }>();
  if (route?.kind === "project")
    return (
      <ProjectHome
        {...props}
        onOpenSlug={(slug) => {
          replace(projectPageHrefOf(route, slug));
        }}
        {...(addressed === undefined ? {} : { openSlug: addressed })}
      />
    );
  const slug = kept?.projectId === props.projectId ? kept.slug : undefined;
  return (
    <ProjectHome
      {...props}
      onOpenSlug={(next) => {
        setKept({
          projectId: props.projectId,
          ...(next === undefined ? {} : { slug: next }),
        });
      }}
      {...(slug === undefined ? {} : { openSlug: slug })}
    />
  );
};
