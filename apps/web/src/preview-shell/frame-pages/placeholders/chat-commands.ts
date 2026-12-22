"use client";

import type { PreviewData } from "../..";
import type { CommandName, PanelTab } from "../../conversation";
import { prefillNewSessionDraft } from "../../conversation";
import { useDock } from "../../dock";
import {
  agentsOf,
  dockProjectIdOf,
  pathOf,
  projectPanelHrefOf,
  type Route,
  shownSessionIdOf,
  usePreviewStore,
} from "../../frame";
import { newGoalOf, previewGoalLinksOf, useGoalBoard } from "../../goals";
import { rosterOf } from "../../people";

/**
 * What one "/" command does in a chat: add a task through the Tasks board
 * and open that board, open the shown Session's goal sheet with the text,
 * open the page that does the work (with the text as its draft when it
 * takes one), or open a panel tab. The transcript gets no line of the
 * browser's own: the page that acts shows the Node's answer.
 */
export type CommandStep =
  | {
      readonly draft?: { readonly projectId: string; readonly text: string };
      readonly href: string;
      readonly kind: "open";
    }
  | {
      readonly href: string;
      readonly kind: "add-task";
      readonly projectId: string;
      readonly text: string;
    }
  | { readonly kind: "goal"; readonly text: string }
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

/** A task lives on a Project's board: without a Project, the Tasks page picks one. */
const taskStepOf = ({ projectId, text, workspaceId }: CommandInput) => {
  const href = previewGoalLinksOf(workspaceId).goals(projectId);
  return projectId === undefined
    ? { href, kind: "open" as const }
    : { href, kind: "add-task" as const, projectId, text };
};

/** The Project's New Session with the prompt as its draft, or the Workspace's. */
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
  Record<Exclude<CommandName, "goal">, (input: CommandInput) => CommandStep>
> = {
  agent: agentPageOf,
  new: newStepOf,
  routine: routinePageOf,
  sessions: () => HOME,
  settings: () => SETTINGS,
  task: taskStepOf,
};

/**
 * The step a command takes from this chat's route; a route outside a
 * Workspace opens the panel tab. `/goal` edits the shown Session's goal
 * and never files a board task.
 */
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
  if (name === "goal") return { kind: "goal", text };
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
    push(href);
  };
};

/** Adds a `/task` to its Project's board, as the Tasks page's New task line does. */
const addTask = (
  board: ReturnType<typeof useGoalBoard>,
  workspaceId: string,
  step: Extract<CommandStep, { readonly kind: "add-task" }>,
) => {
  const goal = newGoalOf({
    actorId: rosterOf(workspaceId).viewerId,
    id: `${step.projectId}-${String(board.state.goals.length + 1)}`,
    now: board.state.now,
    projectId: step.projectId,
    text: step.text,
  });
  if (goal !== undefined) board.change({ goal, kind: "add" });
};

/**
 * The chat's "/" commands and panel tabs: `/task` adds through the Tasks
 * board (`board.task.create`, which needs no confirmation), `/goal` hands
 * its text to `editGoal` (the Session's goal sheet, which saves through
 * `goal.set` or `goal.update`), and the rest open the page or tab that
 * does it. `push` is the chat's navigation.
 */
export const useChatCommands = (
  route: Route,
  push: (href: string) => void,
  editGoal: (text: string) => void,
) => {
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
    if (step.kind === "goal") {
      editGoal(step.text);
      return;
    }
    if (step.kind === "add-task") addTask(board, workspaceId, step);
    if (step.kind === "open" && step.draft !== undefined)
      prefillNewSessionDraft(drafts, step.draft.projectId, step.draft.text);
    push(step.href);
  };
  return { onCommand, onOpenPanel };
};
