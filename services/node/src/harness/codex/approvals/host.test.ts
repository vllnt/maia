import { describe, expect, it } from "vitest";

import {
  CodexFileChanges,
  codexHostApprovalAsk,
  codexHostApprovalResult,
} from "./host.js";

const base = {
  executor: "codex-cli" as const,
  sessionId: "session_host",
  turnId: "turn_host",
  workspaceId: "workspace_host",
};

const announced = () => {
  const files = new CodexFileChanges();
  files.observe("item/started", {
    item: {
      changes: [
        {
          diff: "@@ -1 +1 @@\n-old\n+new\n",
          kind: { type: "update" },
          path: "/work/a.txt",
        },
      ],
      id: "call_patch",
      type: "fileChange",
    },
  });
  return files;
};

describe("a host-authority Session's approval requests", () => {
  it("shows a command with its folder and reason", () => {
    expect(
      codexHostApprovalAsk(
        "item/commandExecution/requestApproval",
        {
          command: "node --version",
          cwd: "/work",
          itemId: "call_1",
          reason: "Runs outside the sandbox.",
        },
        { base, files: new CodexFileChanges() },
      ),
    ).toEqual({
      ...base,
      forSessionOffered: false,
      kind: "command",
      reason: "Runs outside the sandbox.",
      subject: { command: "node --version", kind: "command" },
      summary: "node --version\n(in /work)",
    });
  });

  it("shows a patch the turn announced, with its line counts and digest", () => {
    const ask = codexHostApprovalAsk(
      "item/fileChange/requestApproval",
      { grantRoot: "/outside", itemId: "call_patch" },
      { base, files: announced() },
    );
    expect(ask).toMatchObject({
      forSessionOffered: false,
      kind: "file_change",
      subject: { kind: "file_change", paths: ["/work/a.txt", "/outside"] },
    });
    expect(ask?.summary).toMatch(
      /^update \/work\/a\.txt \(\+1 -1\)\npatch sha256:[\da-f]{64}\nwrite access to \/outside$/u,
    );
  });

  it("asks nothing about a patch it never saw, or a command without its text", () => {
    const files = new CodexFileChanges();
    expect(
      codexHostApprovalAsk(
        "item/fileChange/requestApproval",
        { itemId: "call_unseen" },
        { base, files },
      ),
    ).toBeUndefined();
    expect(
      codexHostApprovalAsk(
        "item/commandExecution/requestApproval",
        { itemId: "call_1" },
        { base, files },
      ),
    ).toBeUndefined();
  });

  it("gives Codex a one-request answer for each decision a person can make", () => {
    expect(
      [
        { decision: "approve", forSession: false } as const,
        { decision: "approve", forSession: true } as const,
        { decision: "deny", reason: "No." } as const,
        undefined,
      ].map((outcome) => codexHostApprovalResult(outcome)),
    ).toEqual([
      { decision: "accept" },
      { decision: "accept" },
      { decision: "decline" },
      { decision: "decline" },
    ]);
  });
});
