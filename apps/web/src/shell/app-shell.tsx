"use client";

import { SidebarProvider } from "@vllnt/ui";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { useSessionActions } from "../host";
import { useNodeStatus } from "../node-status";
import { useProjectScope } from "../projects";
import { useSelection, useSessionsScope } from "../sessions";
import { AppSidebar } from "../sidebar";
import { currentVersion, useUpdatesScope } from "../updater";
import { useUsage } from "../usage";

const NO_PROJECTS: readonly never[] = [];
const NO_SESSIONS = new Map<never, never>();

/**
 * The signed-in app: the sidebar beside the page, which brings its own top
 * bar. The sidebar's tree reads from the same followed Sessions as the page,
 * so a Session is never shown in two states.
 */
export const AppShell = ({ children }: { readonly children: ReactNode }) => {
  const { projects } = useProjectScope();
  const { sessions } = useSessionsScope();
  const { active, focused, now } = useSelection();
  const { signOut } = useSessionActions();
  const node = useNodeStatus();
  const pathname = usePathname();
  const { view } = useUpdatesScope();
  const usage = useUsage();
  const version =
    view.status === "ready" ? currentVersion(view.show.nodes) : undefined;
  return (
    <SidebarProvider>
      <div className="flex h-dvh overflow-hidden">
        <AppSidebar
          {...(active === undefined ? {} : { activeId: active.id })}
          {...(focused === undefined ? {} : { focusedId: focused.session.id })}
          node={node}
          now={now}
          onSignOut={signOut}
          projects={projects.status === "ready" ? projects.value : NO_PROJECTS}
          sessions={
            sessions.status === "ready" ? sessions.value.byProject : NO_SESSIONS
          }
          updates={{
            current: pathname === "/updates",
            ...(version === undefined ? {} : { version }),
          }}
          usage={usage}
        />
        {children}
      </div>
    </SidebarProvider>
  );
};
