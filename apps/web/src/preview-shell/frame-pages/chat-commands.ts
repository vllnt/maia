"use client";

import type { CommandName, PanelTab } from "../conversation";
import { prefillNewSessionDraft } from "../conversation";
import { useDock } from "../dock";
import {
  agentsOf,
  dockProjectIdOf,
  pathOf,
  projectPanelHrefOf,
  type Route,
  shownSessionIdOf,
  usePreviewStore,
} from "../frame";
import { newGoalOf, previewGoalLinksOf, useGoalBoard } from "../goals";
import { rosterOf } from "../people";

import type { PreviewData } from "..";

/**
 * What one "/" command does in a chat: add a goal through the Goals board
 * and open that board, open the page that does the work (with the text as
 * its draft when it takes one), or open a panel tab. The transcript gets
 * no line of the browser's own: the page that acts shows the Node's answer.
 */
export type CommandStep =
  | {
      readonly draft?: { readonly projectId: string; readonly text: string };
      readonly href: string;
      readonly kind: "open";
    }
  | {
      readonly href: string;
      readonly kind: "add-goal";
      readonly projectId: string;
      readonly text: string;
    }
  | { readonly kind: "panel"; readonly tab: PanelTab };

const sameName = (name: string, typed: string) =>
  name.localeCompare(typed, undefined, { sensitivity: "base" }) === 0;

/** What a command reads to pick its step: the frame's data, the chat's Workspace and Project, and the text after the name. */
type CommandInput = {
  readonly data: PreviewData;
  readonly projectId?: string;
  readonly text: string;
  readonly workspaceId: string;
};

const HOME: CommandStep = { kind: "panel", tab: "home" };
const AUTOMATION: CommandStep = { kind: "panel", tab: "automation" };
const SETTINGS: CommandStep = { kind: "panel", tab: "settings" };

/** Automation, which lists a Project's Agents and Routines; without a Project, the Workspace's own list. */
const automationOf = (
  { projectId, workspaceId }: CommandInput,
  list: "agents" | "routines",
): CommandStep =>
  projectId === undefined
    ? { href: pathOf({ kind: list, workspaceId }), kind: "open" }
    : AUTOMATION;

/** The page of the Agent the text names, or the list that creates new ones. */
const agentPageOf = (input: CommandInput) => {
  const { data, text, workspaceId } = input;
  const agent = agentsOf(data).find((row) => sameName(row.name, text));
  return agent === undefined
    ? automationOf(input, "agents")
    : {
        href: pathOf({ agentId: agent.id, kind: "agent", workspaceId }),
        kind: "open" as const,
      };
};

/** The page of the Routine the text names, or the list that creates new ones. */
const routinePageOf = (input: CommandInput) => {
  const { data, text, workspaceId } = input;
  const routine = (data.routines ?? []).find((row) => sameName(row.name, text));
  return routine === undefined
    ? automationOf(input, "routines")
    : {
        href: pathOf({ kind: "routine", routineId: routine.id, workspaceId }),
        kind: "open" as const,
      };
};

/** A goal lives on a Project's board: without a Project, the Goals page picks one. */
const goalStepOf = ({ projectId, text, workspaceId }: CommandInput) => {
  const href = previewGoalLinksOf(workspaceId).goals(projectId);
  return projectId === undefined
    ? { href, kind: "open" as const }
    : { href, kind: "add-goal" as const, projectId, text };
};

/** The Project's New Session with the task as its draft, or the Workspace's. */
const newStepOf = ({ projectId, text, workspaceId }: CommandInput) =>
  projectId === undefined
    ? {
        href: pathOf({ kind: "new-loose", workspaceId }),
        kind: "open" as const,
      }
    : {
        ...(text === "" ? {} : { draft: { projectId, text } }),
        href: pathOf({ kind: "new-session", projectId, workspaceId }),
        kind: "open" as const,
      };

const STEPS: Readonly<
  Record<CommandName, (input: CommandInput) => CommandStep>
> = {
  agent: agentPageOf,
  goal: goalStepOf,
  new: newStepOf,
  routine: routinePageOf,
  sessions: () => HOME,
  settings: () => SETTINGS,
};

/** The step a command takes from this chat's route; a route outside a Workspace opens the panel tab. */
export const commandStepOf = ({
  data,
  name,
  route,
  text,
}: {
  readonly data: PreviewData;
  readonly name: CommandName;
  readonly route: Route;
  readonly text: string;
}): CommandStep => {
  if (!("workspaceId" in route)) return name === "settings" ? SETTINGS : HOME;
  const projectId = dockProjectIdOf(data, route);
  return STEPS[name]({
    data,
    ...(projectId === undefined ? {} : { projectId }),
    text,
    workspaceId: route.workspaceId,
  });
};

/**
 * Where a panel tab opens when this page's panel does not hold it: a
 * Session's page shows the Session's tabs, so the tab opens on its
 * Project's page; without a Project, Home is the Workspace's home and
 * Settings the settings page. None where the page's own panel holds it.
 */
export const panelHrefOf = (
  data: PreviewData,
  route: Route,
  tab: PanelTab,
): string | undefined => {
  if (!("workspaceId" in route)) return undefined;
  const projectId = dockProjectIdOf(data, route);
  const { workspaceId } = route;
  if (projectId === undefined)
    return tab === "settings"
      ? pathOf({ kind: "settings" })
      : pathOf({ kind: "workspace", workspaceId });
  return shownSessionIdOf(route) === undefined
    ? undefined
    : projectPanelHrefOf(workspaceId, projectId, tab);
};

/** Opens a panel tab: in this page's panel, else on the page whose panel holds it. */
const useOpenPanel = (route: Route, push: (href: string) => void) => {
  const { data } = usePreviewStore();
  const dock = useDock();
  return (tab: PanelTab) => {
    const href = panelHrefOf(data, route, tab);
    if (href === undefined) {
      dock.open(tab);
      return;
    }
    // The Project's page shows the tab with its panel open (on a phone, the sheet).
    if (dockProjectIdOf(data, route) !== undefined) dock.revealNext();
    push(href);
  };
};

/**
 * The chat's "/" commands and panel tabs: each command adds through the
 * Goals board (`board.task.create`, which needs no confirmation) or opens
 * the page or tab that does it. `push` is the chat's navigation.
 */
export const useChatCommands = (route: Route, push: (href: string) => void) => {
  const { data, drafts } = usePreviewStore();
  const workspaceId = "workspaceId" in route ? route.workspaceId : "";
  const board = useGoalBoard(workspaceId);
  const onOpenPanel = useOpenPanel(route, push);
  const onCommand = (name: CommandName, text: string) => {
    const step = commandStepOf({ data, name, route, text });
    if (step.kind === "panel") {
      onOpenPanel(step.tab);
      return;
    }
    if (step.kind === "add-goal") {
      const goal = newGoalOf({
        actorId: rosterOf(workspaceId).viewerId,
        id: `${step.projectId}-${String(board.state.goals.length + 1)}`,
        now: board.state.now,
        projectId: step.projectId,
        text: step.text,
      });
      if (goal !== undefined) board.change({ goal, kind: "add" });
    }
    if (step.kind === "open" && step.draft !== undefined)
      prefillNewSessionDraft(drafts, step.draft.projectId, step.draft.text);
    push(step.href);
  };
  return { onCommand, onOpenPanel };
};
