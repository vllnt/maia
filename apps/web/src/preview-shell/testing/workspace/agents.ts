/**
 * Prototype setups of the shell mock's Agents. Executors, models and effort
 * levels come from the shell's picker options, the one list of what an
 * Agent can run on; `createdBy` and `lastRunAt` are fake.
 */

import type { PickerExecutor, PreviewData } from "../..";
import type { AgentDetail, AgentEntry } from "../../agents";
import { agentExecutorsOf } from "../../agents";

import { PREVIEW_DATA } from "./workspace";

/** The time the Agents views read as now, so ages match between server and browser. */
export const AGENTS_NOW = "2026-11-25T22:00:00.000Z";

const ago = (minutes: number) =>
  new Date(Date.parse(AGENTS_NOW) - minutes * 60_000).toISOString();

type Seed = Omit<AgentDetail, "effort" | "executor" | "model"> & {
  /** Which of the picker's executors, by position. */
  readonly on: number;
};

const SEEDS: ReadonlyMap<string, Seed> = new Map<string, Seed>([
  [
    "agent-assistant",
    {
      createdBy: "Maia",
      enabled: true,
      instruction:
        "Answer questions about the Workspace, start Sessions in the right Project and keep the goals up to date.",
      lastRunAt: ago(12),
      on: 0,
    },
  ],
  [
    "agent-budget",
    {
      createdBy: "You",
      enabled: false,
      instruction:
        "Review the budget views each month and flag any category that grew more than a tenth.",
      on: 1,
    },
  ],
  [
    "agent-release",
    {
      createdBy: "You",
      enabled: true,
      instruction:
        "Prepare each release: builds, store text, release notes. Ask before anything is published.",
      lastRunAt: ago(25),
      on: 0,
    },
  ],
  [
    "agent-store-text",
    {
      createdBy: "You",
      enabled: true,
      instruction:
        "Write and translate the store text for every release, in the brand voice.",
      lastRunAt: ago(3 * 60),
      on: 1,
    },
  ],
  [
    "agent-triage",
    {
      createdBy: "You",
      enabled: true,
      instruction:
        "Read new feedback every half hour, answer what you can and turn the rest into goals.",
      lastRunAt: ago(8),
      on: 2,
    },
  ],
]);

const FALLBACK: Seed = {
  createdBy: "You",
  enabled: true,
  instruction: "Help with the Project's work.",
  on: 0,
};

const detailOf = (
  seed: Seed,
  executors: readonly PickerExecutor[],
): AgentDetail => {
  const { on, ...detail } = seed;
  const executor = executors[on] ?? executors[0];
  return {
    ...detail,
    effort: executor?.efforts.at(Math.min(1, executor.efforts.length - 1)),
    executor: executor?.id ?? "",
    model: executor?.models[0],
  };
};

/** The shell mock's Agents, the Assistant first, each with its setup. */
export const agentEntriesOf = (data: PreviewData): readonly AgentEntry[] => {
  const executors = agentExecutorsOf(data);
  return [
    ...(data.assistant === undefined ? [] : [data.assistant]),
    ...(data.agents ?? []),
  ].map((agent) => ({
    ...agent,
    detail: detailOf(SEEDS.get(agent.id) ?? FALLBACK, executors),
  }));
};

/** The preview's Agents, built on first use so the shell's mock has loaded. */
export const agentsMockOf = () => agentEntriesOf(PREVIEW_DATA);
