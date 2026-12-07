import { describe, expect, it } from "vitest";

import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "./request-digest.js";

/** Receipts store these digests, so a replayed command must hash to the same value across releases. */
describe("Session request digests", () => {
  const create = {
    commandId: "command_create",
    expectedRevision: "0" as const,
    workspaceId: "workspace_1",
  };
  const start = {
    commandId: "command_start",
    expectedRevision: "3",
    sessionId: "session_1",
  };

  it("binds a creation to its Pi, executor-kind or account selection", () => {
    expect(sessionCreateRequestDigest(create)).toBe(
      "699768a7aa4da52d7389c6d07b403ec4c69ab0284ded2c351f3a155cb98affcf",
    );
    expect(
      sessionCreateRequestDigest({ ...create, executor: "codex-cli" }),
    ).toBe("f67c47b9ddb44066b3388ca7aa2d65fb820c272191a907c798e9782621137a0d");
    expect(
      sessionCreateRequestDigest({ ...create, connectionId: "connection_1" }),
    ).toBe("d59b9a510b5c4e428504e4def00d437012daf9d98d8e9baf329937425ad18a62");
  });

  it("binds an effort when present and leaves earlier digests alone", () => {
    const executor = { ...create, executor: "codex-cli" } as const;
    expect(sessionCreateRequestDigest(executor)).toBe(
      "f67c47b9ddb44066b3388ca7aa2d65fb820c272191a907c798e9782621137a0d",
    );
    const high = sessionCreateRequestDigest({ ...executor, effort: "high" });
    expect(high).not.toBe(sessionCreateRequestDigest(executor));
    expect(high).not.toBe(
      sessionCreateRequestDigest({ ...executor, effort: "max" }),
    );
  });

  it("binds the selected tool groups and MCP servers, including an explicit empty set", () => {
    const selections = [
      {},
      { tools: [] },
      { tools: ["board"] },
      { tools: ["mailbox"] },
      { mcpServers: [] },
      { mcpServers: ["echo"] },
      { mcpServers: ["docs"] },
      { mcpServers: ["echo"], tools: ["board"] },
    ] as const;
    const digests = selections.map((selection) =>
      sessionCreateRequestDigest({ ...create, ...selection }),
    );
    expect(new Set(digests).size).toBe(selections.length);
  });

  it("binds a coding Session creation to its base ref", () => {
    const coding = sessionCreateRequestDigest({
      ...create,
      executor: "codex-cli",
      worktree: { baseRef: "main" },
    });
    expect(coding).not.toBe(
      sessionCreateRequestDigest({ ...create, executor: "codex-cli" }),
    );
    expect(coding).not.toBe(
      sessionCreateRequestDigest({
        ...create,
        executor: "codex-cli",
        worktree: { baseRef: "release" },
      }),
    );
  });

  it("binds a requested worktree branch when present and leaves a coding digest without one alone", () => {
    const coding = {
      ...create,
      executor: "codex-cli",
      worktree: { baseRef: "main" },
    } as const;
    expect(sessionCreateRequestDigest(coding)).toBe(
      "fb9890032e2937ba54a3b4479b294d8b0e87bc3736b95534b34fc1b655e3dfca",
    );
    const named = sessionCreateRequestDigest({
      ...coding,
      worktree: { baseRef: "main", branch: "maia/df-d-kpi" },
    });
    expect(named).not.toBe(sessionCreateRequestDigest(coding));
    expect(named).not.toBe(
      sessionCreateRequestDigest({
        ...coding,
        worktree: { baseRef: "main", branch: "maia/df-d-other" },
      }),
    );
  });

  it("binds a first goal by its text and lines, whatever order their keys came in", () => {
    const goal = sessionCreateRequestDigest({
      ...create,
      goal: { dod: [{ run: "pnpm test", text: "Tests pass." }], text: "Ship." },
    });
    expect(goal).not.toBe(sessionCreateRequestDigest(create));
    // The same goal with its keys in the other order, as another client may send it.
    const line: { run?: string; text: string } = { text: "Tests pass." };
    line.run = "pnpm test";
    const reordered: { dod?: (typeof line)[]; text: string } = {
      text: "Ship.",
    };
    reordered.dod = [line];
    expect(Object.keys(reordered)).toEqual(["text", "dod"]);
    expect(sessionCreateRequestDigest({ ...create, goal: reordered })).toBe(
      goal,
    );
    expect(
      sessionCreateRequestDigest({
        ...create,
        goal: {
          dod: [{ run: "pnpm lint", text: "Tests pass." }],
          text: "Ship.",
        },
      }),
    ).not.toBe(goal);
  });

  it("binds start, stop, resume and archive to their method", () => {
    expect(sessionStartRequestDigest(start)).toBe(
      "1c7d65e6ab7a51700b75c7fca5780c82b7aed89411cf2313c9110ad68f4178c2",
    );
    expect(sessionLifecycleRequestDigest("session.stop", start)).toBe(
      "e234f16ca1667326eb214802ae417219876de89b5248d89a74c41cc2212c4d89",
    );
    expect(sessionLifecycleRequestDigest("session.resume", start)).toBe(
      "70daa82d48f06954b9301faf26f0e58c3a9d8061324e3a582c2dce2f970e1742",
    );
    expect(sessionLifecycleRequestDigest("session.archive", start)).not.toBe(
      sessionLifecycleRequestDigest("session.stop", start),
    );
  });
});
