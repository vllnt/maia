import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionGrantFixture } from "../../../../testing/session-grants.js";
import {
  actorId,
  autoCreate,
  createConnection,
  createGateway,
  createSession,
  registerWorkspace,
  run,
  startSession,
  withDatabase,
} from "../testing/executor-fixture.js";

describe("vendor executor Session bindings", () => {
  it("binds an executor kind to the least used free account, once, and counts only live Sessions as full", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const busy = await createConnection(database, { name: "codex-busy" });
      const light = await createConnection(database, { name: "codex-light" });
      const signedOut = await createConnection(database, {
        name: "codex-out",
      });
      const at = new Date().toISOString();
      await run(
        database.recordConnectionUsage(busy.connectionId, {
          checkedAt: at,
          windows: [{ id: "secondary", kind: "weekly", usedPercent: 80 }],
        }),
      );
      await run(
        database.recordConnectionUsage(light.connectionId, {
          checkedAt: at,
          windows: [{ id: "secondary", kind: "weekly", usedPercent: 10 }],
        }),
      );
      await run(
        database.recordConnectionUsage(signedOut.connectionId, {
          checkedAt: at,
          unavailable: { reason: "signed_out" },
          windows: [],
        }),
      );
      const first = await autoCreate(database, workspaceId, "command_auto_1");
      expect(first.session.executor?.connectionId).toBe(light.connectionId);
      const replay = await autoCreate(database, workspaceId, "command_auto_1");
      expect(replay.delivery).toBe("duplicate");
      expect(replay.session).toEqual(first.session);
      const second = await autoCreate(database, workspaceId, "command_auto_2");
      expect(second.session.executor?.connectionId).toBe(busy.connectionId);
      const unstarted = await autoCreate(
        database,
        workspaceId,
        "command_auto_3",
      );
      expect(unstarted.session.executor?.connectionId).toBe(light.connectionId);
      await startSession(database, first.session.id, "command_auto_1_start");
      await startSession(database, second.session.id, "command_auto_2_start");
      await expect(
        startSession(database, unstarted.session.id, "command_auto_3_start"),
      ).rejects.toMatchObject({
        code: "saturated",
        retryable: true,
        saturation: "account",
      });
      await expect(
        autoCreate(database, workspaceId, "command_auto_4"),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining(
          "(codex-busy: full 1/1, codex-light: full 1/1, codex-out: signed out). Stop a finished Session, add an account with 'maia login codex --name <name>', or raise a cap with 'maia connection capacity set'.",
        ),
        retryable: true,
        saturation: "account",
      });
      await expect(
        createSession(database, {
          commandId: "command_auto_claude",
          executor: "claude-code",
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "resource_not_found",
        message: expect.stringContaining("maia login claude"),
      });
    });
  });

  it("counts started Sessions and refuses accounts that need a person", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const first = await createConnection(database, { name: "codex-a" });
      const second = await createConnection(database, { name: "codex-b" });
      const created = await autoCreate(database, workspaceId, "command_run_1");
      expect(created.session.executor?.connectionId).toBe(first.connectionId);
      await startSession(database, created.session.id, "command_run_start");
      const next = await autoCreate(database, workspaceId, "command_run_2");
      expect(next.session.executor?.connectionId).toBe(second.connectionId);
      const events = await run(
        database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 2,
          sessionId: next.session.id,
        }),
      );
      expect(events.items[0]?.payload).toMatchObject({
        executor: { connectionId: second.connectionId, kind: "codex-cli" },
      });
    });
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const account = await createConnection(database, { name: "codex-off" });
      await run(
        database.recordConnectionUsage(account.connectionId, {
          checkedAt: new Date().toISOString(),
          unavailable: { reason: "signed_out" },
          windows: [],
        }),
      );
      await expect(
        autoCreate(database, workspaceId, "command_off"),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("--refresh"),
        retryable: false,
      });
    });
  });
});

describe("gateway Connection Session bindings", () => {
  it("refuses a host-authority Session on a named gateway at create", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const gateway = await createGateway(database);
      await expect(
        createSession(database, {
          commandId: "command_gw_host",
          connectionId: gateway.connectionId,
          executor: "claude-code",
          hostAuthority: true,
          model: "anthropic/claude-sonnet-4.5",
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("system-default account"),
      });
    });
  });

  it("binds the named executor and model, never auto-selects a gateway, and keeps the cap", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const gateway = await createGateway(database);
      expect(gateway).toMatchObject({
        executor: "gateway",
        gateway: { baseUrl: "https://gateway.example.com" },
      });
      await expect(
        createSession(database, {
          commandId: "command_gw_no_kind",
          connectionId: gateway.connectionId,
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("--harness"),
      });
      const input = {
        commandId: "command_gw_claude",
        connectionId: gateway.connectionId,
        executor: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
        workspaceId,
      } as const;
      const created = await createSession(database, input);
      expect(created.session.executor).toEqual({
        connectionId: gateway.connectionId,
        kind: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      const replay = await createSession(database, input);
      expect(replay.delivery).toBe("duplicate");
      await expect(
        createSession(database, { ...input, model: "openai/gpt-5" }),
      ).rejects.toMatchObject({ code: "storage_conflict" });
      const codex = await createSession(database, {
        commandId: "command_gw_codex",
        connectionId: gateway.connectionId,
        executor: "codex-cli",
        workspaceId,
      });
      expect(codex.session.executor).toEqual({
        connectionId: gateway.connectionId,
        kind: "codex-cli",
      });
      await expect(
        autoCreate(database, workspaceId, "command_gw_auto"),
      ).rejects.toMatchObject({ code: "resource_not_found" });
      await startSession(database, created.session.id, "command_gw_start");
      await expect(
        startSession(database, codex.session.id, "command_gw_start_2"),
      ).rejects.toMatchObject({ code: "saturated" });
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(created.session.executor);
    });
  });

  it("refuses another executor on a vendor account and a disabled gateway", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const vendor = await createConnection(database);
      await expect(
        createSession(database, {
          commandId: "command_vendor_kind",
          connectionId: vendor.connectionId,
          executor: "claude-code",
          workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
      const gateway = await createGateway(database);
      await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: "command_gw_disable",
            connectionId: gateway.connectionId,
            expectedRevision: "1",
            state: "disabled",
          },
        }),
      );
      await expect(
        createSession(database, {
          commandId: "command_gw_disabled",
          connectionId: gateway.connectionId,
          executor: "codex-cli",
          workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
    });
  });
});

type GrantFixture = Effect.Success<typeof sessionGrantFixture>;

/** Binds a Session to a codex account and starts it, so the next one sees the load. */
const bindAndStart = (fixture: GrantFixture) =>
  Effect.gen(function* () {
    const created = yield* fixture.create();
    yield* fixture.start(created.session.id);
    return created.session.executor?.connectionId ?? "";
  });

/** A rotate pool of two accounts of two Sessions each, and an unpooled spare. */
const pooledFixture = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const a = yield* fixture.connect("codex-a");
  const b = yield* fixture.connect("codex-b");
  yield* fixture.connect("codex-spare");
  yield* fixture.pool("rotate", [a, b]);
  return { ...fixture, a, b };
});

it.effect(
  "rotates a pool past two Sessions per provider and stops at its caps",
  () =>
    Effect.gen(function* () {
      const fixture = yield* pooledFixture;
      const bound = yield* Effect.forEach(Array.from({ length: 4 }), () =>
        bindAndStart(fixture),
      );
      expect(bound.toSorted()).toEqual(
        [fixture.a, fixture.a, fixture.b, fixture.b].toSorted(),
      );
      expect(yield* Effect.flip(fixture.create())).toMatchObject({
        code: "saturated",
        message: expect.not.stringContaining("codex-spare"),
        saturation: "account",
      });
    }).pipe(Effect.scoped),
);

it.effect("keeps a concurrent burst inside the pool and its caps", () =>
  Effect.gen(function* () {
    const fixture = yield* pooledFixture;
    const { a, b } = fixture;
    const outcomes = yield* Effect.forEach(
      Array.from({ length: 8 }),
      () =>
        bindAndStart(fixture).pipe(
          Effect.match({
            onFailure: (error) => ({ code: error.code }),
            onSuccess: (connectionId) => ({ connectionId }),
          }),
        ),
      { concurrency: "unbounded" },
    );
    const bound = outcomes.flatMap((outcome) =>
      "connectionId" in outcome ? [outcome.connectionId] : [],
    );
    const refusals = outcomes.flatMap((outcome) =>
      "code" in outcome ? [outcome.code] : [],
    );
    const onAccount = (connectionId: string) =>
      bound.filter((value) => value === connectionId).length;
    expect(bound).toHaveLength(4);
    expect(onAccount(a)).toBe(2);
    expect(onAccount(b)).toBe(2);
    expect(refusals).toEqual(Array.from({ length: 4 }, () => "saturated"));
  }).pipe(Effect.scoped),
);
