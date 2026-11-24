"use client";

import { type ReactNode, useCallback, useMemo, useState } from "react";

import { Heading, SidebarProvider } from "@vllnt/ui";
import { usePathname } from "next/navigation";

import { useResource, useSessionActions } from "../host";
import { breadcrumb, sectionOf, sidebarProjects } from "../navigation";
import { useNodeStatus } from "../node-status";
import { projectLabel, useProjectScope } from "../projects";
import { listProjectSessions } from "../sessions";

import { Composer } from "./composer";
import { pageTitle } from "./copy";
import { Inspector } from "./inspector";
import { AppSidebar } from "./sidebar";
import { ShellTopBar } from "./top-bar";

const NO_SESSIONS = new Map<never, never>();

/**
 * The signed-in app: the sidebar beside a column of the top bar over the
 * page and the inspector. The page's outline is the app (h1, for screen
 * readers), its place (h2), then the page's own headings (the empty states
 * use h3). The Sessions page ends in the composer, off until the Sessions
 * slice.
 */
export const AppShell = ({ children }: { readonly children: ReactNode }) => {
  const pathname = usePathname();
  const { active, projects } = useProjectScope();
  const { signOut } = useSessionActions();
  const node = useNodeStatus();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const toggleInspector = useCallback(() => {
    setInspectorOpen((open) => !open);
  }, []);
  const listed = useMemo(
    () => (projects.status === "ready" ? projects.value : []),
    [projects],
  );
  const read = useMemo(
    () => listProjectSessions(listed.map(({ id }) => id)),
    [listed],
  );
  const sessions = useResource(read, "offline");
  const sidebar = useMemo(
    () =>
      sidebarProjects({
        activeId: active?.id,
        projects: listed,
        sessions: sessions.status === "ready" ? sessions.value : NO_SESSIONS,
      }),
    [active, listed, sessions],
  );
  const title = pageTitle(pathname);
  return (
    <SidebarProvider>
      <div className="flex h-dvh overflow-hidden">
        <AppSidebar
          node={node}
          onSignOut={signOut}
          projects={sidebar}
          title={projectLabel(projects, active)}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <ShellTopBar
            crumbs={breadcrumb({
              fallback: projectLabel(projects, active),
              project: active,
              title,
            })}
            inspectorOpen={inspectorOpen}
            onToggleInspector={toggleInspector}
          />
          <div className="flex min-h-0 flex-1">
            <main className="flex min-w-0 flex-1 flex-col" id="main">
              <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
                <Heading className="sr-only" level={1}>
                  Maia
                </Heading>
                <Heading level={2}>{title}</Heading>
                {children}
              </div>
              {sectionOf(pathname)?.live === true ? <Composer /> : null}
            </main>
            <Inspector open={inspectorOpen} />
          </div>
        </div>
      </div>
    </SidebarProvider>
  );
};
