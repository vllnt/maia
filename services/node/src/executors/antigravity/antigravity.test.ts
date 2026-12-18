import { describe, expect, it } from "vitest";

import { ANTIGRAVITY_ACP_ENTRY } from "./antigravity.js";

describe("the Antigravity ACP entry", () => {
  it("pins antigravity official argv, config option ids, and gated OS read-only plan mode (B4, F1)", () => {
    expect(ANTIGRAVITY_ACP_ENTRY).toMatchObject({
      command: "agy",
      configOptions: {
        effortId: "thought_level",
        modeId: "mode",
        modelId: "model",
      },
      darwinTeamId: "EQHXZ8M8AV",
      ownerKind: "antigravity-session",
      readMode: { enforcedPlatforms: ["darwin"], modeId: "plan" },
      resume: true,
      serverArguments: [
        "acp",
        "--stdio",
        "--include-default-customizations=false",
      ],
    });
    expect(ANTIGRAVITY_ACP_ENTRY.signInStep).toContain("agy acp --login");
  });
});
