import { describe, expect, it } from "vitest";

import { agentExecutorsOf } from "../../agents";

import { agentsMockOf } from "./agents";
import { PREVIEW_DATA } from "./workspace";

describe("agentsMockOf", () => {
  const agents = agentsMockOf();
  const executors = agentExecutorsOf(PREVIEW_DATA);

  it("gives every shell Agent, the Manager first, a setup the picker offers", () => {
    expect(agents[0]?.id).toBe(PREVIEW_DATA.assistant?.id);
    expect(agents).toHaveLength(
      (PREVIEW_DATA.agents?.length ?? 0) +
        (PREVIEW_DATA.assistant === undefined ? 0 : 1),
    );
    const offTheMenu = agents.filter((agent) => {
      const executor = executors.find(({ id }) => id === agent.detail.executor);
      return (
        executor === undefined ||
        (agent.detail.model !== undefined &&
          !executor.models.includes(agent.detail.model)) ||
        (agent.detail.effort !== undefined &&
          !executor.efforts.includes(agent.detail.effort))
      );
    });
    expect(offTheMenu.map(({ id }) => id)).toEqual([]);
  });

  it("keeps unique ids and an instruction on every Agent", () => {
    expect(new Set(agents.map(({ id }) => id)).size).toBe(agents.length);
    expect(
      agents.filter(({ detail }) => detail.instruction.trim() === ""),
    ).toEqual([]);
  });
});
