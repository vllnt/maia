import { describe, expect, it } from "vitest";

import { GROK_CLI_ACP_ENTRY } from "./grok-cli.js";

describe("the Grok ACP entry", () => {
  it("has grok-cli read its own cached sign-in and steer through its extension", () => {
    expect(GROK_CLI_ACP_ENTRY).toMatchObject({
      authentication: { meta: { headless: true }, methodId: "cached_token" },
      readMode: "unenforced",
      serverArguments: ["agent", "--no-leader", "stdio"],
      steer: { method: "_x.ai/interject" },
    });
  });
});
