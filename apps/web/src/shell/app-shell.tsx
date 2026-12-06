"use client";

import { type ReactNode, useCallback, useState } from "react";

import { SidebarProvider } from "@vllnt/ui";
import { usePathname } from "next/navigation";

import { useSessionActions } from "../host";
import type { Opening } from "../new-session";
import { useNodeStatus } from "../node-status";
import { useProjectScope } from "../projects";
import { useSelection, useSessionsScope } from "../sessions";
import { AppSidebar } from "../sidebar";
import { currentVersion, useUpdatesScope } from "../updater";
import { useUsage } from "../usage";
import { useFitHeight } from "../viewport";

import { ShellNewSession } from "./new-session";

const NO_PROJECTS: readonly never[] = [];
const NO_SESSIONS = new Map<never, never>();

/**
 * The signed-in app: the sidebar beside the page, which brings its own top
 * bar, and the New Session dialog that the sidebar's "+" buttons open. The
 * sidebar's tree reads from the same followed Sessions as the page, so a
 * Session is never shown in two states.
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
  const [opening, setOpening] = useState<Opening>();
  const close = useCallback(() => {
    setOpening(undefined);
  }, []);
  const listed = projects.status === "ready" ? projects.value : NO_PROJECTS;
  const height = useFitHeight();
  return (
    <SidebarProvider>
      <div
        className="flex h-dvh overflow-hidden"
        style={height === undefined ? undefined : { height }}
      >
        <AppSidebar
          {...(active === undefined ? {} : { activeId: active.id })}
          {...(focused === undefined ? {} : { focusedId: focused.session.id })}
          node={node}
          now={now}
          onNewSession={setOpening}
          onSignOut={signOut}
          {...(projects.status === "loading" ? {} : { projects: listed })}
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
      <ShellNewSession
        onClose={close}
        {...(opening === undefined ? {} : { opening })}
        projects={listed}
      />
    </SidebarProvider>
  );
};
