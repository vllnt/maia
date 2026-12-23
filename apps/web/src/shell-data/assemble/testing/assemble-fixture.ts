import { EXECUTOR_IDS } from "@maiaos/sdk";

import {
  DEFAULT_WORKSPACE_ID,
  type PreviewData,
  type Route,
} from "../../../preview-shell";
import { panelOf } from "../../../preview-shell/frame";
import { entryOf } from "../../../testing/session-fixtures";
import { OWNER_LABEL } from "../../rows";
import { FIXTURE_AT } from "../../testing/records";
import type { LiveSnapshot } from "../snapshot";

export const NOW = Date.parse(FIXTURE_AT);

export const manager = entryOf({
  executor: {
    connectionId: "connection_one",
    effort: "high",
    kind: EXECUTOR_IDS.codex,
  },
  id: "session_manager",
  labels: { [OWNER_LABEL]: "operator" },
  projectId: "project_web",
  status: "working",
});
export const child = entryOf({
  id: "session_child",
  parentSessionId: "session_manager",
  projectId: "project_web",
  status: "idle",
});
export const home = entryOf({
  id: "session_home",
  projectId: "project_web",
  status: "idle",
});
export const started = entryOf({
  id: "session_started",
  parentSessionId: "session_home",
  projectId: "project_web",
  status: "done",
});

export const live: LiveSnapshot = {
  byProject: new Map([
    ["project_docs", []],
    ["project_web", [manager, child, home, started]],
  ]),
  projects: [
    { id: "project_web", name: "Web fixture" },
    { id: "project_docs", name: "Docs fixture" },
  ],
  readAt: NOW,
};

export const inboxItem = (
  itemId: string,
  kind: "confirmation" | "finished_session",
  sessionId?: string,
) => ({
  createdAt: FIXTURE_AT,
  itemId,
  kind,
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1" as const,
  ...(sessionId === undefined ? {} : { sessionId }),
  state: "open" as const,
  updatedAt: FIXTURE_AT,
});

export const workspaceId = DEFAULT_WORKSPACE_ID;

/** Every route whose right panel lists Sessions, for the Projects and Agents in `data`. */
const panelRoutesOf = (data: PreviewData): readonly Route[] => [
  { kind: "workspace", workspaceId },
  { kind: "new-loose", workspaceId },
  { kind: "goals", workspaceId },
  { kind: "inbox", workspaceId },
  ...data.projects.map(({ id }): Route => ({
    kind: "project",
    projectId: id,
    view: "home",
    workspaceId,
  })),
  ...[data.assistant, ...(data.agents ?? [])].flatMap((agent) =>
    agent === undefined
      ? []
      : [{ agentId: agent.id, kind: "agent", workspaceId } satisfies Route],
  ),
];

/** The ids of every Session list the shell's data holds and every right panel shows. */
export const sessionListsOf = (data: PreviewData) => [
  ...data.projects.map(({ sessions }) => sessions),
  data.looseSessions ?? [],
  ...Object.values(data.agentSessions ?? {}),
  ...panelRoutesOf(data).map((route) => panelOf(data, route).sessions),
];
