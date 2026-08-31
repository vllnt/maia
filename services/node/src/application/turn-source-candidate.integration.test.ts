import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectLocalNode } from "@maiaos/sdk/node";
import { expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
  describeStrongBuiltSession,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "../session/testing/built-session-node.js";

describeStrongBuiltSession("Turn source-candidate product gate", () => {
  it(
    "fails closed across the built CLI, SDK, and authenticated node",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 3,
        sdkCalls: 3,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const root = await mkdtemp(
        join(process.platform === "win32" ? tmpdir() : "/tmp", "mt-"),
      );
      const node = await startBuiltSessionNode({ root });
      const connection = await connectLocalNode({
        profile: "default",
        runtimeRootOverride: node.root,
      });

      await expect(
        connection.client.sendTurn(
          {
            commandId: "command_blocked_turn_send",
            expectedRevision: "1",
            input: { text: "This must not reach a model.", type: "text" },
            sessionId: "session_blocked_turn",
          },
          { messageId: "request_blocked_turn_send" },
        ),
      ).rejects.toMatchObject({
        code: "remote_error",
        remoteError: { code: "command_not_implemented" },
      });
      await expect(
        connection.client.showTurn(
          { turnId: "turn_blocked" },
          { messageId: "request_blocked_turn_show" },
        ),
      ).rejects.toMatchObject({
        code: "remote_error",
        remoteError: { code: "command_not_implemented" },
      });

      const help = await runBuiltSessionCli(node, ["help", "--json"]);
      expect(help).toMatchObject({ code: 0, stderr: "" });
      const helpEnvelope = JSON.parse(help.stdout) as {
        readonly result: {
          readonly commands: readonly { readonly name: string }[];
        };
      };
      expect("usage" in helpEnvelope.result).toBe(false);
      expect(
        helpEnvelope.result.commands.map(({ name }) => name),
      ).not.toContain("turn");

      const rejected = await runBuiltSessionCli(node, [
        "turn",
        "send",
        "session_blocked_turn",
        "--prompt-stdin",
        "--expected-revision",
        "1",
        "--json",
      ]);
      expect(rejected).toMatchObject({ code: 64, stdout: "" });
      expect(JSON.parse(rejected.stderr)).toMatchObject({
        error: { code: "command_not_implemented" },
        ok: false,
      });

      expect(await shutdownBuiltSessionNode(node)).toBe(0);
    },
  );
});
