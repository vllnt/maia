import { describe, expect, it } from "vitest";

import { ACP_ENTRIES, GROK_CLI_ACP_ENTRY } from "./acp.js";

/** Flags that would let an ACP CLI approve its own permission requests. */
const SELF_APPROVING_FLAGS: ReadonlySet<string> = new Set([
  "--always-approve",
  "--yolo",
]);

describe("the ACP registry", () => {
  it("starts no entry with a flag that approves its own permission requests", () => {
    expect(
      ACP_ENTRIES.flatMap((entry) =>
        entry.serverArguments.filter((argument) =>
          SELF_APPROVING_FLAGS.has(argument),
        ),
      ),
    ).toEqual([]);
  });

  it("gives each entry its own executor id, owner kind and command", () => {
    const distinct = (key: "command" | "id" | "ownerKind") =>
      new Set(ACP_ENTRIES.map((entry) => entry[key])).size;
    expect([
      distinct("command"),
      distinct("id"),
      distinct("ownerKind"),
    ]).toEqual([ACP_ENTRIES.length, ACP_ENTRIES.length, ACP_ENTRIES.length]);
  });

  it("has grok-cli read its own cached sign-in and steer through its extension", () => {
    expect(GROK_CLI_ACP_ENTRY).toMatchObject({
      authentication: { meta: { headless: true }, methodId: "cached_token" },
      readMode: "unenforced",
      serverArguments: ["agent", "--no-leader", "stdio"],
      steer: { method: "_x.ai/interject" },
    });
  });
});
