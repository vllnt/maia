/**
 * TEST INFRASTRUCTURE. The seed's records besides Projects and Sessions:
 * Agents, Routines, goals and containers, each made through the SDK as a
 * person makes it, a preview before each confirmed change.
 */
import { EXECUTOR_IDS, type LocalNodeClient } from "@maiaos/sdk";

import { CONTAINERS, GOALS } from "../flows/fixture.ts";

import {
  inOrder,
  options,
  previewThenConfirm,
  type SeedContext,
} from "./seed-steps.ts";

/** An Agent of the seed: its instruction, the key of its requests and its name. */
export type AgentInput = {
  readonly instruction: string;
  readonly key: string;
  readonly name: string;
};

/** Creates an Agent in a Project on the stand-in Codex's executor. */
export const createAgent = async (
  { client, projectId }: SeedContext & { readonly projectId: string },
  { instruction, key, name }: AgentInput,
) => {
  const input = {
    change: {
      kind: "create",
      projectId,
      spec: {
        accountableActorId: "actor_local_user",
        harness: EXECUTOR_IDS.codex,
        instruction,
        name,
        placement: "local",
      },
    },
    commandId: `command_web_agent_${key}`,
  } as const;
  const { agent } = await previewThenConfirm({
    confirm: (change, request) => client.confirmAgentChange(change, request),
    input,
    name: `agent_${key}`,
    preview: (change, request) => client.previewAgentChange(change, request),
  });
  return agent.id;
};

type RoutineInput = Omit<
  Parameters<LocalNodeClient["previewRoutineCreate"]>[0],
  "commandId"
>;

/** Creates a Routine. */
export const createRoutine = async (
  { client }: SeedContext,
  key: string,
  routine: RoutineInput,
) => {
  const created = await previewThenConfirm({
    confirm: (input, request) => client.confirmRoutineCreate(input, request),
    input: { ...routine, commandId: `command_web_routine_${key}` },
    name: `routine_${key}`,
    preview: (input, request) => client.previewRoutineCreate(input, request),
  });
  return created.routine;
};

/** A Routine at the revision a change compares against. */
type RoutineAt = { readonly id: string; readonly revision: string };

const transitionOf = (
  verb: string,
  { id, revision }: RoutineAt,
  key: string,
) => ({
  commandId: `command_web_routine_${verb}_${key}`,
  expectedRevision: revision,
  routineId: id,
});

/** Runs a Routine once now: the run starts a Session on its executor. */
export const runRoutine = async (
  { client }: SeedContext,
  routine: RoutineAt,
  key: string,
) =>
  previewThenConfirm({
    confirm: (input, request) => client.confirmRoutineRun(input, request),
    input: transitionOf("run", routine, key),
    name: `routine_run_${key}`,
    preview: (input, request) => client.previewRoutineRun(input, request),
  });

/** Disables a Routine for good. */
export const disableRoutine = async (
  { client }: SeedContext,
  routine: RoutineAt,
  key: string,
) =>
  previewThenConfirm({
    confirm: (input, request) => client.confirmRoutineDisable(input, request),
    input: transitionOf("disable", routine, key),
    name: `routine_disable_${key}`,
    preview: (input, request) => client.previewRoutineDisable(input, request),
  });

/** A goal on a Workspace's board: a task under `goals`, as the shell adds one. */
export const createGoal = async (
  { client, workspaceId }: SeedContext & { readonly workspaceId: string },
  key: string,
  text: string,
) => {
  const { task } = await client.createBoardTask(
    { commandId: `command_web_goal_${key}`, path: "goals", text, workspaceId },
    options(`goal_${key}`),
  );
  return task;
};

/** A task at the revision a change compares against, and the key that names its requests. */
type TaskAt = {
  readonly id: string;
  readonly key: string;
  readonly revision: string;
};

/** Claims a goal as the local person: the shell shows it as started. */
const claimGoal = async (
  { client }: SeedContext,
  { id, key, revision }: TaskAt,
) =>
  client.claimBoardTask(
    {
      commandId: `command_web_goal_claim_${key}`,
      expectedRevision: revision,
      taskId: id,
    },
    options(`goal_claim_${key}`),
  );

/** Claims a goal, then completes it with a result. */
const completeGoal = async (context: SeedContext, task: TaskAt) => {
  const claimed = await claimGoal(context, task);
  await context.client.completeBoardTask(
    {
      claimToken: claimed.claimToken,
      commandId: `command_web_goal_complete_${task.key}`,
      expectedRevision: claimed.task.revision,
      result: "The notes are in the changelog.",
      taskId: task.id,
    },
    options(`goal_complete_${task.key}`),
  );
};

/**
 * The Web Project's board: one goal open, one assigned to an Agent, one
 * started (claimed) and one done (claimed, then completed).
 */
export const seedGoals = async (
  context: SeedContext & { readonly workspaceId: string },
  assignee: string,
) => {
  const keys = ["open", "assigned", "started", "done"] as const;
  const [open, assigned, started, done] = await inOrder(keys, (key) =>
    createGoal(context, key, GOALS[key]),
  );
  if (!open || !assigned || !started || !done)
    throw new Error("A goal was not created.");
  await context.client.assignBoardTask(
    {
      assignee,
      commandId: "command_web_goal_assign",
      expectedRevision: assigned.revision,
      taskId: assigned.id,
    },
    options("goal_assign"),
  );
  await claimGoal(context, { ...started, key: "started" });
  await completeGoal(context, { ...done, key: "done" });
  return {
    assigned: assigned.id,
    done: done.id,
    open: open.id,
    started: started.id,
  };
};

/** The container each Project sits in (`container.index.list`): the Node makes one per registered Project. */
export const homesOf = async <TKey extends string>(
  { client }: SeedContext,
  projects: Readonly<Record<TKey, string>>,
): Promise<Readonly<Record<TKey, string>>> => {
  const { items } = await client.listContainerIndex(
    { limit: 100 },
    options("homes"),
  );
  const homeOf = (projectId: string) => {
    const entry = items.find(({ projects: listed }) =>
      listed.some(({ id }) => id === projectId),
    );
    if (entry === undefined)
      throw new Error(`Project ${projectId} sits in no container.`);
    return entry.container.id;
  };
  return Object.fromEntries(
    Object.entries<string>(projects).map(([key, id]) => [key, homeOf(id)]),
  ) as Record<TKey, string>;
};

/** Creates a container: what the shell calls a Workspace. */
const createContainer = async (
  { client }: SeedContext,
  key: string,
  name: string,
) => {
  const { container } = await previewThenConfirm({
    confirm: (input, request) => client.confirmContainerCreate(input, request),
    input: { commandId: `command_web_container_${key}`, name },
    name: `container_${key}`,
    preview: (input, request) => client.previewContainerCreate(input, request),
  });
  return container;
};

/** The containers, and a Project made by name alone inside `team`. */
export const seedContainers = async (context: SeedContext) => {
  const team = await createContainer(context, "team", CONTAINERS.team.name);
  const long = await createContainer(context, "long", CONTAINERS.long.name);
  const { client } = context;
  const { project } = await previewThenConfirm({
    confirm: (input, request) => client.confirmProjectCreate(input, request),
    input: {
      commandId: "command_web_container_project",
      containerId: team.id,
      expectedContainerRevision: team.revision,
      name: CONTAINERS.team.project,
    },
    name: "container_project",
    preview: (input, request) => client.previewProjectCreate(input, request),
  });
  return { long: long.id, team: team.id, teamProject: project.id };
};
