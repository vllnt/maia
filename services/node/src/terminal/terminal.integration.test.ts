import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, describe, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
  describeStrongBuiltSession,
  mapSequentially,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
  withSessionTestDeadline,
} from "../session/testing/built-session-node.js";
import { initializeSessionGitRepository } from "../session/testing/git-repository.js";

const repositoryParents = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...repositoryParents].map((path) =>
      rm(path, { force: true, recursive: true }),
    ),
  );
  repositoryParents.clear();
});

const connectClient = async (root: string) => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: root,
  });
  return connection.client;
};

const readLiveTerminalOutput = async (
  client: Awaited<ReturnType<typeof connectClient>>,
  terminalId: string,
  marker: string,
): Promise<string> => {
  const readAttempt = async (attempt: number): Promise<string> => {
    const page = await client.readTerminal(
      { afterChunkCursor: "0", limit: 8, terminalId },
      { messageId: `request_live_terminal_read_output_${String(attempt)}` },
    );
    const output = page.items
      .map((chunk) => Buffer.from(chunk.bytesBase64, "base64").toString("utf8"))
      .join("");
    if (output.includes(marker)) return output;
    await delay(25);
    return readAttempt(attempt + 1);
  };
  return withSessionTestDeadline(readAttempt(1), 5000, "live terminal output");
};

const terminalPlatform =
  process.platform === "darwin" ||
  process.platform === "linux" ||
  process.platform === "win32"
    ? process.platform
    : "other";

const unavailabilityCode =
  terminalPlatform === "darwin" || terminalPlatform === "linux"
    ? "terminal_containment_unsupported"
    : "platform_unsupported";

describeStrongBuiltSession("built durable terminal contract", () => {
  it(
    "persists the unavailable contract across SDK, CLI, and restart",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 8,
        extraMilliseconds: 5000,
        gitCommands: 5,
        sdkCalls: 8,
        shutdowns: 2,
        startups: 2,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-t-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(join(tmpdir(), "maia-terminal-"));
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_terminal_project_register",
          expectedRevision: "0",
          name: "Terminal",
          rootPath: repositoryRoot,
        },
        { messageId: "request_terminal_project_register" },
      );
      const parameters = {
        commandId: "command_terminal_create",
        expectedRevision: "0",
        workspaceId: registered.workspace.id,
      } as const;
      const created = await client.createTerminal(parameters, {
        messageId: "request_terminal_create",
      });
      if (!("accepted" in created) || created.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }

      expect(created).toMatchObject({
        accepted: false,
        delivery: "new",
        terminal: {
          chunkHead: "0",
          state: "unavailable",
          unavailability: {
            code: unavailabilityCode,
            platform: terminalPlatform,
          },
          workspaceId: registered.workspace.id,
        },
      });
      await expect(
        client.createTerminal(parameters, {
          messageId: "request_terminal_create_duplicate",
        }),
      ).resolves.toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: created.receipt.receiptId },
        terminal: { id: created.terminal.id },
      });

      const cliCreate = await runBuiltSessionCli(node, [
        "terminal",
        "create",
        registered.workspace.id,
        "--command-id",
        parameters.commandId,
        "--json",
      ]);
      expect(cliCreate.code, cliCreate.stderr).toBe(0);
      expect(cliCreate.stderr).toBe("");
      expect(Buffer.byteLength(cliCreate.stdout, "utf8")).toBeLessThanOrEqual(
        768,
      );
      expect(JSON.parse(cliCreate.stdout)).toMatchObject({
        ok: true,
        result: {
          command: "terminal.create",
          result: {
            accepted: false,
            delivery: "duplicate",
            terminalId: created.terminal.id,
          },
        },
      });

      const commands = [
        ["terminal", "show", created.terminal.id, "--json"],
        ["terminal", "list", "--workspace", registered.workspace.id, "--json"],
        ["terminal", "events", created.terminal.id, "--json"],
        ["terminal", "read", created.terminal.id, "--json"],
      ] as const;
      await mapSequentially(commands, async (arguments_) => {
        const output = await runBuiltSessionCli(node, arguments_);
        expect(output.code, output.stderr).toBe(0);
        expect(output.stderr).toBe("");
        expect(Buffer.byteLength(output.stdout, "utf8")).toBeLessThanOrEqual(
          2048,
        );
      });

      expect(await shutdownBuiltSessionNode(node)).toBe(0);
      const restarted = await startBuiltSessionNode({ root: node.root });
      const restartedClient = await connectClient(restarted.root);
      await expect(
        restartedClient.showTerminal(
          { terminalId: created.terminal.id },
          { messageId: "request_terminal_show_after_restart" },
        ),
      ).resolves.toMatchObject({ terminal: created.terminal });
      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
    },
  );

  const describeDarwinLive =
    process.platform === "darwin" && process.arch === "arm64"
      ? describe
      : describe.skip;

  describeDarwinLive("macOS built live terminal contract", () => {
    it("runs every active method through authenticated IPC and a real PTY", async () => {
      const root = await mkdtemp(join(tmpdir(), "m-t-live-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-terminal-live-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_live_terminal_project_register",
          expectedRevision: "0",
          name: "Live Terminal",
          rootPath: repositoryRoot,
        },
        { messageId: "request_live_terminal_project_register" },
      );
      const created = await client.createTerminal(
        {
          columns: 80,
          commandId: "command_live_terminal_create",
          expectedRevision: "0",
          mode: "interactive",
          rows: 24,
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_live_terminal_create" },
      );
      if (!("outcome" in created) || created.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged live Terminal creation.");
      }
      const terminalId = created.terminal.id;

      await expect(
        client.listTerminals(
          {
            afterCursor: "0",
            limit: 16,
            workspaceId: registered.workspace.id,
          },
          { messageId: "request_live_terminal_list" },
        ),
      ).resolves.toMatchObject({
        items: [{ id: terminalId, state: "running" }],
      });
      await expect(
        client.showTerminal(
          { terminalId },
          { messageId: "request_live_terminal_show" },
        ),
      ).resolves.toMatchObject({
        terminal: { id: terminalId, state: "running" },
      });
      await expect(
        client.listTerminalEvents(
          { afterTerminalCursor: "0", limit: 16, terminalId },
          { messageId: "request_live_terminal_events" },
        ),
      ).resolves.toMatchObject({ items: expect.any(Array) });

      const requested = await client.requestTerminalController(
        {
          commandId: "command_live_terminal_controller_request",
          requestedLeaseDurationMs: 30_000,
          terminalGeneration: 1,
          terminalId,
        },
        { messageId: "request_live_terminal_controller_request" },
      );
      if (requested.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged controller request.");
      }
      await expect(
        client.showTerminalControllerRequest(
          {
            controllerRequestId: requested.controllerRequest.id,
            terminalGeneration: 1,
            terminalId,
          },
          { messageId: "request_live_terminal_controller_request_show" },
        ),
      ).resolves.toMatchObject({
        controllerRequest: {
          id: requested.controllerRequest.id,
          state: "ready",
        },
      });
      const acquired = await client.acquireTerminalController(
        {
          commandId: "command_live_terminal_controller_acquire",
          controllerRequestId: requested.controllerRequest.id,
          expectedTerminalRevision: created.terminal.revision,
          terminalGeneration: 1,
          terminalId,
        },
        { messageId: "request_live_terminal_controller_acquire" },
      );
      if (acquired.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged controller acquisition.");
      }
      const controller = {
        epoch: acquired.lease.epoch,
        expiresAt: acquired.lease.expiresAt,
        id: acquired.lease.id,
        revision: acquired.lease.revision,
        terminalGeneration: 1,
        terminalId,
      } as const;
      const resized = await client.resizeTerminal(
        {
          columns: 100,
          commandId: "command_live_terminal_resize",
          controller,
          expectedTerminalRevision: acquired.receipt.terminalRevision,
          rows: 40,
          terminalId,
        },
        { messageId: "request_live_terminal_resize" },
      );
      if (resized.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged Terminal resize.");
      }

      const marker = "MAIA_BUILT_IPC_TERMINAL_OK";
      const writeParameters = {
        bytesBase64: Buffer.from(`printf '${marker}\\n'\n`).toString("base64"),
        commandId: "command_live_terminal_write",
        controller,
        expectedTerminalRevision: resized.receipt.terminalRevision,
        inputId: "input_live_terminal_1",
        inputSequence: 1,
        terminalId,
      } as const;
      const written = await client.writeTerminalInput(writeParameters, {
        messageId: "request_live_terminal_write",
      });
      if (written.outcome !== "acknowledged") {
        throw new Error("Expected acknowledged Terminal input.");
      }
      await expect(
        client.writeTerminalInput(writeParameters, {
          messageId: "request_live_terminal_write_duplicate",
        }),
      ).resolves.toMatchObject({
        outcome: "acknowledged",
        receipt: { delivery: "duplicate" },
      });
      await expect(
        readLiveTerminalOutput(client, terminalId, marker),
      ).resolves.toContain(marker);

      const signalled = await client.signalTerminal(
        {
          commandId: "command_live_terminal_signal",
          controller,
          expectedTerminalRevision: written.receipt.terminalRevision,
          signal: "interrupt",
          terminalId,
        },
        { messageId: "request_live_terminal_signal" },
      );
      if (signalled.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged Terminal signal.");
      }
      const released = await client.releaseTerminalController(
        {
          commandId: "command_live_terminal_controller_release",
          controller,
          expectedTerminalRevision: signalled.receipt.terminalRevision,
          terminalId,
        },
        { messageId: "request_live_terminal_controller_release" },
      );
      if (released.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged controller release.");
      }

      const closeRequest = await client.requestTerminalController(
        {
          commandId: "command_live_terminal_close_request",
          requestedLeaseDurationMs: 30_000,
          terminalGeneration: 1,
          terminalId,
        },
        { messageId: "request_live_terminal_close_request" },
      );
      if (closeRequest.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged close controller request.");
      }
      const closeController = await client.acquireTerminalController(
        {
          commandId: "command_live_terminal_close_acquire",
          controllerRequestId: closeRequest.controllerRequest.id,
          expectedTerminalRevision: released.receipt.terminalRevision,
          terminalGeneration: 1,
          terminalId,
        },
        { messageId: "request_live_terminal_close_acquire" },
      );
      if (closeController.outcome !== "acknowledged") {
        throw new Error("Expected an acknowledged close controller lease.");
      }
      const closed = await client.closeTerminal(
        {
          commandId: "command_live_terminal_close",
          controller: {
            epoch: closeController.lease.epoch,
            expiresAt: closeController.lease.expiresAt,
            id: closeController.lease.id,
            revision: closeController.lease.revision,
            terminalGeneration: 1,
            terminalId,
          },
          expectedTerminalRevision: closeController.receipt.terminalRevision,
          terminalId,
        },
        { messageId: "request_live_terminal_close" },
      );
      expect(closed).toMatchObject({
        outcome: "acknowledged",
        terminal: {
          cleanup: { state: "known_identity_members_complete" },
          id: terminalId,
          state: "exited",
        },
      });
      await expect(
        client.showTerminal(
          { terminalId },
          { messageId: "request_live_terminal_show_closed" },
        ),
      ).resolves.toMatchObject({
        terminal: { id: terminalId, state: "exited" },
      });
      await expect(
        client.status({ messageId: "request_live_terminal_status_closed" }),
      ).resolves.toMatchObject({
        processResources: {
          activeTrees: 0,
          cleanupUnknownTrees: 0,
          supervision: { trackedTrees: 0, watcherFibers: 0 },
        },
      });
      expect(await shutdownBuiltSessionNode(node)).toBe(0);
    });
  });
});
