import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeConnectionRequest } from "../index.js";
import {
  createGateway,
  KEY,
  makeServices,
  type NodeServices,
  run,
  type Services,
  startGateway,
  useApplicationLifecycle,
} from "../testing/application-fixture.js";
import { seedEndedTurn } from "../testing/ended-turn.js";

useApplicationLifecycle();

describe("connection.models.list", () => {
  it("reads the gateway with the stored key", async () => {
    const gateway = await startGateway({
      models: {
        body: JSON.stringify({ data: [{ id: "openai/gpt-5" }] }),
        status: 200,
      },
    });
    const services = await makeServices();
    await run(services, createGateway(gateway.baseUrl));
    await expect(
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId: "connection_1" },
      }),
    ).resolves.toMatchObject({ models: [{ id: "openai/gpt-5" }] });
    expect(gateway.requests.map((request) => request.authorization)).toEqual([
      `Bearer ${KEY}`,
    ]);
  });

  it("offers Claude Code's declared models and asks a Codex account's CLI for its own", async () => {
    const asked: string[] = [];
    const services: NodeServices = {
      ...(await makeServices()),
      connectionUsage: {
        completeLogin: () => Effect.die("A model list finishes no login."),
        endLogin: () => Effect.void,
        listModels: (connection) =>
          Effect.sync(() => {
            asked.push(connection.connectionId);
            return {
              connectionId: connection.connectionId,
              format: "executor",
              method: "connection.models.list",
              models: [{ displayName: "GPT-5.5", id: "gpt-5.5" }],
              omitted: 0,
              truncated: false,
            } as const;
          }),
        refresh: () => Effect.die("A model list reads no usage."),
        startLogin: () => Effect.die("A model list starts no login."),
        withLoginLock: (_connectionId, effect) => effect,
      },
    };
    const vendor = (
      executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
      name: string,
    ) =>
      run(services, {
        method: "connection.create",
        parameters: {
          commandId: `command_${name}`,
          configRootKind: "maia-managed",
          executor,
          name,
        },
      });
    await vendor(EXECUTOR_IDS.claudeCode, "claude-1");
    await vendor(EXECUTOR_IDS.codex, "codex-1");
    const list = (connectionId: string) =>
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId },
      });
    await expect(list("connection_1")).resolves.toEqual({
      connectionId: "connection_1",
      format: "declared",
      method: "connection.models.list",
      models: [
        { displayName: "Opus", id: "opus" },
        { displayName: "Sonnet", id: "sonnet" },
        { displayName: "Haiku", id: "haiku" },
      ],
      omitted: 0,
      truncated: false,
    });
    await expect(list("connection_2")).resolves.toMatchObject({
      format: "executor",
      models: [{ id: "gpt-5.5" }],
    });
    expect(asked).toEqual(["connection_2"]);
  });

  it("leaves out a model a Session on the account last saw refused", async () => {
    const base = await makeServices();
    const services: NodeServices = {
      ...base,
      connectionUsage: {
        completeLogin: () => Effect.die("A model list finishes no login."),
        endLogin: () => Effect.void,
        listModels: (connection) =>
          Effect.succeed({
            connectionId: connection.connectionId,
            format: "executor",
            method: "connection.models.list",
            models: [
              { id: "gpt-5.5" },
              { id: "claude-opus-4-6" },
              { id: "grok-4.5" },
            ],
            omitted: 1,
            truncated: false,
          } as const),
        refresh: () => Effect.die("A model list reads no usage."),
        startLogin: () => Effect.die("A model list starts no login."),
        withLoginLock: (_connectionId, effect) => effect,
      },
    };
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    seedEndedTurn(base.sqlite, {
      connectionId: "connection_1",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    await expect(
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId: "connection_1" },
      }),
    ).resolves.toMatchObject({
      models: [{ id: "claude-opus-4-6" }, { id: "grok-4.5" }],
      omitted: 1,
    });
  });

  it("refuses a disabled account, a Codex account on a Node that cannot ask Codex, and a Node without a gateway client", async () => {
    const services = await makeServices();
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_vendor",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        name: "codex-1",
      },
    });
    await run(services, createGateway("https://gateway.example.com"));
    const list = (target: Services, connectionId: string) =>
      run(target, {
        method: "connection.models.list",
        parameters: { connectionId },
      });
    await expect(list(services, "connection_1")).rejects.toMatchObject({
      code: "command_not_implemented",
    });
    const { gatewayModels: _models, ...withoutClient } = services;
    await expect(
      Effect.runPromise(
        executeConnectionRequest(withoutClient, {
          method: "connection.models.list",
          parameters: { connectionId: "connection_2" },
        }),
      ),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
    await run(services, {
      method: "connection.state.set",
      parameters: {
        commandId: "command_disable",
        connectionId: "connection_2",
        expectedRevision: "1",
        state: "disabled",
      },
    });
    await expect(list(services, "connection_2")).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });
});
