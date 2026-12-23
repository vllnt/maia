import { describe, expect, it } from "vitest";

import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  connectionCapacitySetResultSchema as capacitySetResult,
  connectionCreateResultSchema as createResult,
  connectionListResultSchema as listResult,
  connectionLoginCompleteResultSchema as loginCompleteResult,
  connectionLoginStartResultSchema as loginStartResult,
  connectionStateSetResultSchema as stateSetResult,
  connectionUsageShowResultSchema as usageShowResult,
} from "./contract.js";
import {
  connectionCapacitySetParametersSchema as capacitySet,
  connectionCreateParametersSchema as create,
  connectionListParametersSchema as list,
  connectionLoginCompleteParametersSchema as loginComplete,
  connectionLoginStartParametersSchema as loginStart,
  connectionSchema,
  connectionShowParametersSchema as show,
  connectionStateSetParametersSchema as stateSet,
  connectionUsageSchema as usage,
  connectionUsageShowParametersSchema as usageShow,
} from "./request/index.js";

const nil: null = JSON.parse("null");
const managed = {
  configRoot: {
    kind: "maia-managed",
    path: "/Users/example/.maia/accounts/connection_01",
  },
  connectionId: "connection_01",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 4,
  name: "codex-acme",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
} as const;
const systemDefault = {
  ...managed,
  configRoot: { kind: "system-default" },
  connectionId: "connection_02",
  executor: "claude-code",
  name: "claude-personal",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: "2026-09-29T20:00:00.000Z",
  eventCursor: "7",
  method: "connection.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "connection_01", type: "connection" },
  updatedAt: "2026-09-29T20:00:00.000Z",
} as const;

describe("connection records", () => {
  it("accepts managed and system-default roots", () => {
    expect(connectionSchema.parse(managed)).toEqual(managed);
    expect(connectionSchema.parse(systemDefault)).toEqual(systemDefault);
    const throughConfig = {
      ...systemDefault,
      endpoint: { credential: "cli-config", host: "proxy.example.test:8317" },
    } as const;
    expect(connectionSchema.parse(throughConfig)).toEqual(throughConfig);
    expect(
      connectionSchema.safeParse({
        ...managed,
        limitedUntil: "2026-10-03T16:58:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects relative roots, stray paths, bad names and excess fields", () => {
    const invalid = [
      { ...managed, configRoot: { kind: "maia-managed", path: "relative" } },
      { ...managed, configRoot: { kind: "maia-managed", path: "/a\u0000b" } },
      { ...systemDefault, configRoot: { kind: "system-default", path: "/x" } },
      { ...managed, name: "Codex Acme" },
      { ...managed, name: "-codex" },
      { ...managed, executor: "cursor" },
      { ...managed, maxConcurrentSessions: 0 },
      { ...managed, maxConcurrentSessions: 65 },
      { ...managed, revision: "0" },
      { ...managed, token: "secret" },
      { ...managed, updatedAt: "2026-09-28T20:00:00.000Z" },
      {
        ...managed,
        endpoint: { credential: "cli-config", host: "proxy.example.test" },
      },
      {
        ...systemDefault,
        endpoint: { credential: "helper", host: "proxy.example.test" },
      },
      {
        ...systemDefault,
        endpoint: { credential: "cli-config", host: "https://proxy" },
      },
      {
        ...systemDefault,
        endpoint: {
          credential: "cli-config",
          helper: "/bin/print-key",
          host: "proxy.example.test",
        },
      },
    ];
    invalid.forEach((value) => {
      expect(connectionSchema.safeParse(value).success).toBe(false);
    });
  });
});

const snapshot = {
  account: { email: "dev@example.com", plan: "max" },
  checkedAt: "2026-09-30T12:00:00.000Z",
  resetCredits: { availableCount: 1, nextCreditId: "credit_01" },
  windows: [
    {
      id: "five_hour",
      kind: "session",
      resetsAt: "2026-09-30T15:00:00.000Z",
      usedPercent: 42,
      windowMinutes: 300,
    },
    { id: "seven_day", kind: "weekly", usedPercent: 12.5 },
  ],
} as const;

describe("connection usage snapshots", () => {
  it("accepts bounded windows, credits and an unavailable reason", () => {
    expect(usage.parse(snapshot)).toEqual(snapshot);
    const unavailable = {
      checkedAt: snapshot.checkedAt,
      unavailable: { message: "Sign in first.", reason: "signed_out" },
      windows: [],
    } as const;
    expect(usage.parse(unavailable)).toEqual(unavailable);
    expect(connectionSchema.parse({ ...managed, usage: snapshot })).toEqual({
      ...managed,
      usage: snapshot,
    });
    expect(
      connectionSchema.safeParse({
        ...managed,
        maiaToken: { setAt: snapshot.checkedAt },
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate windows, out-of-range percentages and windows beside unavailable", () => {
    const window = snapshot.windows[0];
    [
      { ...snapshot, windows: [window, window] },
      { ...snapshot, windows: [{ ...window, usedPercent: 101 }] },
      { ...snapshot, windows: [{ ...window, id: "Five Hour" }] },
      { ...snapshot, windows: [{ ...window, kind: "monthly" }] },
      {
        ...snapshot,
        unavailable: { reason: "probe_failed" },
      },
      {
        ...snapshot,
        windows: Array.from({ length: 9 }, (_, index) => ({
          ...window,
          id: `w${String(index)}`,
        })),
      },
      { ...snapshot, resetCredits: { availableCount: -1 } },
    ].forEach((input) => {
      expect(usage.safeParse(input).success).toBe(false);
    });
  });
});

describe("connection requests", () => {
  it("parses exact parameters", () => {
    const creation = {
      commandId: "command_01",
      configRootKind: "maia-managed",
      executor: "codex-cli",
      name: "codex-acme",
    } as const;
    expect(create.parse(creation)).toEqual(creation);
    expect(
      create.parse({ ...creation, maxConcurrentSessions: 2 }),
    ).toMatchObject({ maxConcurrentSessions: 2 });
    const throughConfig = {
      ...creation,
      configRootKind: "system-default",
      endpointHost: "proxy.example.test",
    } as const;
    expect(create.parse(throughConfig)).toEqual(throughConfig);
    expect(list.parse({ limit: 8 })).toEqual({ limit: 8 });
    expect(show.parse({ connectionId: "connection_01" })).toEqual({
      connectionId: "connection_01",
    });
    const change = {
      commandId: "command_02",
      connectionId: "connection_01",
      expectedRevision: "1",
      state: "disabled",
    } as const;
    expect(stateSet.parse(change)).toEqual(change);
    const capacity = {
      commandId: "command_03",
      connectionId: "connection_01",
      expectedRevision: "2",
      maxConcurrentSessions: 64,
    } as const;
    expect(capacitySet.parse(capacity)).toEqual(capacity);
    expect(usageShow.parse({ connectionId: "connection_01" })).toEqual({
      connectionId: "connection_01",
    });
    expect(
      usageShow.parse({ connectionId: "connection_01", refresh: true }),
    ).toEqual({ connectionId: "connection_01", refresh: true });
    const login = {
      commandId: "command_04",
      connectionId: "connection_01",
      expectedRevision: "2",
      flow: "device-code",
    } as const;
    expect(loginStart.parse(login)).toEqual(login);
    const pasted = { ...login, flow: "pasted-code" } as const;
    expect(loginStart.parse(pasted)).toEqual(pasted);
    const completion = {
      authorizationCode: "one-time-code#state_value",
      commandId: "command_05",
      connectionId: "connection_01",
      expectedRevision: "3",
      loginId: "login_01",
    } as const;
    expect(loginComplete.parse(completion)).toEqual(completion);
  });

  it("takes one bounded code without whitespace to finish a sign-in", () => {
    const completion = {
      authorizationCode: "one-time-code",
      commandId: "command_05",
      connectionId: "connection_01",
      expectedRevision: "3",
      loginId: "login_01",
    } as const;
    const refused = [
      { ...completion, authorizationCode: "" },
      { ...completion, authorizationCode: "two words" },
      { ...completion, authorizationCode: "line\n" },
      { ...completion, authorizationCode: "x".repeat(4097) },
      { ...completion, loginId: "" },
      { ...completion, loginId: "l".repeat(129) },
      { ...completion, expectedRevision: "0" },
      { ...completion, flow: "pasted-code" },
    ];
    refused.forEach((value) => {
      expect(loginComplete.safeParse(value).success).toBe(false);
    });
    expect(
      loginComplete.safeParse({
        ...completion,
        authorizationCode: "x".repeat(4096),
      }).success,
    ).toBe(true);
  });

  it("rejects unknown login flows and non-boolean refresh flags", () => {
    expect(
      loginStart.safeParse({
        commandId: "command_04",
        connectionId: "connection_01",
        expectedRevision: "2",
        flow: "sso",
      }).success,
    ).toBe(false);
    expect(
      usageShow.safeParse({ connectionId: "connection_01", refresh: "yes" })
        .success,
    ).toBe(false);
  });

  it("bounds capacity changes to one to sixteen Sessions with an exact revision", () => {
    const capacity = {
      commandId: "command_03",
      connectionId: "connection_01",
      expectedRevision: "2",
      maxConcurrentSessions: 8,
    } as const;
    [
      { ...capacity, maxConcurrentSessions: 0 },
      { ...capacity, maxConcurrentSessions: 65 },
      { ...capacity, maxConcurrentSessions: 2.5 },
      { ...capacity, expectedRevision: "0" },
      { ...capacity, state: "enabled" },
      {
        commandId: "command_03",
        connectionId: "connection_01",
        expectedRevision: "2",
      },
    ].forEach((input) => {
      expect(capacitySet.safeParse(input).success).toBe(false);
    });
  });

  it("rejects paths, secrets and unbounded pages from callers", () => {
    const invalid = [
      create.safeParse({
        commandId: "command_01",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        name: "codex-acme",
        path: "/tmp/elsewhere",
      }),
      create.safeParse({
        commandId: "command_01",
        configRootKind: "custom",
        executor: "codex-cli",
        name: "codex-acme",
      }),
      create.safeParse({
        commandId: "command_01",
        configRootKind: "maia-managed",
        endpointHost: "proxy.example.test",
        executor: "codex-cli",
        name: "codex-acme",
      }),
      create.safeParse({
        commandId: "command_01",
        configRootKind: "system-default",
        endpointHost: "https://proxy.example.test/v1",
        executor: "codex-cli",
        name: "codex-acme",
      }),
      list.safeParse({ limit: 101 }),
      list.safeParse({ limit: 0 }),
      stateSet.safeParse({
        commandId: "command_02",
        connectionId: "connection_01",
        expectedRevision: "0",
        state: "disabled",
      }),
    ];
    invalid.forEach((result) => {
      expect(result.success).toBe(false);
    });
  });

  it("is registered in the request union, exposure table and receipt partition", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "connection.list",
        parameters: { limit: 1 },
      }).success,
    ).toBe(true);
    expect(agentExposureOf("connection.create").access).toBe("human-only");
    expect(agentExposureOf("connection.state.set").access).toBe("human-only");
    expect(agentExposureOf("connection.capacity.set").access).toBe(
      "human-only",
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.capacity.set");
    expect(agentExposureOf("connection.login.start").access).toBe("human-only");
    expect(agentExposureOf("connection.usage.show").access).toBe("unsupported");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.login.start");
    expect(agentExposureOf("connection.login.complete").access).toBe(
      "human-only",
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.login.complete");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("connection.usage.show");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.create");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.state.set");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("connection.list");
  });
});

describe("connection results", () => {
  it("binds receipts to the exact connection revision", () => {
    const creation = {
      commandId: "command_01",
      connection: managed,
      delivery: "new",
      method: "connection.create",
      receipt,
    } as const;
    expect(createResult.parse(creation)).toEqual(creation);
    expect(
      createResult.safeParse({
        ...creation,
        receipt: { ...receipt, target: { id: "other", type: "connection" } },
      }).success,
    ).toBe(false);
    expect(
      createResult.safeParse({
        ...creation,
        receipt: { ...receipt, method: "connection.state.set" },
      }).success,
    ).toBe(false);
    const disabled = {
      commandId: "command_02",
      connection: { ...managed, revision: "2", state: "disabled" },
      delivery: "new",
      expectedRevision: "1",
      method: "connection.state.set",
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: "command_02",
        method: "connection.state.set",
      },
    } as const;
    expect(stateSetResult.parse(disabled)).toEqual(disabled);
    expect(
      stateSetResult.safeParse({ ...disabled, expectedRevision: "2" }).success,
    ).toBe(false);
    const widened = {
      ...disabled,
      commandId: "command_03",
      connection: { ...managed, maxConcurrentSessions: 64, revision: "2" },
      method: "connection.capacity.set",
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: "command_03",
        method: "connection.capacity.set",
      },
    } as const;
    expect(capacitySetResult.parse(widened)).toEqual(widened);
    expect(
      capacitySetResult.safeParse({
        ...widened,
        receipt: { ...widened.receipt, method: "connection.state.set" },
      }).success,
    ).toBe(false);
    expect(
      capacitySetResult.safeParse({ ...widened, expectedRevision: "2" })
        .success,
    ).toBe(false);
  });

  it("binds sign-in, token and usage results to the record", () => {
    const started = {
      commandId: "command_04",
      connection: { ...managed, revision: "2" },
      delivery: "new",
      expectedRevision: "1",
      login: {
        expiresAt: "2026-09-30T12:15:00.000Z",
        loginId: "login_01",
        userCode: "ABCD-EFGH",
        verificationUrl: "https://auth.openai.com/codex/device",
      },
      method: "connection.login.start",
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: "command_04",
        method: "connection.login.start",
      },
    } as const;
    expect(loginStartResult.parse(started)).toEqual(started);
    expect(
      loginStartResult.safeParse({
        ...started,
        login: { expiresAt: started.login.expiresAt, loginId: "login_01" },
      }).success,
    ).toBe(false);
    const linked = (authUrl: string) =>
      loginStartResult.safeParse({
        ...started,
        login: { authUrl, expiresAt: started.login.expiresAt, loginId: "l" },
      }).success;
    expect(linked("https://claude.com/cai/oauth/authorize?code=true")).toBe(
      true,
    );
    [
      "http://claude.com/cai/oauth/authorize",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://",
      "https:// claude.com",
    ].forEach((authUrl) => {
      expect(linked(authUrl)).toBe(false);
    });
    const shown = {
      connection: { ...managed, usage: snapshot },
      method: "connection.usage.show",
    } as const;
    expect(usageShowResult.parse(shown)).toEqual(shown);
    expect(
      usageShowResult.safeParse({
        connection: managed,
        method: "connection.usage.show",
      }).success,
    ).toBe(false);
  });

  it("binds a finished sign-in to the record and never echoes the code", () => {
    const finished = {
      commandId: "command_05",
      connection: { ...managed, executor: "claude-code", revision: "3" },
      delivery: "new",
      expectedRevision: "2",
      method: "connection.login.complete",
      receipt: {
        ...receipt,
        aggregateRevision: "3",
        commandId: "command_05",
        method: "connection.login.complete",
      },
    } as const;
    expect(loginCompleteResult.parse(finished)).toEqual(finished);
    const refused = [
      { ...finished, expectedRevision: "3" },
      {
        ...finished,
        receipt: { ...finished.receipt, method: "connection.login.start" },
      },
      { ...finished, authorizationCode: "one-time-code" },
      { ...finished, login: { expiresAt: receipt.createdAt, loginId: "l" } },
    ];
    refused.forEach((value) => {
      expect(loginCompleteResult.safeParse(value).success).toBe(false);
    });
  });

  it("rejects duplicate page items and cursors without items", () => {
    expect(
      listResult.safeParse({
        items: [managed, managed],
        method: "connection.list",
      }).success,
    ).toBe(false);
    expect(
      listResult.safeParse({
        items: [],
        method: "connection.list",
        nextCursor: "connection_01",
      }).success,
    ).toBe(false);
    expect(
      listResult.parse({
        items: [managed, systemDefault],
        method: "connection.list",
      }).items,
    ).toHaveLength(2);
  });
});
