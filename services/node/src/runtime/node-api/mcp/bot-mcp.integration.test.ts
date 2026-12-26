import {
  botToolDefinitions,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_MCP_PATH,
  NODE_API_PRINCIPAL_HEADER,
} from "@maiaos/protocol";
import { Effect, Logger, References, type Scope, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeApprovalService } from "../../../approval/index.js";
import { makeInboxService } from "../../../inbox/index.js";
import { makePrincipalDatabaseOperations } from "../../../principal/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { freePort } from "../../../testing/processes/index.js";
import { makeNodeRuntimeError } from "../../errors/index.js";
import { NodeApiServer } from "../index.js";
import { localNodeErrorResponse } from "../request/index.js";
import { token as operatorToken } from "../testing/observation-socket.js";
import { input } from "../testing/server-fixture.js";

import { makeBotMcp } from "./bot-mcp.js";

// B3: a bot principal reaches the Node over Streamable HTTP with its own
// token. The server is the real Node API server with the real principal store
// over an in-memory database. The client is a hand-written JSON-RPC peer that
// speaks the stateless 2026-07-28 revision, as a remote MCP client does. The
// operator's executor is the shared test double, so a read answers with a
// fixed result and the test records every operation that ran.

const ADDRESS = "127.0.0.2";
const OPERATOR = "actor_local_user";
const PROTOCOL_VERSION = "2026-07-28";
const REFUSED = "The bot token is not valid.";
const READ_TOOL = "project_list";
const READ_INPUT = { afterCursor: "0", limit: 1 } as const;
const MUTATION_TOOL = "turn_cancel";
const MUTATION_INPUT = {
  commandId: "command_cancel_1",
  expectedRevision: "1",
  turnId: "turn_01",
} as const;
const META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", PROTOCOL_VERSION],
]);

/** The command a bot asks the Session to run, which its executor does not declare. */
const UNDECLARED_COMMAND = "deploy";
const COMMAND_TOOL = "session_command_send";
const commandInput = (command: string) => ({
  command,
  commandId: `command_${command}`,
  expectedRevision: "1",
  sessionId: "session_01",
});

/**
 * The operator's answer to a Session command preview, as the Node gives it:
 * a refusal by name for an undeclared or refused command, else the fixture's.
 */
const commandRefusal = (payload: {
  readonly method: string;
  readonly parameters: unknown;
}) => {
  if (payload.method !== "session.command.preview") return;
  const { command } = payload.parameters as { readonly command: string };
  if (command === UNDECLARED_COMMAND)
    return makeNodeRuntimeError(
      "session_command_refused",
      `The test executor declares no /${command} command at harness version 1.0.0.`,
    );
  return command === "login"
    ? makeNodeRuntimeError(
        "session_command_refused",
        "/login is refused: it changes login, which Maia owns.",
      )
    : undefined;
};

type Role = "operator" | "reader";
/** One MCP call: a method, its parameters, any extra headers and an optional raw body. */
type Call = {
  readonly headers?: readonly (readonly [string, string])[];
  readonly method: string;
  readonly parameters?: object;
  readonly raw?: string;
};
type Rpc = {
  readonly body: Readonly<Record<string, unknown>>;
  readonly status: number;
  readonly text: string;
};
type Database = ReturnType<typeof makeSessionTestDatabase>;
type Bot = { readonly principalId: string; readonly token: string };

/** A 32-byte secret in canonical base64url, as the Node's own mint makes, but predictable. */
const makeMint = () => {
  let counter = 0;
  return {
    id: () => `principal_${String((counter += 1))}`,
    secret: () => Buffer.alloc(32, (counter += 1)).toString("base64url"),
  };
};

const storedText = (database: Database) =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) =>
      JSON.stringify(
        database.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
      ),
    )
    .join("\n");

const receiptCount = (database: Database) =>
  Number(
    database.prepare("SELECT count(*) AS n FROM command_receipts").get()?.n,
  );

const logs: string[] = [];
const logger = Logger.make(({ fiber, message }) => {
  logs.push(
    JSON.stringify({
      annotations: fiber.getRef(References.CurrentLogAnnotations),
      message,
    }),
  );
});

const messageOf = (method: string, parameters: object) =>
  JSON.stringify({
    id: 1,
    jsonrpc: "2.0",
    method,
    params: { ...parameters, _meta: META },
  });

/** A `tools/list` message with the request metadata given, or none. */
const bare = (meta?: object) =>
  JSON.stringify({
    id: 1,
    jsonrpc: "2.0",
    method: "tools/list",
    params: meta === undefined ? {} : { _meta: meta },
  });

/** An empty bearer sends no Authorization header. */
const headersOf = (
  bearer: string,
  { headers = [], method, parameters = {} }: Call,
) => {
  const pairs: [string, string][] = [
    ["accept", "application/json, text/event-stream"],
    ["content-type", "application/json"],
    ["mcp-method", method],
    ["mcp-protocol-version", PROTOCOL_VERSION],
  ];
  if (bearer !== "") pairs.push(["authorization", `Bearer ${bearer}`]);
  if ("name" in parameters) pairs.push(["mcp-name", String(parameters.name)]);
  headers.forEach(([name, value]) => pairs.push([name, value]));
  return new Headers(pairs);
};

const toolCall = (name: string, values: object): Call => ({
  method: "tools/call",
  parameters: { arguments: values, name },
});

const withNode = <TValue, TError>(
  use: (node: NodeFixture) => Effect.Effect<TValue, TError, Scope.Scope>,
  { served = true }: { readonly served?: boolean } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      logs.length = 0;
      const database = makeSessionTestDatabase();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          database.close();
        }),
      );
      const principals = makePrincipalDatabaseOperations(
        database,
        yield* Semaphore.make(1),
        makeMint(),
      );
      const delegated: string[] = [];
      const base = input();
      const semaphore = yield* Semaphore.make(1);
      const inbox = makeInboxService({
        approvals: makeApprovalService({ database, semaphore }),
        database,
        semaphore,
      });
      const mcp = yield* makeBotMcp({
        delegate: (request) => {
          delegated.push(request.payload.method);
          const refusal = commandRefusal(request.payload);
          return refusal === undefined
            ? base.executeRequest(request, operatorToken)
            : Effect.succeed({
                response: localNodeErrorResponse(refusal, request.messageId),
                stop: false,
              });
        },
        propose: inbox.propose,
        resolve: principals.resolveBotToken,
        version: "0.0.0",
      });
      const serverInput = { ...base, ...(served ? { mcp } : {}) };
      const service = yield* NodeApiServer;
      const port = yield* Effect.promise(() => freePort(ADDRESS));
      const loopback = yield* service.acquire(serverInput);
      const reach = yield* service.acquireReach(serverInput, {
        address: ADDRESS,
        port,
      });
      const bodies: string[] = [];
      const send = (origin: string, bearer: string, call: Call) =>
        Effect.gen(function* () {
          const response = yield* Effect.tryPromise((signal) =>
            fetch(`${origin}${NODE_API_MCP_PATH}`, {
              body: call.raw ?? messageOf(call.method, call.parameters ?? {}),
              headers: headersOf(bearer, call),
              method: "POST",
              signal,
            }),
          );
          const text = yield* Effect.tryPromise(() => response.text());
          bodies.push(text);
          return {
            body: text === "" ? {} : (JSON.parse(text) as Rpc["body"]),
            status: response.status,
            text,
          } satisfies Rpc;
        });
      /** A person on the Node adds a bot, as the CLI does over loopback. */
      const addBot = (role: Role, name: string) =>
        Effect.gen(function* () {
          const shown = yield* principals.previewPrincipal(OPERATOR, {
            change: { kind: "create", name, role },
            commandId: `command_add_${name}`,
          });
          const receipt = yield* principals.confirmPrincipal(OPERATOR, shown);
          return {
            principalId: receipt.principalId,
            token: receipt.token ?? "",
          } satisfies Bot;
        });
      const revokeBot = (principalId: string) =>
        Effect.gen(function* () {
          const shown = yield* principals.previewPrincipal(OPERATOR, {
            change: { kind: "revoke", principalId },
            commandId: `command_revoke_${principalId}`,
          });
          yield* principals.confirmPrincipal(OPERATOR, shown);
        });
      return yield* use({
        addBot,
        bodies,
        database,
        delegated,
        loopback: loopback.origin,
        reach: reach.origin,
        revokeBot,
        send,
      });
    }),
  ).pipe(
    Effect.provide(NodeApiServer.layer),
    Effect.provide(Logger.layer([logger])),
  );

type NodeFixture = {
  readonly addBot: (role: Role, name: string) => Effect.Effect<Bot, unknown>;
  readonly bodies: string[];
  readonly database: Database;
  readonly delegated: string[];
  readonly loopback: string;
  readonly reach: string;
  readonly revokeBot: (principalId: string) => Effect.Effect<void, unknown>;
  readonly send: (
    origin: string,
    bearer: string,
    call: Call,
  ) => Effect.Effect<Rpc, unknown>;
};

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

const listed = (rpc: Rpc) =>
  (rpc.body.result as { tools: { annotations: object; name: string }[] }).tools;

const toolText = (rpc: Rpc): Record<string, unknown> => {
  const { content } = rpc.body.result as {
    content: readonly { text: string }[];
  };
  expect(content).toHaveLength(1);
  return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
};

const errorMessage = (rpc: Rpc): unknown =>
  (rpc.body.payload as undefined | { error?: { message?: string } })?.error
    ?.message;

const namesOf = (role: Role) =>
  botToolDefinitions(role).map(({ name }) => name);

const SPAWN_TOOLS = ["session_spawn_preview", "session_spawn_confirm"];
/** A spawn under a parent no Node holds, claiming the widest grant. */
const FALSE_PARENT_SPAWN = {
  commandId: "command_false_parent",
  executor: "codex-cli",
  hostAuthority: true,
  parent: {
    children: { live: 0, total: 0 },
    depth: 0,
    hostAuthority: true,
    permission: "bypassPermissions",
    role: "worker",
    sessionId: `session_${"f".repeat(32)}`,
  },
  permission: "never",
  workspaceId: "workspace_01",
} as const;

describe.skipIf(process.platform !== "linux")(
  "the remote MCP endpoint for bot principals",
  () => {
    it("lists no tool outside the role of the bot", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const reader = yield* node.addBot("reader", "front-desk");
            const operator = yield* node.addBot("operator", "back-office");
            const asReader = yield* node.send(node.loopback, reader.token, {
              method: "tools/list",
            });
            const asOperator = yield* node.send(node.loopback, operator.token, {
              method: "tools/list",
            });
            expect(asReader.status).toBe(200);
            const readerTools = listed(asReader);
            expect(readerTools.map(({ name }) => name)).toEqual(
              namesOf("reader"),
            );
            expect(readerTools.length).toBeGreaterThan(0);
            const mutating = botToolDefinitions("operator")
              .filter(({ readOnly }) => !readOnly)
              .map(({ name }) => name);
            expect(mutating).toContain(MUTATION_TOOL);
            expect(
              readerTools.filter(({ name }) => mutating.includes(name)),
            ).toEqual([]);
            expect(
              readerTools.every(
                ({ annotations }) =>
                  (annotations as { readOnlyHint?: boolean }).readOnlyHint ===
                  true,
              ),
            ).toBe(true);
            expect(listed(asOperator).map(({ name }) => name)).toEqual(
              namesOf("operator"),
            );
          }),
        ),
      ));

    it("runs a read tool as the Node's operator, and a mutation tool never", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const reader = yield* node.addBot("reader", "front-desk");
            const operator = yield* node.addBot("operator", "back-office");
            const read = yield* node.send(
              node.loopback,
              reader.token,
              toolCall(READ_TOOL, READ_INPUT),
            );
            expect(read.status).toBe(200);
            expect(toolText(read)).toMatchObject({ method: "project.list" });
            expect(node.delegated).toEqual(["project.list"]);

            // A tool outside the role of the bot answers with no proposal.
            const outside = yield* node.send(
              node.loopback,
              reader.token,
              toolCall(MUTATION_TOOL, MUTATION_INPUT),
            );
            expect(outside.text).not.toContain("confirmation_required");
            expect(outside.text).not.toContain("receipt");

            // An operator bot sees the tool and gets a request for a person.
            const receiptsBefore = receiptCount(node.database);
            const proposed = yield* node.send(
              node.loopback,
              operator.token,
              toolCall(MUTATION_TOOL, MUTATION_INPUT),
            );
            expect(proposed.status).toBe(200);
            const answer = toolText(proposed);
            expect(answer).toMatchObject({
              confirmation: { by: "person" },
              operation: "turn.cancel",
              preview: {
                input: { ...MUTATION_INPUT, commandId: expect.any(String) },
              },
              principalId: operator.principalId,
              status: "confirmation_required",
            });
            expect(
              (answer.preview as { inputDigest: string }).inputDigest,
            ).toMatch(/^[a-f0-9]{64}$/u);
            expect(proposed.text).not.toContain("receipt");
            // Nothing ran: the proposal waits for a person (B4) and holds no receipt.
            expect(node.delegated).toEqual(["project.list"]);
            expect(receiptCount(node.database)).toBe(receiptsBefore);
            expect(
              node.database
                .prepare("SELECT kind, state FROM inbox_items")
                .all()
                .map((row) => ({ ...row })),
            ).toEqual([{ kind: "confirmation", state: "open" }]);
          }),
        ),
      ));

    it("names the required fields a call leaves out, and runs nothing", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const reader = yield* node.addBot("reader", "front-desk");
            const answer = yield* node.send(
              node.loopback,
              reader.token,
              toolCall(READ_TOOL, {}),
            );
            expect(answer.status).toBe(200);
            expect(toolText(answer)).toMatchObject({
              error: {
                code: "frame_invalid",
                message: "The project_list input misses limit.",
              },
            });
            // A field of the wrong type keeps the general refusal.
            const wrong = yield* node.send(
              node.loopback,
              reader.token,
              toolCall(READ_TOOL, { limit: "ten" }),
            );
            expect(toolText(wrong)).toMatchObject({
              error: { code: "frame_invalid" },
            });
            expect(wrong.text).not.toContain("misses");
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("proposes a bot's Session as a worker unless it names a role (D-480)", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const operator = yield* node.addBot("operator", "back-office");
            const create = {
              commandId: "command_bot_session",
              expectedRevision: "0",
              workspaceId: "workspace_01",
            };
            const proposed = yield* node.send(
              node.loopback,
              operator.token,
              toolCall("session_create", create),
            );
            expect(toolText(proposed)).toMatchObject({
              operation: "session.create",
              preview: {
                input: {
                  ...create,
                  commandId: expect.any(String),
                  role: "worker",
                },
              },
              status: "confirmation_required",
            });
            const named = yield* node.send(
              node.loopback,
              operator.token,
              toolCall("session_create", {
                ...create,
                commandId: "command_bot_lead",
                role: "orchestrator",
              }),
            );
            expect(toolText(named)).toMatchObject({
              preview: { input: { role: "orchestrator" } },
            });
          }),
        ),
      ));

    it("gives neither role a spawn: no such tool is listed, and a call with a false parent claim proposes nothing and runs nothing", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const receiptsBefore = receiptCount(node.database);
            const answers = yield* Effect.forEach(
              ["reader", "operator"] as const,
              (role) =>
                Effect.gen(function* () {
                  const bot = yield* node.addBot(role, `${role}-desk`);
                  const calls = yield* Effect.forEach(SPAWN_TOOLS, (name) =>
                    node.send(
                      node.loopback,
                      bot.token,
                      toolCall(name, FALSE_PARENT_SPAWN),
                    ),
                  );
                  return calls.map(({ text }) => text).join("\n");
                }),
            );
            expect(
              (["reader", "operator"] as const)
                .flatMap(namesOf)
                .filter((name) => SPAWN_TOOLS.includes(name)),
            ).toEqual([]);
            answers.forEach((text) => {
              expect(
                text.match(/Tool 'session_spawn_\w+' not found/gu),
              ).toEqual(SPAWN_TOOLS.map((name) => `Tool '${name}' not found`));
              expect(text).not.toContain("confirmation_required");
              expect(text).not.toContain("receipt");
            });
            expect(node.delegated).toEqual([]);
            // The two receipts are the person's own: one per bot added.
            expect(receiptCount(node.database)).toBe(receiptsBefore + 2);
            expect(
              node.database.prepare("SELECT kind FROM inbox_items").all(),
            ).toEqual([]);
          }),
        ),
      ));

    it("refuses an undeclared or refused Session command by name before any inbox item, and proposes a runnable one to a person", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const operator = yield* node.addBot("operator", "back-office");
            const receiptsBefore = receiptCount(node.database);
            const ask = (command: string) =>
              node.send(
                node.loopback,
                operator.token,
                toolCall(COMMAND_TOOL, commandInput(command)),
              );
            const undeclared = yield* ask(UNDECLARED_COMMAND);
            const refusedCommand = yield* ask("login");
            const runnable = yield* ask("compact");
            expect(
              [undeclared, refusedCommand].map((answer) => [
                answer.status,
                (answer.body.result as { isError?: boolean }).isError,
                toolText(answer).error,
              ]),
            ).toEqual([
              [
                200,
                true,
                expect.objectContaining({
                  code: "session_command_refused",
                  message:
                    "The test executor declares no /deploy command at harness version 1.0.0.",
                }),
              ],
              [
                200,
                true,
                expect.objectContaining({
                  code: "session_command_refused",
                  message:
                    "/login is refused: it changes login, which Maia owns.",
                }),
              ],
            ]);
            expect(`${undeclared.text}${refusedCommand.text}`).not.toContain(
              "confirmation_required",
            );
            expect(toolText(runnable)).toMatchObject({
              operation: "session.command.send",
              preview: {
                input: {
                  ...commandInput("compact"),
                  commandId: expect.any(String),
                },
              },
              status: "confirmation_required",
            });
            // Each send read its preview as the operator; the seal never reached the bot.
            expect(node.delegated).toEqual([
              "session.command.preview",
              "session.command.preview",
              "session.command.preview",
            ]);
            expect(runnable.text).not.toContain("proof");
            // The runnable command alone reached the person's inbox, and nothing ran.
            expect(receiptCount(node.database)).toBe(receiptsBefore);
            expect(
              node.database
                .prepare("SELECT kind, state FROM inbox_items")
                .all()
                .map((row) => ({ ...row })),
            ).toEqual([{ kind: "confirmation", state: "open" }]);
          }),
        ),
      ));

    it("refuses a revoked token, and a token revoked between two calls on the next call", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const bot = yield* node.addBot("reader", "front-desk");
            const first = yield* node.send(node.loopback, bot.token, {
              method: "tools/list",
            });
            expect(first.status).toBe(200);
            yield* node.revokeBot(bot.principalId);
            const next = yield* node.send(
              node.loopback,
              bot.token,
              toolCall(READ_TOOL, READ_INPUT),
            );
            expect(next.status).toBe(401);
            expect(errorMessage(next)).toBe(REFUSED);
            const again = yield* node.send(node.loopback, bot.token, {
              method: "tools/list",
            });
            expect(again.status).toBe(401);
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("refuses an unknown, a malformed, a missing and the operator's token alike", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            yield* node.addBot("operator", "back-office");
            const answers = yield* Effect.forEach(
              ["z".repeat(43), "short", operatorToken, ""],
              (bearer) =>
                node.send(node.loopback, bearer, { method: "tools/list" }),
            );
            expect(answers.map(({ status }) => status)).toEqual([
              401, 401, 401, 401,
            ]);
            expect(
              new Set(
                answers.slice(0, 3).map((answer) => errorMessage(answer)),
              ),
            ).toEqual(new Set([REFUSED]));
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("takes a bot's token alone, never beside a coordinator mark or an Invocation attachment", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const bot = yield* node.addBot("reader", "front-desk");
            const stacked = yield* Effect.forEach(
              [
                NODE_API_PRINCIPAL_HEADER,
                NODE_API_INVOCATION_CREDENTIAL_HEADER,
              ],
              (header) =>
                node.send(node.loopback, bot.token, {
                  headers: [[header, "x"]],
                  method: "tools/list",
                }),
            );
            expect(stacked.map(({ status }) => status)).toEqual([401, 401]);
          }),
        ),
      ));

    it("serves nothing on the private-network listener, even with a valid token", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const bot = yield* node.addBot("reader", "front-desk");
            const answers = yield* Effect.forEach([bot.token, ""], (bearer) =>
              node.send(node.reach, bearer, { method: "tools/list" }),
            );
            expect(answers.map(({ status }) => status)).toEqual([404, 404]);
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("answers 404 on a Node that wires no endpoint", () =>
      run(
        withNode(
          (node) =>
            Effect.gen(function* () {
              const bot = yield* node.addBot("reader", "front-desk");
              const answer = yield* node.send(node.loopback, bot.token, {
                method: "tools/list",
              });
              expect(answer.status).toBe(404);
            }),
          { served: false },
        ),
      ));

    it("refuses a batch, a subscription and any method but POST", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const bot = yield* node.addBot("operator", "back-office");
            const subscription = yield* node.send(node.loopback, bot.token, {
              method: "subscriptions/listen",
              parameters: { notifications: { toolsListChanged: true } },
            });
            const batch = yield* node.send(node.loopback, bot.token, {
              method: "tools/list",
              raw: `[${messageOf("tools/list", {})}]`,
            });
            const notJson = yield* node.send(node.loopback, bot.token, {
              method: "tools/list",
              raw: "not json",
            });
            expect([subscription.status, batch.status, notJson.status]).toEqual(
              [400, 400, 400],
            );
            const get = yield* Effect.tryPromise(() =>
              fetch(`${node.loopback}${NODE_API_MCP_PATH}`, {
                headers: { authorization: `Bearer ${bot.token}` },
              }),
            );
            expect(get.status).toBe(405);
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("refuses a request without the request metadata the bots guide names", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const bot = yield* node.addBot("operator", "front-desk");
            const refusals = yield* Effect.forEach(
              [
                bare(),
                bare({
                  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
                }),
                bare({
                  "io.modelcontextprotocol/clientCapabilities": {},
                  "io.modelcontextprotocol/protocolVersion": "2025-06-18",
                }),
              ],
              (raw) =>
                node.send(node.loopback, bot.token, {
                  method: "tools/list",
                  raw,
                }),
            );
            expect(
              refusals.map(({ body, status }) => [
                status,
                (body.error as undefined | { readonly code?: unknown })?.code,
              ]),
            ).toEqual([
              [400, -32_602],
              [400, -32_602],
              [400, -32_020],
            ]);
            const listed = yield* node.send(node.loopback, bot.token, {
              method: "tools/list",
            });
            expect(listed.status).toBe(200);
            expect(node.delegated).toEqual([]);
          }),
        ),
      ));

    it("never lets a token reach a response, a log or a stored row", () =>
      run(
        withNode((node) =>
          Effect.gen(function* () {
            const reader = yield* node.addBot("reader", "front-desk");
            const operator = yield* node.addBot("operator", "back-office");
            yield* node.send(node.loopback, reader.token, {
              method: "tools/list",
            });
            yield* node.send(
              node.loopback,
              reader.token,
              toolCall(READ_TOOL, READ_INPUT),
            );
            yield* node.send(
              node.loopback,
              operator.token,
              toolCall(MUTATION_TOOL, MUTATION_INPUT),
            );
            yield* node.send(node.loopback, "z".repeat(43), {
              method: "tools/list",
            });
            yield* node.revokeBot(reader.principalId);
            yield* node.send(node.loopback, reader.token, {
              method: "tools/list",
            });
            const captured = [
              ...node.bodies,
              ...logs,
              storedText(node.database),
            ].join("\n");
            // Assert booleans so a failure never prints a token.
            [reader.token, operator.token].forEach((secret) => {
              expect(secret.length).toBe(43);
              expect(captured.includes(secret)).toBe(false);
            });
          }),
        ),
      ));
  },
);
