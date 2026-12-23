import { type Data, hasNext } from "./levels.js";
import {
  MAX_APPLICATION_READS,
  RUN_LIMIT,
  SESSION_LIMIT,
  TASK_LIMIT,
  WORKSPACE_LIMIT,
} from "./limits.js";

const truncated = (data: Data) => ({
  projects: data.root.projects.nextCursor !== undefined,
  runs:
    data.workspaces.length > data.expandedWorkspaceCount ||
    data.allRuns.length > RUN_LIMIT ||
    hasNext(data.perWorkspace.map((page) => page.runs)),
  sessions:
    data.projects.length > data.expandedProjectCount ||
    data.allSessions.length > SESSION_LIMIT ||
    hasNext(data.perProject.map((page) => page.sessions)),
  tasks:
    data.runs.length > data.expandedRunCount ||
    data.allTasks.length > TASK_LIMIT ||
    hasNext(data.perRun.map((page) => page.tasks)),
  workspaces:
    data.projects.length > data.expandedProjectCount ||
    data.allWorkspaces.length > WORKSPACE_LIMIT ||
    hasNext(data.perProject.map((page) => page.workspaces)),
});

export const summary = (data: Data) => ({
  applicationReadCount: data.applicationReadCount,
  applicationReadLimit: MAX_APPLICATION_READS,
  counts: {
    dispatches: data.dispatches.length,
    executionProfiles: data.profiles.length,
    projects: data.projects.length,
    runs: data.runs.length,
    sessions: data.sessions.length,
    tasks: data.tasks.length,
    workspaces: data.workspaces.length,
  },
  health: data.root.status.lifecycle,
  node: {
    instanceId: data.root.status.instanceId,
    lifecycle: data.root.status.lifecycle,
    processPressure: data.root.status.processResources.pressure,
    profile: data.root.status.profile,
    storageIntegrity: data.root.status.storage.integrity,
  },
  orchestration: data.runs.length,
  projectCount: data.projects.length,
  resourcePressure: data.root.status.processResources.pressure,
  runtimeCount: data.profiles.length,
  sessionCount: data.sessions.length,
  truncated: truncated(data),
});
