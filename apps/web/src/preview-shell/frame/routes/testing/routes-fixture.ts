import type { AgentRow, PreviewData, SessionRow } from "../../..";

export const session = (id: string, title = id): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status: "idle",
  statusLine: "",
  title,
  when: "1m ago",
});

export const agent = (id: string, homeSessionId?: string): AgentRow => ({
  avatar: { initial: id.slice(0, 1).toUpperCase(), tone: 2 },
  ...(homeSessionId === undefined ? {} : { homeSessionId }),
  id,
  name: `Agent ${id}`,
  scope: { kind: "workspace", projectIds: [] },
});

export const DATA: PreviewData = {
  agents: [agent("scout", "scout-home"), agent("quiet")],
  agentSessions: { scout: [session("scout-child", "Look for regressions")] },
  assistant: agent("assistant", "assistant-home"),
  conversations: {},
  looseSessions: [session("trip", "Plan the trip")],
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [session("sync", "Fix the sync retry")],
      unread: 0,
    },
    {
      avatar: { initial: "L", tone: 3 },
      id: "ledger",
      name: "Ledger",
      sessions: [session("export")],
      unread: 0,
    },
  ],
  routines: [
    {
      agentId: "scout",
      id: "nightly",
      name: "Nightly sweep",
      projectId: "ledger",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
  ],
  usage: [],
};

export const W = { workspaceId: "home" } as const;
