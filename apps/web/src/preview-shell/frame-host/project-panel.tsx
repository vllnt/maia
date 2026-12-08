"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import { useSearchParams } from "next/navigation";

import { type PaneKind, useDock } from "../dock";
import { pathOf, type ProjectView, projectViewOf, type Route } from "../frame";
import { useReplace } from "../navigation";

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
