import { describe, expect, it } from "vitest";

import { codexInstructions, codexWorkerArguments } from "./session-launch.js";

const sandbox = { denials: [], reads: [] };
const grants = {
  cacheDirectory: "/state/cache",
  gitConfigFile: "/state/gitconfig",
  platform: "darwin",
} as const;
const developerInstructions = (argv: readonly string[]) =>
  argv.filter((value) => value.startsWith("developer_instructions="));

describe("Codex worker instructions", () => {
  it("joins the injected Skill's instructions, the Project's and the Agent's in that order, and omits absent ones", () => {
    expect(codexInstructions(["Skill.", "Project.", "Agent."])).toEqual({
      instructions: "Skill.\n\nProject.\n\nAgent.",
    });
    expect(codexInstructions([undefined, "Project.", undefined])).toEqual({
      instructions: "Project.",
    });
    expect(codexInstructions(["Skill.", "Agent."])).toEqual({
      instructions: "Skill.\n\nAgent.",
    });
    expect(codexInstructions([undefined, "Agent."])).toEqual({
      instructions: "Agent.",
    });
    expect(codexInstructions([undefined, undefined])).toEqual({});
  });

  it("gives a reading and a coding worker its instructions as developer instructions", () => {
    const instructions = "Review pull requests.";
    const expected = [`developer_instructions=${JSON.stringify(instructions)}`];
    expect(
      developerInstructions(
        codexWorkerArguments([], { access: "read", instructions, sandbox }),
      ),
    ).toEqual(expected);
    expect(
      developerInstructions(
        codexWorkerArguments([], {
          access: "write",
          asks: false,
          grants,
          instructions,
          sandbox,
        }),
      ),
    ).toEqual(expected);
    expect(
      developerInstructions(
        codexWorkerArguments([], { access: "read", sandbox }),
      ),
    ).toEqual([]);
  });
});
