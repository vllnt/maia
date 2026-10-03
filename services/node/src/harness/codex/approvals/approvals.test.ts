import { describe, expect, it } from "vitest";

import {
  codexApprovalAsk,
  codexApprovalResult,
  CodexFileChanges,
} from "./approvals.js";

const base = {
  executor: "codex-cli",
  sessionId: "session_01",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const ids = { itemId: "call_1", startedAtMs: 1, threadId: "t", turnId: "n" };

describe("Codex approval requests", () => {
  it("declines what no person could read: no command, an unseen patch, secret or batched questions", () => {
    const files = new CodexFileChanges();
    const context = { base, files };
    expect(
      codexApprovalAsk(
        "item/commandExecution/requestApproval",
        { ...ids, command: "" },
        context,
      ),
    ).toBeUndefined();
    expect(
      codexApprovalAsk("item/fileChange/requestApproval", ids, context),
    ).toBeUndefined();
    const question = { header: "H", id: "q", question: "Q?" };
    expect(
      codexApprovalAsk(
        "item/tool/requestUserInput",
        { ...ids, questions: [question, { ...question, id: "q2" }] },
        context,
      ),
    ).toBeUndefined();
    expect(
      codexApprovalAsk(
        "item/tool/requestUserInput",
        { ...ids, questions: [{ ...question, isSecret: true }] },
        context,
      ),
    ).toBeUndefined();
  });

  it("counts an update's diff lines and binds the patch by digest", () => {
    const files = new CodexFileChanges();
    files.observe("item/started", {
      item: {
        changes: [
          {
            diff: "--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-old\n+new\n+more\n",
            kind: { type: "update" },
            path: "x",
          },
          { diff: "gone\n", kind: { type: "delete" }, path: "y" },
        ],
        id: "call_1",
        type: "fileChange",
      },
    });
    const ask = codexApprovalAsk("item/fileChange/requestApproval", ids, {
      base,
      files,
    });
    expect(ask?.summary.split("\n").slice(0, 2)).toEqual([
      "update x (+2 -1)",
      "delete y (+0 -1)",
    ]);
    files.clear();
    expect(
      codexApprovalAsk("item/fileChange/requestApproval", ids, { base, files }),
    ).toBeUndefined();
  });

  it("answers the app-server: only a person's yes accepts", () => {
    const command = "item/commandExecution/requestApproval";
    expect(codexApprovalResult(command, {})).toEqual({
      decision: "decline",
    });
    expect(
      codexApprovalResult(command, {}, { decision: "deny", reason: "no" }),
    ).toEqual({ decision: "decline" });
    expect(
      codexApprovalResult(command, {}, { answer: "yes", decision: "answer" }),
    ).toEqual({ decision: "decline" });
    expect(
      codexApprovalResult(
        "item/tool/requestUserInput",
        { questions: [{ header: "H", id: "q", question: "Q?" }] },
        { decision: "deny", reason: "no" },
      ),
    ).toEqual({ answers: {} });
  });
});
