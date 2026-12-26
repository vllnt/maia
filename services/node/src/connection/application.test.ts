import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../harness/conversation/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../testing/fake-runtimes/index.js";

import type { ConnectionRequest } from "./records/index.js";
import {
  createGateway,
  makeServices,
  run,
  useApplicationLifecycle,
} from "./testing/application-fixture.js";
import type { ConnectionUsageService } from "./usage/index.js";

useApplicationLifecycle();

const idleRuntime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("An executors read never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const executors = testExecutorRegistry({
  [EXECUTOR_IDS.claudeCode]: idleRuntime,
  [EXECUTOR_IDS.codex]: idleRuntime,
});

const createAccount = (
  name: string,
  executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
): ConnectionRequest => ({
  method: "connection.create",
  parameters: {
    commandId: `command_${name}`,
    configRootKind: "maia-managed",
    executor,
    name,
  },
});

/** Two accounts of one executor and one of another, beside a gateway. A probe read the first and met no login on the second. */
const makeExecutorsServices = async () => {
  const services = await makeServices();
  await run(services, createAccount("team-a", EXECUTOR_IDS.codex));
  await run(services, createAccount("team-b", EXECUTOR_IDS.codex));
  await run(services, createAccount("team-c", EXECUTOR_IDS.claudeCode));
  await run(services, createGateway("https://gateway.example.com"));
  const checkedAt = "2026-11-01T10:00:00.000Z";
  await Effect.runPromise(
    services.database.recordConnectionUsage("connection_1", {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          usedPercent: 42,
          windowMinutes: 300,
        },
      ],
    }),
  );
  await Effect.runPromise(
    services.database.recordConnectionUsage("connection_2", {
      checkedAt,
      unavailable: { reason: "signed_out" },
      windows: [],
    }),
  );
  return { ...services, executors };
};

describe("connection.executors.list", () => {
  it("lists each executor's capabilities and both of its accounts with login state and usage", async () => {
    const services = await makeExecutorsServices();
    const listed = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    if (listed.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(listed.executors.map(({ executor }) => executor)).toEqual([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
    ]);
    const [claude, codex] = listed.executors;
    expect(codex?.capabilities).toEqual([
      "interrupt",
      "policyEnforcement",
      "queue",
      "turnStart",
    ]);
    expect(codex?.connections.map(({ connection }) => connection.name)).toEqual(
      ["team-a", "team-b"],
    );
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-out",
    ]);
    expect(codex?.connections[0]?.connection.usage?.windows).toEqual([
      { id: "five_hour", kind: "session", usedPercent: 42, windowMinutes: 300 },
    ]);
    expect(codex?.connections.map(({ models }) => models)).toEqual([[], []]);
    expect(claude?.connections.map(({ login }) => login)).toEqual(["unknown"]);
    expect(JSON.stringify(listed)).not.toContain("gateway.example.com");
  });

  it("refuses on a Node with no executor registry", async () => {
    const { executors: _registry, ...withoutRegistry } =
      await makeExecutorsServices();
    await expect(
      run(withoutRegistry, {
        method: "connection.executors.list",
        parameters: {},
      }),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
  });
});

/** A vendor adapter double: every account answers with one new reading, and the double notes each read. */
const vendorDouble = (read: string[]): ConnectionUsageService => ({
  completeLogin: () => Effect.die("An executors read never finishes a login."),
  endLogin: () => Effect.void,
  listModels: () => Effect.die("An executors read never lists models."),
  refresh: (connection) =>
    Effect.sync(() => {
      read.push(connection.connectionId);
      return {
        checkedAt: "2026-11-02T10:00:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            usedPercent: 61,
            windowMinutes: 300,
          },
        ],
      };
    }),
  startLogin: () => Effect.die("An executors read never starts a login."),
  withLoginLock: (_connectionId, effect) => effect,
});

describe("connection.executors.list with refresh", () => {
  it("reads every vendor account once, stores the readings and leaves a gateway alone", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    const refreshed = await run(services, {
      method: "connection.executors.list",
      parameters: { refresh: true },
    });
    if (refreshed.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(read.toSorted()).toEqual([
      "connection_1",
      "connection_2",
      "connection_3",
    ]);
    const [claude, codex] = refreshed.executors;
    expect(
      codex?.connections.map(({ connection }) => connection.usage?.checkedAt),
    ).toEqual(["2026-11-02T10:00:00.000Z", "2026-11-02T10:00:00.000Z"]);
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-in",
    ]);
    expect(claude?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
    ]);
  });

  it("keeps the new readings for a later read that asks for none", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    await run(services, {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex, refresh: true },
    });
    expect(read.toSorted()).toEqual(["connection_1", "connection_2"]);
    const later = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    if (later.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(read).toHaveLength(2);
    const [claude, codex] = later.executors;
    expect(
      codex?.connections.map(
        ({ connection }) => connection.usage?.windows[0]?.usedPercent,
      ),
    ).toEqual([61, 61]);
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-in",
    ]);
    expect(claude?.connections.map(({ login }) => login)).toEqual(["unknown"]);
  });

  it("reads no vendor when the request does not ask for it", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    await run(services, {
      method: "connection.executors.list",
      parameters: { refresh: false },
    });
    expect(read).toEqual([]);
  });
});

describe("connection.executors.show", () => {
  it("shows one executor with the same entry the list reports", async () => {
    const services = await makeExecutorsServices();
    const listed = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    const shown = await run(services, {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex },
    });
    if (
      listed.method !== "connection.executors.list" ||
      shown.method !== "connection.executors.show"
    )
      throw new Error("A list and a show result were expected.");
    expect(shown.executor).toEqual(listed.executors[1]);
    expect(shown.executor.connections).toHaveLength(2);
  });

  it("names an executor the registry does not hold", async () => {
    const services = await makeExecutorsServices();
    await expect(
      run(services, {
        method: "connection.executors.show",
        parameters: { executor: "unknown-executor" },
      }),
    ).rejects.toMatchObject({
      code: "resource_not_found",
      message: "The unknown-executor executor is not registered on this node.",
    });
  });
});
