"use client";

import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useSearchParams } from "next/navigation";

import { type PaneKind, useDock } from "../../dock";
import {
  pathOf,
  projectPageHrefOf,
  type ProjectView,
  projectViewOf,
  type Route,
} from "../../frame";
import { isClosingLayer, useReplace } from "../../navigation";
import { ProjectHome, type ProjectHomeProps } from "../../project-page";

const isProjectView = (pane: PaneKind | undefined): pane is ProjectView =>
  pane === "home" ||
  pane === "automation" ||
  pane === "github" ||
  pane === "settings";

/** On arrival the URL chooses the tab. After that, a selection in either dock updates the URL. */
export const ProjectPanelSync = ({ route }: { readonly route?: Route }) => {
  const named = useSearchParams().get("panel");
  const panel = projectViewOf(named ?? undefined);
  const dock = useDock();
  const replace = useReplace();
  const project = route?.kind === "project" ? route : undefined;
  const path =
    project === undefined ? undefined : pathOf({ ...project, view: "home" });
  const address =
    named === null || path === undefined ? path : `${path}?panel=${named}`;
  const lastAddress = useRef<string>(undefined);
  const { layout, opened, ready } = dock;
  const right = layout.right.active;
  const bottom = layout.bottom.active;
  const previous = useRef({ bottom, opened, right });
  const sync = useEffectEvent(() => {
    const last = previous.current;
    previous.current = { bottom, opened, right };
    if (!ready || project === undefined) {
      lastAddress.current = undefined;
      return;
    }
    if (address !== lastAddress.current) {
      if (path === lastAddress.current?.split("?")[0] && isClosingLayer())
        return;
      lastAddress.current = address;
      if (named === panel) dock.open(panel);
      else dock.activate(panel);
      return;
    }
    // An explicit pick wins even when that tab was already active in its own dock.
    const selected = [
      opened === last.opened ? undefined : opened?.pane,
      bottom === last.bottom ? undefined : bottom,
      right === last.right ? undefined : right,
    ].find(isProjectView);
    if (selected !== undefined && selected !== panel) {
      const destination = pathOf({ ...project, view: selected });
      lastAddress.current = destination;
      replace(destination);
    }
  });
  useLayoutEffect(() => {
    sync();
  }, [address, bottom, opened, ready, right]);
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
