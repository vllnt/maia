import { it } from "@effect/vitest";
import {
  DEFAULT_SESSION_SPAWN_CAPS,
  SESSION_ROLE_OPERATIONS,
  type SessionToolsSetPreviewResult,
  type SessionToolsShowResult,
  workerToolDefinitions,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type ConversationWakeSink,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../../harness/conversation/index.js";
import { PREVIEW_TTL_MS } from "../../session/preview-proof/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import { vendorExecutorRegistry } from "../../testing/fake-runtimes/index.js";
import { errorOf } from "../testing/board-session.js";
import { driver, sessionOf, setGuards } from "../testing/orchestrator.js";
import {
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "../testing/session-principal.js";
import {
  actorId,
  type Fixture,
  HANG_GUARD_MS,
  options,
  refusal,
  seedReadySession,
  seedRunningTurnWithQueue,
  serveClient,
} from "../testing/session-turn-fixture.js";

const CORE = ["context_show", "session_tools_show"];
const DEFAULT_TOOLS = [
  ...CORE,
  "inbox_post",
  "secret_request",
  "secret_reference",
  "secret_http",
].toSorted();
const CHILD_TOOLS = [
  "session_show",
  "session_start",
  "session_stop",
  "turn_send",
  "turn_show",
];

type Launch = {
  readonly connectionId: string;
  readonly mcpServers?: readonly string[];
  readonly role?: "orchestrator";
  readonly tools?: readonly ("board" | "mailbox")[];
};

/** A launched Session bound to a Connection of the executor, created by the operator: a worker unless it names the orchestrator role. */
const launchedOn = (
  fixture: Fixture,
  commandId: string,
  { connectionId, role, ...selection }: Launch,
) =>
  Effect.gen(function* () {
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        ...selection,
        commandId,
        connectionId,
        expectedRevision: "0",
        ...(role === undefined
          ? { role: "worker" as const }
          : { labels: { owner: commandId }, role }),
        workspaceId: fixture.workspaceId,
      },
    });
    const sessionId = sessionOf({ result: created }).id;
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), connectionId, sessionId };
  });

const tools = (
  fixture: Fixture,
  session: { readonly credential: Uint8Array },
  load?: SessionToolsShowResult["loaded"],
) =>
  fixture
    .asSession(session.credential, {
      method: "session.tools.show",
      parameters: load === undefined ? {} : { load },
    })
    .pipe(
      Effect.flatMap((answer) =>
        answer.ok && answer.result.method === "session.tools.show"
          ? Effect.succeed(answer.result)
          : Effect.die("Expected the Session's tools."),
      ),
    );

/** The operator's read of a named Session's tools. */
const operatorTools = (fixture: Fixture, sessionId: string) =>
  fixture
    .operator({ method: "session.tools.show", parameters: { sessionId } })
    .pipe(
      Effect.flatMap((result) =>
        result.method === "session.tools.show"
          ? Effect.succeed(result)
          : Effect.die("Expected the Session's tools."),
      ),
    );

const groups = (shown: SessionToolsShowResult) =>
  shown.offered.map(({ group }) => group);

type Credentialed = Parameters<typeof driver>[1];

/** An orchestrator child of `parent` on the same Connection, created with the parent's credential, running, with its own credential. */
const childOf = (
  fixture: Fixture,
  parent: Credentialed & { readonly connectionId: string },
  commandId: string,
) =>
  Effect.gen(function* () {
    const { connectionId } = parent;
    const child = yield* driver(fixture, parent).create(commandId, {
      connectionId,
      role: "orchestrator",
    });
    fixture.run(child.id);
    return { ...(yield* fixture.launch(child.id)), connectionId };
  });

/** The error code of a child the Session asks for and the Node refuses. */
const refusedChild = (fixture: Fixture, session: Credentialed) =>
  errorOf(
    fixture.asSession(session.credential, {
      method: "session.create",
      parameters: {
        commandId: "command_refused",
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
      },
    }),
  );

/** A person lowers the Node's spawn depth cap: preview, then confirmation of that preview. */
const setSpawnDepthCap = (fixture: Fixture, depth: number) =>
  Effect.gen(function* () {
    const minted = yield* fixture.operator({
      method: "session.spawn-caps.preview",
      parameters: {
        caps: { ...DEFAULT_SESSION_SPAWN_CAPS, depth },
        commandId: "command_caps",
        expectedRevision: "0",
      },
    });
    if (minted.method !== "session.spawn-caps.preview")
      return yield* Effect.die("Expected a spawn caps preview.");
    const { current: _current, method: _method, ...parameters } = minted;
    return yield* fixture.operator({
      method: "session.spawn-caps.confirm",
      parameters,
    });
  });

/** A person registers the MCP server `echo`: preview, then confirmation of that preview. */
const registerEcho = (fixture: Fixture) =>
  Effect.gen(function* () {
    const change = {
      kind: "add" as const,
      server: {
        name: "echo",
        transport: {
          args: [],
          command: "/opt/echo/bin/echo-mcp",
          kind: "stdio" as const,
        },
      },
    };
    const minted = yield* fixture.operator({
      method: "mcp.servers.change.preview",
      parameters: { change, commandId: "command_echo" },
    });
    if (minted.method !== "mcp.servers.change.preview")
      return yield* Effect.die("Expected an MCP server preview.");
    return yield* fixture.operator({
      method: "mcp.servers.change.confirm",
      parameters: {
        change,
        commandId: "command_echo",
        inputDigest: minted.inputDigest,
        proof: minted.proof,
      },
    });
  });

const toolConfirmationOf = ({
  current: _current,
  method: _method,
  ...parameters
}: SessionToolsSetPreviewResult) => parameters;

const toolRefreshRuntime = Effect.gen(function* () {
  const firstPrompt = yield* Deferred.make<string>();
  const running = yield* Deferred.make<true>();
  const release = yield* Deferred.make<true>();
  const interrupting = yield* Deferred.make<true>();
  const idle = yield* Deferred.make<true>();
  const nextPrompt = yield* Deferred.make<string>();
  const replaced = yield* Deferred.make<true>();
  const attempts: string[] = [];
  const adopted: string[] = [];
  let dispatched = false;
  let wakeSink: ConversationWakeSink | undefined;
  const runtime =
    yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
      {
        executableVersion: "0.153.4",
        openConversation: ({ activation, wakes }) =>
          Effect.gen(function* () {
            const { executor, request } = activation;
            wakeSink = wakes;
            const attempt = `${request.kind}:${executor.mcpServers?.map(({ name }) => name).join(",") ?? ""}`;
            attempts.push(attempt);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                attempts.push(`closed:${attempt}`);
              }),
            );
            if (request.kind === "resume")
              yield* Deferred.succeed(replaced, true);
            return {
              binding: {
                runtimeSessionId: "runtime_tools",
                runtimeThreadId: "thread_tools",
              },
              failure: Effect.never,
              prompt: ({ adopt, message, requestId }) => {
                if (adopt !== undefined) adopted.push(adopt);
                return Deferred.succeed(
                  request.kind === "start" ? firstPrompt : nextPrompt,
                  message,
                ).pipe(
                  Effect.as({
                    interrupt: Deferred.succeed(interrupting, true).pipe(
                      Effect.asVoid,
                    ),
                    requestId,
                    settled: (request.kind === "start"
                      ? Deferred.await(release)
                      : Effect.void
                    ).pipe(Effect.as({ responseText: "Done" })),
                  }),
                );
              },
            };
          }),
        runtimeName: "tool_refresh_test",
      },
      { requestIdFor: (turnId) => `request.${turnId}` },
    );
  const executors = vendorExecutorRegistry({
    ...runtime,
    activateSession: (activation) =>
      runtime.activateSession({
        ...activation,
        turns: {
          ...activation.turns,
          claimNext: (refuseWhen, adoptedTurnId) =>
            activation.turns.claimNext(refuseWhen, adoptedTurnId).pipe(
              Effect.tap((turn) =>
                Effect.gen(function* () {
                  if (turn !== undefined) dispatched = true;
                  else if (dispatched) yield* Deferred.succeed(idle, true);
                }),
              ),
            ),
          onStarted: (turn) =>
            activation.turns
              .onStarted(turn)
              .pipe(
                Effect.andThen(Deferred.succeed(running, true)),
                Effect.asVoid,
              ),
        },
      }),
  });
  return {
    adopted,
    attempts,
    executors,
    firstPrompt,
    idle,
    interrupting,
    nextPrompt,
    release,
    replaced,
    reportSelfWake: Effect.sync(() =>
      wakeSink?.({
        adopted: true,
        key: "native-loop",
        text: "Background wake",
      }),
    ),
    running,
  };
});

const sendToolTestTurn = (fixture: Fixture, sessionId: string, text: string) =>
  Effect.gen(function* () {
    const shown = yield* fixture.operator({
      method: "session.show",
      parameters: { sessionId },
    });
    return yield* fixture.operator({
      method: "turn.send",
      parameters: {
        commandId: `command_tools_${text}`,
        expectedRevision: sessionOf({ result: shown }).revision,
        input: { text, type: "text" },
        sessionId,
      },
    });
  });

const toolRefreshFixture = (probe: Effect.Success<typeof toolRefreshRuntime>) =>
  Effect.gen(function* () {
    const fixture = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
      executors: probe.executors,
    });
    yield* registerEcho(fixture);
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        commandId: "command_refresh_create",
        connectionId: yield* fixture.connection(3, {
          executor: "claude-code",
        }),
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
      },
    });
    return { fixture, sessionId: sessionOf({ result: created }).id };
  });

const setRefreshTools = (fixture: Fixture, sessionId: string) =>
  Effect.gen(function* () {
    const preview = yield* fixture.operator({
      method: "session.tools.set.preview",
      parameters: {
        change: { mcpServers: ["echo"], tools: ["mailbox"] },
        commandId: "command_refresh_tools",
        sessionId,
      },
    });
    if (preview.method !== "session.tools.set.preview")
      return yield* Effect.die("Expected a tool set preview.");
    return yield* fixture.operator({
      method: "session.tools.set.confirm",
      parameters: toolConfirmationOf(preview),
    });
  });

const gatewayForTools = Effect.fn("SessionTools.gatewayForTest")(function* (
  fixture: Fixture,
) {
  const created = yield* fixture.operator({
    method: "connection.gateway.create",
    parameters: {
      apiKey: "example_gateway_key_" + "01020304",
      baseUrl: "https://gateway.example.com",
      commandId: "command_tools_gateway",
      maxConcurrentSessions: 1,
      name: "gateway",
    },
  });
  if (created.method !== "connection.gateway.create")
    return yield* Effect.die("Expected a gateway Connection.");
  const { connectionId } = created.connection;
  yield* grantConnectionToProject(fixture.database, {
    actorId,
    connectionId,
    projectId: fixture.projectId,
  });
  return connectionId;
});

describe("changing a Session's saved tools", () => {
  it.effect(
    "refreshes a parked vendor runtime before another user turn is queued",
    () =>
      Effect.gen(function* () {
        const probe = yield* toolRefreshRuntime;
        const { fixture, sessionId } = yield* toolRefreshFixture(probe);
        yield* sendToolTestTurn(fixture, sessionId, "first");
        yield* Deferred.await(probe.running);
        yield* Deferred.succeed(probe.release, true);
        yield* Deferred.await(probe.idle);
        yield* TestClock.adjust(0);
        yield* setRefreshTools(fixture, sessionId);
        yield* Deferred.await(probe.replaced);
        expect(probe.attempts).toEqual([
          "start:",
          "closed:start:",
          "resume:echo",
        ]);
        expect(yield* Deferred.isDone(probe.nextPrompt)).toBe(false);
      }).pipe(Effect.scoped),
    HANG_GUARD_MS,
  );

  it.effect(
    "closes the old vendor runtime and uses the new MCP set for the queued turn",
    () =>
      Effect.gen(function* () {
        const probe = yield* toolRefreshRuntime;
        const { fixture, sessionId } = yield* toolRefreshFixture(probe);
        yield* sendToolTestTurn(fixture, sessionId, "first");
        expect(yield* Deferred.await(probe.firstPrompt)).toContain("first");
        yield* Deferred.await(probe.running);
        yield* sendToolTestTurn(fixture, sessionId, "second");
        yield* setRefreshTools(fixture, sessionId);
        yield* probe.reportSelfWake;
        expect(probe.attempts).toEqual(["start:"]);
        yield* Deferred.succeed(probe.release, true);
        expect(yield* Deferred.await(probe.nextPrompt)).toContain("second");
        expect(probe.adopted).toEqual(["native-loop"]);
        expect(probe.attempts).toEqual([
          "start:",
          "closed:start:",
          "resume:echo",
        ]);
      }).pipe(Effect.scoped),
    HANG_GUARD_MS,
  );

  it.effect(
    "keeps the old vendor tool selection through native interrupt settlement",
    () =>
      Effect.gen(function* () {
        const probe = yield* toolRefreshRuntime;
        const { fixture, sessionId } = yield* toolRefreshFixture(probe);
        yield* sendToolTestTurn(fixture, sessionId, "first");
        yield* Deferred.await(probe.running);
        const { activeTurn } = yield* fixture.database.readTurnQueue(sessionId);
        if (activeTurn === undefined)
          return yield* Effect.die("Expected a running turn.");
        const updated = yield* setRefreshTools(fixture, sessionId);
        const interrupt = yield* fixture
          .operator({
            method: "turn.interrupt",
            parameters: {
              commandId: "command_refresh_interrupt",
              expectedRevision: sessionOf({ result: updated }).revision,
              turnId: activeTurn.id,
            },
          })
          .pipe(Effect.forkScoped);
        yield* Effect.raceFirst(
          Deferred.await(probe.interrupting),
          Fiber.join(interrupt).pipe(
            Effect.andThen(
              Effect.die("The interrupt settled without reaching the runtime."),
            ),
          ),
        );
        expect(
          yield* fixture.database.readSessionWorkerToolSelection(sessionId),
        ).toEqual({});
        expect(probe.attempts).toEqual(["start:"]);
        yield* Deferred.succeed(probe.release, true);
        yield* Fiber.join(interrupt);
        yield* sendToolTestTurn(fixture, sessionId, "second");
        expect(yield* Deferred.await(probe.nextPrompt)).toContain("second");
        expect(
          yield* fixture.database.readSessionWorkerToolSelection(sessionId),
        ).toEqual({ mcpServers: ["echo"], tools: ["mailbox"] });
      }).pipe(Effect.scoped),
    HANG_GUARD_MS,
  );

  it.effect.each([undefined, "pi"] as const)(
    "previews without writing, then confirms once and preserves the active turn's selection (executor %s)",
    (executor) =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const client = yield* serveClient(fixture);
        const sessionId = yield* seedReadySession(
          fixture,
          executor === undefined
            ? {}
            : { connectionId: yield* gatewayForTools(fixture), executor },
        );
        const [running = "", queued = ""] = yield* seedRunningTurnWithQueue(
          fixture,
          sessionId,
          2,
        );
        const preview = yield* Effect.promise(() =>
          client.call(
            "session.tools.set.preview",
            {
              change: { mcpServers: [], tools: ["mailbox"] },
              commandId: "command_set_tools",
              sessionId,
            },
            options(),
          ),
        );
        const confirmation = toolConfirmationOf(preview);
        expect(preview.current).toEqual({});
        expect(
          yield* fixture.database.readSessionToolSelection(sessionId),
        ).toBeUndefined();
        const confirm = () =>
          client.call("session.tools.set.confirm", confirmation, options());
        const completed = yield* Effect.promise(confirm);
        expect(completed).toMatchObject({
          delivery: "new",
          receipt: {
            method: "session.tools.set.confirm",
            target: { id: sessionId, type: "session" },
          },
          session: { mcpServers: [], tools: ["mailbox"] },
        });
        expect(yield* Effect.promise(confirm)).toMatchObject({
          delivery: "duplicate",
          receipt: completed.receipt,
        });
        const shown = yield* Effect.promise(() =>
          client.showSession({ sessionId }, options()),
        );
        expect(shown.session.tools).toEqual(["mailbox"]);
        expect(
          yield* fixture.database.readSessionWorkerToolSelection(sessionId),
        ).toEqual({});
        expect(
          yield* fixture.database.claimSessionToolRefresh(sessionId, {
            toolSelectionRevision: "0",
          }),
        ).toBeUndefined();
        expect(
          yield* fixture.database.claimNextQueuedTurn(sessionId),
        ).toBeUndefined();
        yield* fixture.database.completeTurn({
          responseText: "First reply",
          turnId: running,
        });
        expect(
          yield* fixture.database.claimSessionToolRefresh(sessionId, {
            stopRevision: "1",
            toolSelectionRevision: "0",
          }),
        ).toBeUndefined();
        expect(
          yield* fixture.database.claimNextQueuedTurn(sessionId),
        ).toMatchObject({ id: queued });
        expect(
          yield* fixture.database.readSessionWorkerToolSelection(sessionId),
        ).toEqual({
          mcpServers: [],
          tools: ["mailbox"],
        });
        const events = yield* fixture.database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId,
        });
        expect(
          events.items.filter(
            (event) => event.eventType === "session.tools.changed",
          ),
        ).toMatchObject([{ payload: { mcpServers: [], tools: ["mailbox"] } }]);
        const reopened = yield* fixture.restart;
        expect(yield* reopened.readSessionToolSelection(sessionId)).toEqual({
          mcpServers: [],
          tools: ["mailbox"],
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses stale revisions and proofs for a different change, actor, or registry revision",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const { credential } = yield* launchedOn(
          fixture,
          "command_tool_worker",
          { connectionId },
        );
        const created = yield* fixture.operator({
          method: "session.create",
          parameters: {
            commandId: "command_tool_session",
            connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        });
        const { id: sessionId } = sessionOf({ result: created });
        const client = yield* serveClient(fixture);
        const preview = (
          commandId: string,
          mcpServers: readonly string[] = ["echo"],
        ) =>
          client.call(
            "session.tools.set.preview",
            {
              change: { mcpServers },
              commandId,
              sessionId,
            },
            options(),
          );
        const unknown = yield* refusal(() =>
          preview("command_unknown_server", ["missing"]),
        );
        expect(unknown.remoteError?.code).toBe("configuration_invalid");
        const valid = toolConfirmationOf(
          yield* Effect.promise(() => preview("command_edit_tools")),
        );
        const stale = toolConfirmationOf(
          yield* Effect.promise(() => preview("command_stale_tools")),
        );
        const confirm = (parameters: typeof valid) =>
          client.call("session.tools.set.confirm", parameters, options());
        const tampered = yield* refusal(() =>
          confirm({ ...valid, change: { mcpServers: [] } }),
        );
        expect(tampered.remoteError?.code).toBe("storage_conflict");
        expect(
          yield* Effect.flip(
            fixture.asSession(credential, {
              method: "session.tools.set.confirm",
              parameters: valid,
            }),
          ),
        ).toMatchObject({ code: "role_denied" });
        const otherActor = yield* Effect.flip(
          fixture.database.confirmSessionTools({
            actorId: "actor_other",
            parameters: valid,
          }),
        );
        expect(otherActor.code).toBe("storage_conflict");
        expect(
          (yield* Effect.promise(() => confirm(valid))).session.mcpServers,
        ).toEqual(["echo"]);
        expect((yield* refusal(() => confirm(stale))).remoteError?.code).toBe(
          "storage_conflict",
        );

        const oldServer = toolConfirmationOf(
          yield* Effect.promise(() => preview("command_old_server")),
        );
        yield* Effect.sync(() =>
          fixture.raw
            .prepare(
              "UPDATE mcp_servers SET revision = revision + 1 WHERE name = ?",
            )
            .run("echo"),
        );
        expect(
          (yield* refusal(() => confirm(oldServer))).remoteError?.code,
        ).toBe("storage_conflict");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a confirmation on expiry without changing the saved set",
    () =>
      Effect.gen(function* () {
        const { database, ...fixture } = yield* sessionPrincipalFixture;
        const sessionId = yield* seedReadySession({ database, ...fixture });
        const preview = yield* database.previewSessionTools({
          actorId,
          parameters: {
            change: { tools: [] },
            commandId: "command_expiring_tools",
            sessionId,
          },
        });
        yield* TestClock.adjust(PREVIEW_TTL_MS);
        const refused = yield* Effect.flip(
          database.confirmSessionTools({
            actorId,
            parameters: toolConfirmationOf(preview),
          }),
        );
        expect(refused.code).toBe("storage_conflict");
        expect(
          yield* database.readSessionToolSelection(sessionId),
        ).toBeUndefined();
      }).pipe(Effect.scoped),
  );
});

describe("the tools the Node shows a Session", () => {
  it.effect(
    "starts a Session created with a tool set with exactly those groups and MCP servers",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const created = yield* fixture.operator({
          method: "session.create",
          parameters: {
            commandId: "command_set",
            connectionId,
            expectedRevision: "0",
            mcpServers: ["echo"],
            role: "worker",
            tools: ["board"],
            workspaceId: fixture.workspaceId,
          },
        });
        const sessionId = sessionOf({ result: created }).id;
        const details = yield* fixture.operator({
          method: "session.show",
          parameters: { sessionId },
        });
        expect(sessionOf({ result: details })).toMatchObject({
          mcpServers: ["echo"],
          tools: ["board"],
        });
        const listed = yield* fixture.operator({
          method: "session.list",
          parameters: { projectId: fixture.projectId },
        });
        expect(listed).toMatchObject({
          items: [{ id: sessionId, mcpServers: ["echo"], tools: ["board"] }],
        });
        fixture.run(sessionId);
        const shown = yield* tools(fixture, yield* fixture.launch(sessionId));
        expect(shown.loaded).toEqual(["board", "core"]);
        expect(shown.mcpServers).toEqual(["echo"]);
        expect(shown.tools).toHaveLength(CORE.length + 12);
        expect(shown.tools).toContain("board_task_claim");
        expect(groups(shown)).not.toContain("board");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a Session's child any MCP server the Session's own selection lacks",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const bare = yield* launchedOn(fixture, "command_bare", {
          connectionId,
          role: "orchestrator",
        });
        expect(
          yield* errorOf(
            driver(fixture, bare).create("command_widen", {
              connectionId,
              mcpServers: ["echo"],
            }),
          ),
        ).toBe("configuration_invalid");
        const holder = yield* launchedOn(fixture, "command_holder", {
          connectionId,
          mcpServers: ["echo"],
          role: "orchestrator",
        });
        const child = yield* driver(fixture, holder).create("command_pass", {
          connectionId,
          mcpServers: ["echo"],
        });
        expect(
          yield* fixture.database.readSessionToolSelection(child.id),
        ).toEqual({ mcpServers: ["echo"] });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a switched Session's tool groups and MCP servers on its successor",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const source = yield* launchedOn(fixture, "command_source", {
          connectionId: yield* fixture.connection(3, {
            executor: "claude-code",
          }),
          mcpServers: ["echo"],
          tools: ["board"],
        });
        const target = {
          connectionId: yield* fixture.connection(3),
          executor: "codex-cli",
        };
        const minted = yield* fixture.operator({
          method: "session.switch.preview",
          parameters: {
            commandId: "command_switch",
            sessionId: source.sessionId,
            target,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Expected a switch preview.");
        const { method: _method, path: _path, ...parameters } = minted;
        const switched = yield* fixture.operator({
          method: "session.switch.confirm",
          parameters,
        });
        if (switched.method !== "session.switch.confirm")
          return yield* Effect.die("Expected a switch confirmation.");
        expect(
          yield* fixture.database.readSessionToolSelection(switched.session.id),
        ).toEqual({ mcpServers: ["echo"], tools: ["board"] });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "starts a worker with inbox and secrets and loads another group on request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        const start = yield* tools(fixture, worker);
        expect(start.tools.toSorted()).toEqual(DEFAULT_TOOLS);
        expect(groups(start)).toEqual([
          "board",
          "browser",
          "fork",
          "goals",
          "mailbox",
          "pages",
          "project",
          "pulls",
          "routines",
          "runtime",
          "triggers",
        ]);
        const loaded = yield* tools(fixture, worker, ["board", "spawn"]);
        expect(loaded.loaded).toEqual(["board", "inbox", "secrets"]);
        expect(loaded.unavailable).toEqual(["spawn"]);
        expect(loaded.tools).toHaveLength(DEFAULT_TOOLS.length + 12);
        expect(loaded.tools).toContain("board_task_claim");
        expect(loaded.tools).not.toContain("session_create");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows every tool of the role to a Session whose executor lists tools once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        const shown = yield* tools(fixture, worker);
        expect(shown.tools).toEqual(
          workerToolDefinitions().map(({ name }) => name),
        );
        expect(shown.offered).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows child creation to an orchestrator under the default guard, and never once the depth guard stops it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const admitted = yield* tools(fixture, lead);
        expect(admitted.tools).toContain("session_create");
        expect(admitted.tools).toEqual(expect.not.arrayContaining(CHILD_TOOLS));
        expect(groups(admitted)).not.toContain("children");
        yield* setGuards(fixture, { maxDepth: 1 });
        const stopped = yield* tools(fixture, lead, ["spawn"]);
        expect(stopped.tools).not.toContain("session_create");
        expect(stopped.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, lead)).toBe("guard_depth_exceeded");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never shows child creation to a Session the spawn depth cap stops, though the depth guard admits a child",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setSpawnDepthCap(fixture, 1);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        expect((yield* tools(fixture, lead)).tools).toContain("session_create");
        const child = yield* childOf(fixture, lead, "command_child");
        const capped = yield* tools(fixture, child, ["spawn"]);
        expect(capped.tools).not.toContain("session_create");
        expect(capped.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, child)).toBe(
          "spawn_depth_exceeded",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows child creation down to spawn depth 2 under the defaults and never at spawn depth 3",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(4, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const first = yield* childOf(fixture, lead, "command_first");
        const second = yield* childOf(fixture, first, "command_second");
        expect((yield* tools(fixture, second)).tools).toContain(
          "session_create",
        );
        const third = yield* childOf(fixture, second, "command_third");
        const deepest = yield* tools(fixture, third, ["spawn"]);
        expect(deepest.tools.toSorted()).toEqual(DEFAULT_TOOLS);
        expect(deepest.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, third)).toBe(
          "spawn_depth_exceeded",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the tools that drive a child while one lives and offers them once it stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const child = yield* driver(fixture, lead).create("command_child", {
          connectionId,
          role: "orchestrator",
        });
        const live = yield* tools(fixture, lead);
        expect(live.tools).toEqual(expect.arrayContaining(CHILD_TOOLS));
        expect(groups(live)).toContain("goals");

        fixture.run(child.id);
        const inner = yield* fixture.launch(child.id);
        const leaf = yield* tools(fixture, inner, ["spawn"]);
        expect(leaf.tools.toSorted()).toEqual(DEFAULT_TOOLS);
        expect(leaf.unavailable).toEqual(["spawn"]);

        const current = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: child.id },
          }),
        );
        yield* fixture.asSession(lead.credential, {
          method: "session.stop",
          parameters: {
            commandId: "command_child_stop",
            expectedRevision: current.revision,
            sessionId: child.id,
          },
        });
        const after = yield* tools(fixture, lead);
        expect(after.tools).toEqual(expect.not.arrayContaining(CHILD_TOOLS));
        expect(groups(after)).toEqual(
          expect.arrayContaining(["children", "goals"]),
        );
        const again = yield* tools(fixture, lead, ["children"]);
        expect(again.tools).toEqual(expect.arrayContaining(CHILD_TOOLS));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves the role gate to answer a call to a tool the list does not show",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        expect((yield* tools(fixture, worker)).tools).not.toContain(
          "session_list",
        );
        expect(SESSION_ROLE_OPERATIONS.worker).toContain("session.list");
        expect(
          yield* fixture.asSession(worker.credential, {
            method: "session.list",
            parameters: {},
          }),
        ).toMatchObject({ ok: true, result: { method: "session.list" } });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows an operator the tools a default Session starts with, as its own read does",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(fixture, "command_default", {
          connectionId,
        });
        const shown = yield* operatorTools(fixture, worker.sessionId);
        expect(shown.source).toBe("node-defaults");
        expect(shown.tools.toSorted()).toEqual(DEFAULT_TOOLS);
        expect(shown).toEqual(yield* tools(fixture, worker));
      }).pipe(Effect.scoped),
  );

  it.effect("shows an operator exactly a saved selection, marked saved", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const connectionId = yield* fixture.connection(3, {
        executor: "codex-cli",
      });
      const worker = yield* launchedOn(fixture, "command_saved", {
        connectionId,
        tools: ["board"],
      });
      const shown = yield* operatorTools(fixture, worker.sessionId);
      expect(shown).toMatchObject({
        loaded: ["board", "core"],
        offered: [],
        source: "saved",
      });
      expect(shown.tools).not.toContain("inbox_post");
      expect(shown.tools).toContain("board_task_claim");
      expect(shown).toEqual(yield* tools(fixture, worker));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses an operator read that names no Session, and a Session naming another",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        expect(
          yield* Effect.flip(
            fixture.operator({ method: "session.tools.show", parameters: {} }),
          ).pipe(Effect.map(({ code }) => code)),
        ).toBe("configuration_invalid");
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const first = yield* launchedOn(fixture, "command_first", {
          connectionId,
        });
        const second = yield* launchedOn(fixture, "command_second", {
          connectionId,
        });
        expect(
          yield* errorOf(
            fixture.asSession(first.credential, {
              method: "session.tools.show",
              parameters: { sessionId: second.sessionId },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* fixture.asSession(first.credential, {
            method: "session.tools.show",
            parameters: { sessionId: first.sessionId },
          }),
        ).toMatchObject({ ok: true, result: { source: "node-defaults" } });
      }).pipe(Effect.scoped),
  );
});
