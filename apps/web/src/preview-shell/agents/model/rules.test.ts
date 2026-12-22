import { MAX_AGENT_INSTRUCTION_BYTES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { agentsMockOf } from "../../testing/agents";
import {
  DEFAULT_AGENT_NAME,
  PREVIEW_DATA,
  workspaceDataOf,
} from "../../testing/workspace";

import { agentExecutorsOf } from "./executors";
import type { AgentDraft } from "./model";
import {
  draftErrorsOf,
  filterAgents,
  MAX_AGENT_NAME_CHARACTERS,
  scopeCountsOf,
  withAgentList,
  withExecutor,
} from "./rules";

const executors = agentExecutorsOf(PREVIEW_DATA);
const agents = agentsMockOf();
const first = executors[0];
if (first === undefined) throw new Error("The mock offers no executor.");

const draft: AgentDraft = {
  executor: first.id,
  instruction: "Sort the inbox.",
  name: "Inbox sorter",
};

describe("draftErrorsOf", () => {
  it("accepts a named draft with an instruction and a known executor", () => {
    expect(draftErrorsOf(draft, executors)).toEqual({});
  });

  it("names each missing field", () => {
    expect(
      draftErrorsOf(
        { executor: "unknown", instruction: " ", name: "  " },
        executors,
      ),
    ).toEqual({
      executor: "Pick an executor.",
      instruction: "Say what the Agent does.",
      name: "Give the Agent a name.",
    });
  });

  it("holds the protocol limits: 128 characters of name, 16384 bytes of instruction", () => {
    const atLimit = {
      ...draft,
      instruction: "a".repeat(MAX_AGENT_INSTRUCTION_BYTES),
      name: "n".repeat(MAX_AGENT_NAME_CHARACTERS),
    };
    expect(draftErrorsOf(atLimit, executors)).toEqual({});
    const over = draftErrorsOf(
      {
        ...draft,
        // Two bytes each: the limit counts bytes, not characters.
        instruction: "é".repeat(MAX_AGENT_INSTRUCTION_BYTES / 2 + 1),
        name: "n".repeat(MAX_AGENT_NAME_CHARACTERS + 1),
      },
      executors,
    );
    expect(over.name).toBe("Keep the name to 128 characters.");
    expect(over.instruction).toBe(
      "The instruction is 16386 bytes; the limit is 16384.",
    );
  });
});

describe("withExecutor", () => {
  it("keeps the model and effort the new executor offers, else takes its first", () => {
    const next = withExecutor(
      { ...draft, effort: "nope", model: "nope" },
      first,
    );
    expect(next.model).toBe(first.models[0]);
    expect(next.effort).toBe(first.efforts[0]);
  });
});

describe("filterAgents and scopeCountsOf", () => {
  it("lists Workspace Agents first, then Project Agents, and counts each scope", () => {
    const shown = filterAgents(agents, { scope: "all" });
    const kinds = shown.map((agent) => agent.scope.kind);
    expect(kinds.indexOf("project")).toBeGreaterThan(
      kinds.lastIndexOf("workspace"),
    );
    const counts = scopeCountsOf(agents);
    expect(counts.all).toBe(agents.length);
    expect(counts.project + counts.workspace).toBe(agents.length);
  });
});

describe("the default Agent", () => {
  const data = workspaceDataOf("maia-labs");
  if (data === undefined) throw new Error("The mock has no maia-labs.");
  const defaults = [
    data.assistant,
    ...data.projects.flatMap((project) => project.agents ?? []),
  ].filter((agent) => agent?.isDefault === true);

  it("has one name everywhere: the Manager, flagged as default", () => {
    expect(data.assistant?.isDefault).toBe(true);
    expect(defaults.length).toBe(data.projects.length + 1);
    expect(new Set(defaults.map((agent) => agent?.name))).toEqual(
      new Set([DEFAULT_AGENT_NAME]),
    );
    expect(DEFAULT_AGENT_NAME).toBe("Manager");
    expect(agents[0]).toMatchObject({ isDefault: true, name: "Manager" });
  });
});

describe("withAgentList", () => {
  const data = workspaceDataOf("maia-labs");
  if (data === undefined) throw new Error("The mock has no maia-labs.");
  const pantry = data.projects.find(({ id }) => id === "pantry");
  const manager = pantry?.agents?.[0];
  if (manager === undefined) throw new Error("Pantry has no Manager.");
  const agentsOf = (next: typeof data, projectId: string) =>
    next.projects.find(({ id }) => id === projectId)?.agents ?? [];

  it("names each row as the list does, and adds or drops none", () => {
    const listed = [
      ...agents,
      {
        ...agents[0],
        ...manager,
        detail: {
          createdBy: "Maia",
          enabled: true,
          executor: "",
          instruction: "",
          model: "small",
        },
        name: "Lead",
      },
    ];
    const next = withAgentList(data, listed);
    expect(agentsOf(next, "pantry")[0]?.name).toBe("Lead");
    // What the Agent runs on travels with the row, so its chat's picker starts there.
    expect(agentsOf(next, "pantry")[0]?.setup).toEqual({
      executor: "",
      model: "small",
    });
    expect(agentsOf(next, "pantry")).toHaveLength(
      agentsOf(data, "pantry").length,
    );
    expect(next.agents).toHaveLength(data.agents?.length ?? 0);
    const { agents: _none, ...nodeData } = {
      ...data,
      agents: undefined,
      projects: [],
    };
    // Nothing joins or leaves: the listed assistant gains its setup and no more.
    const { assistant: listedAssistant, ...listedRest } = withAgentList(
      nodeData,
      agents,
    );
    const { assistant, ...rest } = nodeData;
    expect(listedRest).toEqual(rest);
    const { setup: _setup, ...assistantRow } = listedAssistant ?? {};
    expect(assistantRow).toEqual(assistant ?? {});
  });
});
