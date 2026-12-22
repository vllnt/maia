"use client";

import { useState } from "react";

import type { AgentRow, Project } from "../..";
import { agentChange, agentSettingsHrefOf, NewAgentSheet } from "../../agents";
import { pathOf, type PreviewStore } from "../../frame";
import { useNavigate } from "../../navigation";
import { FlowDialog, FlowOutcome } from "../../node-flow";
import type { RailActions } from "../../rail";

import { workspaceIdOf } from "./use-frame";

/** A Project's Manager opens the Project's Settings tab; another Agent its own settings page. */
const settingsHrefOf = (workspaceId: string, agent: AgentRow) =>
  agent.isDefault === true && agent.scope.kind === "project"
    ? pathOf({
        kind: "project",
        projectId: agent.scope.projectId,
        view: "settings",
        workspaceId,
      })
    : agentSettingsHrefOf(workspaceId, agent.id);

/** The Node's answer to the last rail change, until the person dismisses it. */
const Outcome = ({
  flow,
}: {
  readonly flow: ReturnType<typeof agentChange.useChange>;
}) => {
  const [dismissed, setDismissed] = useState<object>();
  const { state } = flow;
  if (state.step !== "done" && state.step !== "failed") return null;
  if (dismissed === state) return null;
  return (
    <div className="fixed bottom-4 left-4 z-50 flex max-w-[min(28rem,calc(100vw-2rem))] items-start gap-x-3 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-composer-bg))] px-3 py-2 shadow-lg">
      <FlowOutcome className="min-w-0 flex-1" state={state} />
      <button
        className="shrink-0 text-[length:var(--shell-fs-meta)] underline-offset-2 hover:underline"
        onClick={() => {
          setDismissed(state);
        }}
        type="button"
      >
        Dismiss
      </button>
    </div>
  );
};

/**
 * The rail's Agent actions, each through the Node: "+ New Agent" opens the
 * New Agent sheet for that Project, Rename and Delete ask the Node for a
 * preview (`agents.change` revise and disable) and the person confirms;
 * the Node's receipt shows at the foot of the window. The Node never
 * deletes an Agent: Delete disables it for good, and the dialog says so.
 * The default Agent has no Delete.
 */
export const useRailAgents = (store: PreviewStore) => {
  const navigate = useNavigate();
  const change = agentChange.useChange();
  const [creatingFor, setCreatingFor] = useState<Project>();
  const workspaceId = workspaceIdOf(store.route, store.data);
  const actions: Pick<
    RailActions,
    "onAddAgent" | "onAgentMenu" | "onRenameAgent"
  > = {
    onAddAgent: (projectId) => {
      setCreatingFor(store.data.projects.find(({ id }) => id === projectId));
    },
    onAgentMenu: (action, agent) => {
      if (action === "settings") navigate(settingsHrefOf(workspaceId, agent));
      else if (agent.isDefault !== true)
        change.ask({ agentId: agent.id, kind: "disable" });
    },
    onRenameAgent: (agent, name) => {
      change.ask({ agentId: agent.id, kind: "rename", name });
    },
  };
  const dialogs = (
    <>
      {creatingFor === undefined ? null : (
        <NewAgentSheet
          executors={store.data.pickerOptions?.executors ?? []}
          mcpServers={store.data.pickerOptions?.mcpServers ?? []}
          onOpenChange={(open) => {
            if (!open) setCreatingFor(undefined);
          }}
          open
          projectId={creatingFor.id}
          projects={store.data.projects}
        />
      )}
      <FlowDialog controls={change} label="Confirm" />
      <Outcome flow={change} />
    </>
  );
  return { actions, dialogs };
};
