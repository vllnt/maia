import { EXECUTOR_IDS } from "@maiaos/protocol/executor";

import type { AgentRow, PreviewData } from "../..";

import { CONVERSATIONS, PICKER_OPTIONS, PICKERS, TURNS } from "./chat";
import {
  asking,
  LABS_LOOSE,
  LABS_PROJECTS,
  PANEL_TOOLS,
  placed,
  row,
} from "./sessions";

/*
 * Mock data for the preview: four Projects building a small product, the
 * manager conversation of the first, and three usage meters. The names and
 * tasks are fiction; none names a real product, vendor or model.
 */

/** What each Project's manager is doing, for its default Agent row. */
const MANAGER_STATES: Readonly<Record<string, AgentRow["state"]>> = {
  harbor: "needs-you",
  pantry: "working",
};

/**
 * The one name of a default Agent, the Workspace's and each Project's: the
 * Manager, flagged as default and never deleted.
 */
export const DEFAULT_AGENT_NAME = "Manager";

/**
 * Every Session runs on a machine (owner decision 30), so every sample
 * Session names one: its executor's, unless the row names its own.
 */
const onMachines = (data: PreviewData): PreviewData => ({
  ...data,
  ...(data.agentSessions === undefined
    ? {}
    : {
        agentSessions: Object.fromEntries(
          Object.entries(data.agentSessions).map(([id, sessions]) => [
            id,
            sessions.map(placed),
          ]),
        ),
      }),
  ...(data.looseSessions === undefined
    ? {}
    : { looseSessions: data.looseSessions.map(placed) }),
  projects: data.projects.map((project) => ({
    ...project,
    sessions: project.sessions.map(placed),
  })),
});

/**
 * Each Project's rail Agents: its manager first (the default Agent, whose
 * home Session is the Project chat), then the Workspace's Agents scoped to
 * it. Prototype data: the adapter reads them from `agent.list` later.
 */
const withProjectAgents = (data: PreviewData): PreviewData => ({
  ...data,
  projects: data.projects.map((project) => ({
    ...project,
    agents: [
      {
        about: `I run ${project.name}: I start its Sessions and keep its goals.`,
        avatar: { initial: "M", tone: project.avatar.tone },
        homeSessionId: project.id,
        id: `manager-${project.id}`,
        isDefault: true,
        name: DEFAULT_AGENT_NAME,
        scope: { kind: "project", projectId: project.id },
        state: MANAGER_STATES[project.id] ?? "idle",
      },
      ...(data.agents ?? []).filter(({ scope }) =>
        scope.kind === "project"
          ? scope.projectId === project.id
          : scope.projectIds.includes(project.id),
      ),
    ],
  })),
});

/** A sample Workspace as the shell reads it: every Session placed, every Project's Agents listed. */
const sampleOf = (data: PreviewData): PreviewData =>
  withProjectAgents(onMachines(data));

export const PREVIEW_DATA: PreviewData = sampleOf({
  agents: [
    {
      about: "I watch the nightly builds and prepare each release.",
      avatar: { initial: "R", tone: 3 },
      homeSessionId: "agent-release-home",
      id: "agent-release",
      name: "Release manager",
      scope: {
        kind: "workspace",
        projectIds: ["pantry", "harbor", "sample-app"],
      },
      state: "working",
      suggestions: [
        "Check the nightly build",
        "Draft notes for the next release",
        "What blocks the tablet release?",
      ],
    },
    {
      about: "I read new feedback and group it by what people ask for.",
      avatar: { initial: "F", tone: 1 },
      homeSessionId: "agent-triage-home",
      id: "agent-triage",
      name: "Feedback triage",
      scope: { kind: "workspace", projectIds: ["pantry", "ledger"] },
      state: "needs-you",
      suggestions: ["Triage the new feedback", "Which feedback repeats most?"],
    },
    {
      about: "I write the store text and check each translation.",
      avatar: { initial: "S", tone: 4 },
      homeSessionId: "agent-store-text-home",
      id: "agent-store-text",
      name: "Store text writer",
      scope: { kind: "project", projectId: "pantry" },
      state: "idle",
      suggestions: [
        "Write the tablet release text",
        "Check the store text for typos",
      ],
    },
    {
      about: "I review spending and flag costs that jump.",
      avatar: { initial: "B", tone: 2 },
      id: "agent-budget",
      name: "Budget reviewer",
      scope: { kind: "project", projectId: "harbor" },
      state: "idle",
      suggestions: [
        "Review the budget view",
        "Summarise this month's spend",
        "Flag costs that doubled",
      ],
    },
  ],
  assistant: {
    about: "I keep track of what needs you and start the right Session.",
    avatar: { initial: "M", tone: 1 },
    homeSessionId: "assistant-home",
    id: "agent-assistant",
    isDefault: true,
    name: DEFAULT_AGENT_NAME,
    scope: {
      kind: "workspace",
      projectIds: ["pantry", "harbor", "ledger", "sample-app"],
    },
    state: "idle",
    suggestions: [
      "What needs me today?",
      "Start a Session in Pantry",
      "Summarise yesterday's work",
    ],
  },
  conversations: CONVERSATIONS,
  inboxUnread: 4,
  looseSessions: LABS_LOOSE,
  panelTools: PANEL_TOOLS,
  picker: {
    effort: "medium",
    executor: EXECUTOR_IDS.claudeCode,
    model: "Model L",
  },
  pickerOptions: PICKER_OPTIONS,
  pickers: PICKERS,
  projects: LABS_PROJECTS,
  routines: [
    {
      agentId: "agent-release",
      id: "routine-nightly",
      name: "Nightly build check",
      projectId: "pantry",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
    {
      agentId: "agent-triage",
      id: "routine-triage",
      name: "Triage new feedback",
      projectId: "ledger",
      schedule: { kind: "interval", summary: "Every 30m" },
      state: "active",
    },
    {
      agentId: "agent-release",
      id: "routine-tag",
      name: "Draft notes on a release tag",
      projectId: "pantry",
      schedule: { kind: "event", summary: "On release" },
      state: "active",
    },
    {
      id: "routine-changelog",
      name: "Weekly changelog",
      projectId: "sample-app",
      schedule: { kind: "cron", summary: "Mon 09:00" },
      state: "paused",
    },
  ],
  turns: TURNS,
  usage: [
    { icon: "alpha", id: "usage-alpha", label: "Executor A", percent: 64 },
    { icon: "beta", id: "usage-beta", label: "Executor B", percent: 81 },
    {
      icon: "gamma",
      id: "usage-gamma",
      label: "Executor C",
    },
  ],
  workspaceId: "maia-labs",
  workspaces: [
    { id: "personal", kind: "personal", name: "Personal", needsYou: 2 },
    { id: "maia-labs", name: "Maia Labs", needsYou: 6 },
    { id: "client-work", name: "Client work" },
  ],
});

/**
 * The person's own Workspace: one small Project and the scratch Sessions in
 * no Project, which its home lists. No Agents or Routines beyond the
 * Assistant.
 */
export const PERSONAL_DATA: PreviewData = sampleOf({
  ...PREVIEW_DATA,
  agents: [],
  agentSessions: {},
  inboxUnread: 1,
  looseSessions: [
    asking(
      row([
        "p-taxes",
        "Gather what the tax return still needs",
        "needs-you",
        "2h",
      ]),
      "Upload the laptop receipt, or skip that deduction?",
    ),
    row(["p-trip", "Plan the train trip to Lyon", "idle", "1d"]),
    row([
      "p-reading",
      "Summarise the saved articles on sleep",
      "done",
      "3d",
      "beta",
    ]),
  ],
  projects: [
    {
      avatar: { initial: "W", tone: 1 },
      id: "website",
      name: "Personal website",
      sessions: [
        row(["p-site-photos", "Swap the portfolio photos", "idle", "4d"]),
      ],
      unread: 0,
    },
  ],
  routines: [],
  turns: {},
  workspaceId: "personal",
});

/** TEST DATA. A sample Workspace's data by id ("maia-labs" or "personal"); `undefined` for any other. */
export const workspaceDataOf = (
  workspaceId: string,
): PreviewData | undefined => {
  if (workspaceId === PERSONAL_DATA.workspaceId) return PERSONAL_DATA;
  return workspaceId === PREVIEW_DATA.workspaceId ? PREVIEW_DATA : undefined;
};
