"use client";

import { createContext, type ReactNode, use, useMemo } from "react";

import { useSearchParams } from "next/navigation";

import type { Fault } from "../connection";
import { type Loaded, useResource } from "../host";

import {
  activeProject,
  listProjects,
  PROJECT_PARAMETER,
  type ProjectSummary,
} from "./projects";

/** The Projects the Node lists and the one the page works in. */
export type ProjectScopeValue = {
  readonly active?: ProjectSummary;
  readonly projects: Loaded<readonly ProjectSummary[], Fault>;
};

const ProjectScopeContext = createContext<ProjectScopeValue | undefined>(
  undefined,
);

/**
 * Reads the Node's Projects once for the whole app and names the active one
 * from the address (`?project=`), so a reload or a shared link keeps it.
 */
export const ProjectScope = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const projects = useResource(listProjects, "offline");
  const requested = useSearchParams().get(PROJECT_PARAMETER) ?? undefined;
  const value = useMemo(
    (): ProjectScopeValue => ({
      active:
        projects.status === "ready"
          ? activeProject(projects.value, requested)
          : undefined,
      projects,
    }),
    [projects, requested],
  );
  return <ProjectScopeContext value={value}>{children}</ProjectScopeContext>;
};

/** The Projects and the active one; outside `ProjectScope` is a bug. */
export const useProjectScope = (): ProjectScopeValue => {
  const value = use(ProjectScopeContext);
  if (value === undefined)
    throw new Error("Render this inside <ProjectScope>.");
  return value;
};
