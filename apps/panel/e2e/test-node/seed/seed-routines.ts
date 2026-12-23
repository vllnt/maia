import { type LocalNodeClient, MAX_AGENT_PAGE_SIZE } from "@maiaos/sdk";

import type { AreaSeed } from "./areas.js";
import { SEEDED } from "./seed.js";

/** The Routines this area seeds besides the base seed's active one. */
export const ROUTINES_SEEDED = {
  agentOwned: "Agent check-in",
  paused: "Yearly digest",
} as const;

type RoutineChange = Parameters<LocalNodeClient["previewRoutineCreate"]>[0];

const create = async (
  client: LocalNodeClient,
  key: string,
  routine: RoutineChange,
) => {
  const preview = await client.previewRoutineCreate(routine, {
    messageId: `request_panel_${key}_preview`,
  });
  await client.confirmRoutineCreate(
    { ...routine, inputDigest: preview.inputDigest, proof: preview.proof },
    { messageId: `request_panel_${key}_confirm` },
  );
};

/** The identifier of the Agent the base seed created in the Project. */
const seededAgentId = async (client: LocalNodeClient, projectId: string) => {
  const { items } = await client.listAgents(
    { limit: MAX_AGENT_PAGE_SIZE, projectId },
    { messageId: "request_panel_routine_agents" },
  );
  const agent = items.find(({ spec }) => spec.name === SEEDED.agent);
  if (agent === undefined) throw new Error("The seeded Agent is missing.");
  return agent.id;
};

/**
 * The Routines and runs area's seed: it runs after the base seed. It adds two
 * paused cron Routines that fire once a year, so the specs can resume them:
 * one runs an executor, and one belongs to the seeded Agent and starts a new
 * Session per run. A Routine that continues the Agent's home Session needs a
 * live Session, which the test Node cannot start, so a spec for that target
 * overrides the Routine list at the relay.
 */
export const seed: AreaSeed = async ({ client, projectId }) => {
  await create(client, "routine_paused", {
    commandId: "command_panel_routine_paused",
    name: ROUTINES_SEEDED.paused,
    paused: true,
    schedule: { expression: "0 6 1 1 *", timezone: "UTC" },
    template: {
      executor: "codex-cli",
      projectId,
      prompt: "Summarize the year of merged changes.",
    },
  });
  await create(client, "routine_agent_owned", {
    commandId: "command_panel_routine_agent_owned",
    name: ROUTINES_SEEDED.agentOwned,
    paused: true,
    schedule: { expression: "0 6 1 1 *", timezone: "UTC" },
    template: {
      agentId: await seededAgentId(client, projectId),
      mode: "new",
      projectId,
      prompt: "Check in on the open pull requests.",
    },
  });
};
