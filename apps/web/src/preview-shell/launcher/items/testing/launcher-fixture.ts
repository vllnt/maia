import type { PreviewData, SessionRow } from "../../..";
import { launcherItemsOf } from "../items";

export const session = (id: string, title: string): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status: "idle",
  statusLine: "Ready for your next message",
  title,
  when: "1m ago",
});

export const DATA: PreviewData = {
  agents: [
    {
      id: "scout",
      name: "Scout",
      scope: { kind: "workspace", projectIds: [] },
    },
  ],
  agentSessions: { scout: [session("scout-child", "Look for regressions")] },
  conversations: {},
  looseSessions: [session("trip", "Plan the trip")],
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [
        session("sync", "Fix the sync retry"),
        session("store", "Write the store text"),
      ],
      unread: 0,
    },
    {
      avatar: { initial: "L", tone: 2 },
      id: "ledger",
      name: "Ledger",
      sessions: [session("export", "Export to spreadsheet")],
      unread: 0,
    },
  ],
  routines: [
    {
      id: "nightly",
      name: "Nightly triage",
      projectId: "ledger",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
  ],
  usage: [],
  workspaceId: "home",
  workspaces: [
    { id: "home", name: "Home" },
    { id: "studio", name: "Studio" },
  ],
};

export const ITEMS = launcherItemsOf(DATA, "home");
export const itemOf = (id: string) =>
  ITEMS.find((candidate) => candidate.id === id);

/** An item the fixture must hold. */
export const knownItem = (id: string) => {
  const found = itemOf(id);
  if (found === undefined) throw new Error(`The fixture has no ${id}.`);
  return found;
};
