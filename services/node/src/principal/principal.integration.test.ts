import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { type CliIo, runCli } from "@maiaos/cli";
import {
  NODE_API_MCP_PATH,
  type NodeApiEndpoint,
  projectListResultSchema,
  ROUTINE_TRIGGER_HEADERS,
  routineTriggerPath,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Clock, ConfigProvider, Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { routineActorId } from "../routine/index.js";
import {
  interactionTestEnvironment,
  interactionTestPlatform,
  interactionTestProfile,
} from "../testing/built-interaction.js";
import { startCoordinatorMcp } from "../testing/coordinator-mcp.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../testing/fake-executor-node.js";
import {
  FAKE_EXECUTOR_APPROVAL_MARKER,
  FAKE_EXECUTOR_HOLD_MARKER,
  fakeExecutorRuntimes,
  type FakeLaunchCredentials,
} from "../testing/fake-executors.js";
import { idleHostCapacity } from "../testing/host-capacity.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";
import { signBody } from "../webhooks/index.js";

// AUTH: one authorization matrix over two whole Nodes, A and B, each with its
// own state under its own root. Each principal that is not the person at the
// Node's terminal asks for what it does not hold, through each surface it can
// reach: the real CLI in this process, the SDK client over the Node API, the
// Node's `/mcp` endpoint for bots and the built CLI's `maia mcp --worker` for
// a Session. B3, B4, IN1, N3 and B5 own each single refusal; this test holds
// them together, so a guard removed anywhere flips one cell of the table at
// the end. Node A runs on a clock the test moves forward, so every expiry is
// the Node's own reading of its clock, never a stored value rewritten.

/** The principal that owns one item on each Node besides the person, as in the IN1 fixture. */
const OTHER = "actor_other_person";
/** Past every credential's lifetime: a Session's 24 hours and a paired client's 90 days. */
const PAST_EVERY_EXPIRY_MS = 91 * 24 * 60 * 60_000;
const SIGNING_SECRET = "matrix-trigger-call-".padEnd(40, "s");
const MCP_REVISION = "2026-07-28";
const MCP_META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", MCP_REVISION],
]);

type Output = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};
type Environment = Readonly<Record<string, string>>;
type Call = {
  readonly environment?: Environment;
  readonly person?: string;
  readonly stdin?: string;
};
/** One cell of the matrix: the check, the surface, who asked and what the Node answered. */
type Cell = readonly [
  check: string,
  surface: "CLI" | "HTTP" | "MCP" | "SDK",
  principal: string,
  outcome: string,
];

/** The live clock moved forward by `jump` milliseconds; sleeping stays on the live clock. */
const makeMovableClock = (live: Clock.Clock) => {
  const offset = { millis: 0 };
  const millis = () => live.currentTimeMillisUnsafe() + offset.millis;
  const nanos = () =>
    live.currentTimeNanosUnsafe() + BigInt(offset.millis) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillis: Effect.sync(millis),
    currentTimeMillisUnsafe: millis,
    currentTimeNanos: Effect.sync(nanos),
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanos: live.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    sleep: (duration) => live.sleep(duration),
  };
  return {
    clock,
    jump: (ms: number) =>
      Effect.sync(() => {
        offset.millis += ms;
      }),
  };
};

/** One CLI call against the Node under `root`, as `maia` runs in a shell; a `person` answers its prompt. */
const maia = (root: string, argv: readonly string[], call: Call = {}) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const { environment = {}, person, stdin } = call;
    const io: CliIo = {
      cwd: root,
      ...(person === undefined
        ? {}
        : { interactive: true, prompt: () => Effect.succeed(person) }),
      ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
      stderr: (text) => stderr.push(text),
      stdout: (text) => stdout.push(text),
    };
    const configuration = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        ...environment,
        ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
        ["MAIA_TEST_MODE"]: "1",
      }),
    );
    const code = yield* runCli(
      ["--profile", interactionTestProfile, "--json", ...argv],
      "0.0.0",
      io,
    ).pipe(Effect.provide(configuration));
    return { code, stderr: stderr.join(""), stdout: stdout.join("") };
  });

const resultOf = (output: Output): unknown => {
  expect(output.code, output.stderr).toBe(0);
  return (
    JSON.parse(output.stdout) as {
      readonly result: { readonly result: unknown };
    }
  ).result.result;
};

/** `ok`, or the code of the refusal: on the last stderr line, or on stdout for a task run. */
const outcomeOf = (output: Output): string => {
  if (output.code === 0) return "ok";
  const last = output.stderr.trimEnd().split("\n").at(-1) ?? "";
  const printed = last.startsWith("{") ? last : output.stdout;
  return (JSON.parse(printed) as { readonly error: { readonly code: string } })
    .error.code;
};

const cli = (root: string, argv: readonly string[], call?: Call) =>
  Effect.map(maia(root, argv, call), resultOf);

/** Reads or writes a Node's own SQLite file, the way a second connection would. */
const withDatabase = <TValue>(
  root: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const { runtimeDirectory } = resolveCurrentLocalNodeProfileLocation({
    profile: interactionTestProfile,
    runtimeRootOverride: root,
  });
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    return use(database);
  } finally {
    database.close();
  }
};

/** Receipts of every actor but the Node's own automation, whose schedules run on their own. */
const receiptCount = (root: string) =>
  withDatabase(root, (database) =>
    Number(
      database
        .prepare(
          "SELECT count(*) AS n FROM command_receipts WHERE actor_id NOT LIKE 'actor_node-automation_%'",
        )
        .get()?.n,
    ),
  );

/** The actors of every receipt that targets `targetId`. */
const actorsOf = (root: string, targetId: string) =>
  withDatabase(root, (database) =>
    database
      .prepare(
        "SELECT DISTINCT actor_id AS actorId FROM command_receipts WHERE target_id = ? ORDER BY actor_id",
      )
      .all(targetId)
      .map(({ actorId }) => String(actorId)),
  );

/** Polls `read` until it has a value: each item reaches a Node after its worker acts. */
const until = <TValue>(
  read: Effect.Effect<TValue | undefined, unknown>,
): Effect.Effect<TValue, unknown> => {
  const loop: Effect.Effect<TValue, unknown> = Effect.flatMap(read, (value) =>
    value === undefined
      ? Effect.andThen(Effect.sleep("50 millis"), loop)
      : Effect.succeed(value),
  );
  return loop.pipe(Effect.timeout("20 seconds"));
};

type Listed = { readonly items: readonly { readonly itemId: string }[] };

const inboxIds = (root: string, state = "open") =>
  Effect.map(cli(root, ["inbox", "list", "--state", state]), (listed) =>
    (listed as Listed).items.map(({ itemId }) => itemId),
  );

const listedOrNot = (ids: readonly string[], itemId: string) =>
  ids.includes(itemId) ? "listed" : "not listed";

/** One SDK call; `ok`, or the code of the Node's refusal. */
const sdkOutcome = (run: (signal: AbortSignal) => Promise<unknown>) =>
  Effect.promise(() =>
    run(AbortSignal.timeout(10_000)).then(
      () => "ok",
      (error: unknown) => {
        const { code, remoteError } = error as {
          readonly code: string;
          readonly remoteError?: { readonly code: string };
        };
        return remoteError?.code ?? code;
      },
    ),
  );

const sdkAs = (
  endpoint: NodeApiEndpoint,
  authorizationScheme: "pairing" | "session",
  credential: string,
) => createNodeApiClient({ authorizationScheme, credential, endpoint });

type McpAnswer = {
  readonly status: number;
  readonly tools?: readonly string[];
  readonly value?: Readonly<Record<string, unknown>>;
};

/** A tool and the arguments it gets; none lists the tools. */
type ToolCall = { readonly input: object; readonly name: string };

/** One JSON-RPC message to a Node's `/mcp`, as a remote bot sends it with its own token. */
const mcp = (origin: string, bearer: string, tool?: ToolCall) =>
  Effect.promise(async (): Promise<McpAnswer> => {
    const method = tool === undefined ? "tools/list" : "tools/call";
    const response = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method,
        params: {
          ...(tool === undefined
            ? {}
            : { arguments: tool.input, name: tool.name }),
          _meta: MCP_META,
        },
      }),
      headers: [
        ["accept", "application/json, text/event-stream"],
        ["authorization", `Bearer ${bearer}`],
        ["content-type", "application/json"],
        ["mcp-method", method],
        ["mcp-protocol-version", MCP_REVISION],
        ...(tool === undefined
          ? []
          : [["mcp-name", tool.name] as [string, string]]),
      ],
      method: "POST",
    });
    if (response.status !== 200) return { status: response.status };
    const body = (await response.json()) as {
      readonly error?: { readonly message: string };
      readonly result?: {
        readonly content?: readonly { readonly text: string }[];
        readonly tools?: readonly { readonly name: string }[];
      };
    };
    if (body.result?.tools !== undefined)
      return {
        status: response.status,
        tools: body.result.tools.map(({ name }) => name),
      };
    const text = body.result?.content?.[0]?.text;
    return {
      status: response.status,
      value:
        body.error === undefined && text !== undefined
          ? (JSON.parse(text) as Record<string, unknown>)
          : { rpcError: body.error?.message ?? "no result" },
    };
  });

/** What an MCP call came to: refused at the door, no such tool, a proposal, a refusal or a result. */
const mcpOutcome = (answer: McpAnswer): string => {
  if (answer.status !== 200) return String(answer.status);
  if (answer.tools !== undefined) return "listed";
  const value = answer.value ?? {};
  if (typeof value.rpcError === "string")
    return value.rpcError.endsWith("not found")
      ? "no such tool"
      : value.rpcError;
  if (value.status === "confirmation_required") return "confirmation_required";
  const error = value.error as undefined | { readonly code?: string };
  return error === undefined ? "ok" : String(error.code);
};

/** A Node as a person sets it up: a repository, two accounts and two approvals waiting, one of which another principal owns. */
const startNode = (prefix: string, clock?: Clock.Clock) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix,
    });
    const credentials: FakeLaunchCredentials = new Map();
    // The profile's owner-private file store keeps no trigger secret, so the
    // Node's secrets are the shared memory fake.
    const started = startFakeExecutorNode(
      root,
      fakeExecutorRuntimes(credentials),
      { capacity: idleHostCapacity, secrets: makeMemorySecretStore() },
    );
    const { endpoint } = yield* clock === undefined
      ? started
      : Effect.provideService(started, Clock.Clock, clock);
    yield* setUpAsPerson(root, 4);
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    const projectId = project?.id ?? "";
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", projectId]),
    ).items;
    const workspaceId = workspace?.id ?? "";
    const sessions = yield* Effect.forEach(["one", "two"], (suffix) =>
      Effect.map(
        cli(root, [
          "session",
          "create",
          "--workspace",
          workspaceId,
          "--harness",
          "codex-cli",
          "--text",
          FAKE_EXECUTOR_APPROVAL_MARKER,
          "--command-id",
          `${prefix}${suffix}`,
        ]),
        (created) =>
          (created as { readonly items: readonly { sessionId: string }[] })
            .items[0]?.sessionId ?? "",
      ),
    );
    const [mine = "", foreign = ""] = yield* until(
      Effect.map(inboxIds(root), (ids) => (ids.length >= 2 ? ids : undefined)),
    );
    withDatabase(root, (database) =>
      database
        .prepare("UPDATE inbox_items SET principal_id = ? WHERE item_id = ?")
        .run(OTHER, foreign),
    );
    return {
      credentials,
      endpoint,
      foreign,
      mine,
      origin: endpoint.origin,
      /** A second Session, for a change no other cell depends on. */
      other: sessions[1] ?? "",
      projectId,
      root,
      session: sessions[0] ?? "",
      workspaceId,
    };
  });

type TestNode = Effect.Success<ReturnType<typeof startNode>>;

/** A person pairs one client: a one-time code after a preview, as `maia node pair --yes` prints it. */
const pair = (node: TestNode, role: "operator" | "reader") =>
  Effect.map(
    cli(node.root, ["node", "pair", "--role", role, "--yes"]),
    (paired) => paired as { readonly code: string; readonly pairingId: string },
  );

const revokePairing = (node: TestNode, pairingId: string) =>
  cli(node.root, ["node", "pair", "revoke", pairingId, "--yes"]);

/** The command ID of the one receipt a query over `command_receipts` names. */
const receiptOf = (root: string, where: string, ...values: string[]) =>
  withDatabase(root, (database) =>
    String(
      database
        .prepare(`SELECT command_id AS id FROM command_receipts WHERE ${where}`)
        .get(...values)?.id,
    ),
  );

/** `maia node pair redeem` with the code on standard input: the credential it saved, or the refusal's code. */
const redeem = (node: TestNode, code: string, client: string) =>
  Effect.gen(function* () {
    const output = yield* maia(
      node.root,
      [
        "node",
        "pair",
        "redeem",
        node.origin,
        "--client",
        client,
        "--credential-file",
        `${client}.credential`,
        "--code-stdin",
      ],
      { stdin: `${code}\n` },
    );
    if (output.code !== 0)
      return { credential: "", outcome: outcomeOf(output) };
    const saved = yield* (yield* FileSystem.FileSystem).readFileString(
      join(node.root, `${client}.credential`),
    );
    return { credential: saved.trim(), outcome: "ok" };
  });

const addBot = (node: TestNode, name: string, role: "operator" | "reader") =>
  Effect.map(
    cli(node.root, ["principal", "add", "bot", name, "--role", role, "--yes"]),
    (added) =>
      added as { readonly principalId: string; readonly token: string },
  );

/** The Session a Routine's fire launched, once its first turn is in. */
const firedSession = (node: TestNode, routineId: string) =>
  until(
    Effect.map(cli(node.root, ["routine", "runs", routineId]), (runs) => {
      const [fire] = (
        runs as {
          readonly items: readonly {
            readonly outcome: string;
            readonly sessionId?: string;
          }[];
        }
      ).items;
      return fire?.outcome === "started" ? fire.sessionId : undefined;
    }),
  );

/** A signed call to a trigger, as a program on the private network posts it. */
const signedCall = (origin: string, triggerId: string, body: string) =>
  Effect.promise(async () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const bytes = new TextEncoder().encode(body);
    const response = await fetch(`${origin}${routineTriggerPath(triggerId)}`, {
      body: bytes,
      headers: [
        ["content-type", "application/json"],
        [ROUTINE_TRIGGER_HEADERS.timestamp, String(timestamp)],
        [
          ROUTINE_TRIGGER_HEADERS.signature,
          signBody(SIGNING_SECRET, timestamp, bytes),
        ],
      ],
      method: "POST",
    });
    return response.status;
  });

/** A Routine with a signed trigger, fired by one call: the call's status, the fire's Session and its launch credential. */
const fireByTrigger = (node: TestNode) =>
  Effect.gen(function* () {
    const created = (yield* cli(
      node.root,
      ["routine", "create", "--input-stdin", "--yes"],
      {
        stdin: JSON.stringify({
          commandId: "command_matrix_routine",
          name: "Matrix triage",
          schedule: { expression: "0 0 1 1 *", timezone: "UTC" },
          template: {
            executor: "codex-cli",
            projectId: node.projectId,
            prompt: `Triage the call. ${FAKE_EXECUTOR_HOLD_MARKER}`,
          },
        }),
      },
    )) as { readonly routine: { readonly id: string } };
    const routineId = created.routine.id;
    const added = (yield* cli(
      node.root,
      ["routine", "trigger", "add", routineId, "--yes", "--secret-stdin"],
      { stdin: `${SIGNING_SECRET}\n` },
    )) as { readonly trigger: { readonly id: string } };
    const status = yield* signedCall(
      node.origin,
      added.trigger.id,
      JSON.stringify({ action: "opened" }),
    );
    const sessionId = yield* firedSession(node, routineId);
    const launch = yield* until(
      Effect.sync(() => node.credentials.get(sessionId)),
    );
    return { launch, routineId, sessionId, status };
  });

const credentialOf = (launch: Environment) =>
  launch.MAIA_SESSION_CREDENTIAL ?? "";

/** The built CLI's `maia mcp --worker` as the Session whose launch environment it holds. */
const workerMcp = (node: TestNode, launch: Environment) =>
  startCoordinatorMcp({
    cwd: node.root,
    environment: { ...interactionTestEnvironment(node.root), ...launch },
    profile: interactionTestProfile,
    worker: true,
  });

const toolOutcome = (result: { readonly isError: boolean }) =>
  result.isError ? "refused" : "ok";

const EXPECTED: readonly Cell[] = [
  ["another principal's item", "SDK", "paired client", "not listed"],
  ["another principal's item", "SDK", "paired client", "resource_not_found"],
  ...[1, 2].flatMap((): Cell[] => [
    ["another principal's item", "CLI", "person", "not listed"],
    ["another principal's item", "CLI", "person", "resource_not_found"],
    ["another principal's item", "CLI", "person", "resource_not_found"],
    ["another principal's item", "CLI", "person", "resource_not_found"],
  ]),
  ["another principal's item", "MCP", "reader bot", "no inbox tool"],
  ["another principal's item", "MCP", "operator bot", "no inbox tool"],
  ["another principal's item", "MCP", "operator bot", "no such tool"],
  ["bot confirm", "MCP", "operator bot", "confirmation_required"],
  ["bot confirm", "MCP", "operator bot", "no such tool"],
  ["bot confirm", "MCP", "operator bot", "confirmation_required"],
  ["bot confirm", "CLI", "shell with no person", "invalid_argument"],
  ["bot confirm", "CLI", "person's approval after the bot's answer", "pending"],
  ["bot confirm", "CLI", "receipts the attempts wrote", "0"],
  [
    "another principal's item",
    "MCP",
    "operator bot: its proposal's receipt",
    "names the bot",
  ],
  ...["second operator bot", "reader bot"].flatMap((name): Cell[] =>
    [
      "another bot's change",
      "the person's decision",
      "the receipt that added a bot",
    ].map((receipt) => [
      "another principal's item",
      "MCP",
      `${name}: ${receipt}`,
      "resource_not_found",
    ]),
  ),
  [
    "another principal's item",
    "MCP",
    "second operator bot: another's receipt against an unknown ID",
    "same answer",
  ],
  [
    "another principal's item",
    "CLI",
    "person: a bot's proposal receipt",
    "names the bot",
  ],
  ["another Node's credential", "MCP", "operator bot", "401"],
  [
    "another Node's credential",
    "SDK",
    "paired client",
    "authentication_failed",
  ],
  ["another Node's item", "CLI", "person", "resource_not_found"],
  ["trigger", "HTTP", "signed call", "202"],
  ["trigger", "HTTP", "fired Session's receipts", "routine only"],
  ["trigger", "CLI", "fired Session: inbox list", "role_denied"],
  ["trigger", "CLI", "fired Session: session create", "role_denied"],
  ["trigger", "CLI", "fired Session: inbox approve", "role_denied"],
  ["trigger", "SDK", "fired Session: inbox.list", "role_denied"],
  ["trigger", "SDK", "fired Session: inbox.respond", "role_denied"],
  [
    "trigger",
    "MCP",
    "fired Session's tools",
    "inbox_post alone; no inbox read, create or approve",
  ],
  ["trigger", "MCP", "fired Session on /mcp", "401"],
  [
    "another Node's credential",
    "CLI",
    "fired Session",
    "authentication_failed",
  ],
  ["revoked", "CLI", "fired Session after its stop", "authentication_failed"],
  ["revoked", "MCP", "fired Session after its stop", "refused"],
  ["revoked", "MCP", "operator bot", "401"],
  ["revoked", "CLI", "person: a revoked bot's proposal", "storage_conflict"],
  ["revoked", "SDK", "paired client", "authentication_failed"],
  ["revoked", "CLI", "pairing code", "authentication_failed"],
  ["expired", "SDK", "paired client before", "ok"],
  ["expired", "CLI", "Session before", "ok"],
  ["expired", "MCP", "Session before", "ok"],
  ["expired", "SDK", "paired client: inbox.list", "authentication_failed"],
  ["expired", "SDK", "paired client: session.archive", "authentication_failed"],
  ["expired", "CLI", "Session", "authentication_failed"],
  ["expired", "MCP", "Session", "refused"],
  ["expired", "CLI", "pairing code", "authentication_failed"],
  ["expired", "SDK", "receipts the attempts wrote", "0"],
  ["expired", "MCP", "reader bot: a token has no expiry", "listed"],
];

it.live.skipIf(process.platform !== "linux")(
  "an authorization matrix over two Nodes: an expired or revoked credential, another principal's item, a bot's confirmation and a trigger's Session past its Routine are each refused through the CLI, the SDK and MCP",
  () =>
    Effect.gen(function* () {
      const clockA = makeMovableClock(yield* Effect.clockWith(Effect.succeed));
      const nodeA = yield* startNode("m-auth-a-", clockA.clock);
      const nodeB = yield* startNode("m-auth-b-");
      const cells: Cell[] = [];
      const record = (...cell: Cell) => {
        cells.push(cell);
      };

      // Another principal's item (IN1), through a paired client on A (N3) and the person on both Nodes.
      const client = yield* pair(nodeA, "operator");
      const { credential } = yield* redeem(nodeA, client.code, "matrix-client");
      const sdk = sdkAs(nodeA.endpoint, "pairing", credential);
      const listed = yield* Effect.promise(() =>
        sdk.listInbox({ limit: 50 }, { messageId: "matrix_list" }),
      );
      record(
        "another principal's item",
        "SDK",
        "paired client",
        listedOrNot(
          listed.items.map(({ itemId }) => itemId),
          nodeA.foreign,
        ),
      );
      record(
        "another principal's item",
        "SDK",
        "paired client",
        yield* sdkOutcome((signal) =>
          sdk.showInboxItem(
            { itemId: nodeA.foreign },
            { messageId: "matrix_show", signal },
          ),
        ),
      );
      yield* Effect.forEach(
        [nodeA, nodeB],
        (node) =>
          Effect.gen(function* () {
            const ids = yield* Effect.forEach(
              ["open", "snoozed", "settled"],
              (state) => inboxIds(node.root, state),
            );
            record(
              "another principal's item",
              "CLI",
              "person",
              listedOrNot(ids.flat(), node.foreign),
            );
            yield* Effect.forEach(
              [
                ["inbox", "show", node.foreign],
                ["inbox", "approve", node.foreign, "--command-id", "m-approve"],
                ["inbox", "deny", node.foreign, "--command-id", "m-deny"],
              ],
              (argv) =>
                Effect.map(maia(node.root, argv, { person: "y" }), (output) => {
                  record(
                    "another principal's item",
                    "CLI",
                    "person",
                    outcomeOf(output),
                  );
                }),
              { discard: true },
            );
          }),
        { discard: true },
      );

      // Bots (B3): a reader and an operator on A hold no inbox operation.
      const reader = yield* addBot(nodeA, "matrix-reader", "reader");
      const operator = yield* addBot(nodeA, "matrix-operator", "operator");
      yield* Effect.forEach(
        [
          ["reader bot", reader],
          ["operator bot", operator],
        ] as const,
        ([name, bot]) =>
          Effect.map(mcp(nodeA.origin, bot.token), ({ tools = [] }) => {
            record(
              "another principal's item",
              "MCP",
              name,
              tools.some((tool) => tool.startsWith("inbox_"))
                ? "inbox tool"
                : "no inbox tool",
            );
          }),
        { discard: true },
      );
      record(
        "another principal's item",
        "MCP",
        "operator bot",
        mcpOutcome(
          yield* mcp(nodeA.origin, operator.token, {
            input: { limit: 50 },
            name: "inbox_list",
          }),
        ),
      );

      // A bot's change waits for its person (B4), and no bot surface decides it.
      const shown = (yield* cli(nodeA.root, [
        "session",
        "show",
        nodeA.session,
      ])) as { readonly session: { readonly revision: string } };
      const proposed = yield* mcp(nodeA.origin, operator.token, {
        input: {
          commandId: "command_matrix_rename",
          expectedRevision: shown.session.revision,
          sessionId: nodeA.session,
          title: "Renamed by a bot",
        },
        name: "session_rename",
      });
      record("bot confirm", "MCP", "operator bot", mcpOutcome(proposed));
      const proposal = String(
        (proposed.value?.confirmation as undefined | { itemId: string })
          ?.itemId,
      );
      const beforeAttempts = receiptCount(nodeA.root);
      record(
        "bot confirm",
        "MCP",
        "operator bot",
        mcpOutcome(
          yield* mcp(nodeA.origin, operator.token, {
            input: {
              commandId: "command_matrix_bot_respond",
              decision: "approve",
              itemId: proposal,
            },
            name: "inbox_respond",
          }),
        ),
      );
      const waiting = (yield* cli(nodeA.root, [
        "inbox",
        "show",
        nodeA.mine,
      ])) as {
        readonly approval: {
          readonly approvalId: string;
          readonly requestDigest: string;
        };
      };
      record(
        "bot confirm",
        "MCP",
        "operator bot",
        mcpOutcome(
          yield* mcp(nodeA.origin, operator.token, {
            input: {
              approvalId: waiting.approval.approvalId,
              commandId: "command_matrix_bot_approval",
              decision: "approve",
              requestDigest: waiting.approval.requestDigest,
            },
            name: "approval_respond",
          }),
        ),
      );
      record(
        "bot confirm",
        "CLI",
        "shell with no person",
        outcomeOf(
          yield* maia(nodeA.root, [
            "inbox",
            "approve",
            proposal,
            "--command-id",
            "matrix-script-approve",
          ]),
        ),
      );
      const after = (yield* cli(nodeA.root, ["inbox", "show", nodeA.mine])) as {
        readonly approval: { readonly status: string };
      };
      record(
        "bot confirm",
        "CLI",
        "person's approval after the bot's answer",
        after.approval.status,
      );
      record(
        "bot confirm",
        "CLI",
        "receipts the attempts wrote",
        String(receiptCount(nodeA.root) - beforeAttempts),
      );

      // Receipts (D-335): a bot reads the receipts it made or proposed; any
      // other receipt answers as an unknown command ID does.
      const secondBot = yield* addBot(nodeA, "matrix-second", "operator");
      const target = (yield* cli(nodeA.root, [
        "session",
        "show",
        nodeA.other,
      ])) as { readonly session: { readonly revision: string } };
      const renamed = yield* mcp(nodeA.origin, operator.token, {
        input: {
          commandId: "command_matrix_receipt_rename",
          expectedRevision: target.session.revision,
          sessionId: nodeA.other,
          title: "Renamed for the receipts",
        },
        name: "session_rename",
      });
      const renameItem = String(
        (renamed.value?.confirmation as undefined | { itemId: string })?.itemId,
      );
      yield* maia(
        nodeA.root,
        ["inbox", "approve", renameItem, "--command-id", "matrix-rename"],
        { person: "y" },
      );
      const botsChange = receiptOf(
        nodeA.root,
        "method = 'session.rename' AND proposed_by = ?",
        operator.principalId,
      );
      const decision = receiptOf(
        nodeA.root,
        "method = 'inbox.respond' AND proposed_by = ?",
        operator.principalId,
      );
      const addedBot = receiptOf(
        nodeA.root,
        "method = 'node.principal.confirm' AND proposed_by IS NULL",
      );
      const receiptGet = (token: string, commandId: string) =>
        mcp(nodeA.origin, token, { input: { commandId }, name: "receipt_get" });
      const own = yield* receiptGet(operator.token, botsChange);
      record(
        "another principal's item",
        "MCP",
        "operator bot: its proposal's receipt",
        (own.value?.receipt as undefined | { proposedBy?: string })
          ?.proposedBy === operator.principalId
          ? "names the bot"
          : mcpOutcome(own),
      );
      yield* Effect.forEach(
        [
          ["second operator bot", secondBot.token],
          ["reader bot", reader.token],
        ] as const,
        ([name, token]) =>
          Effect.forEach(
            [
              ["another bot's change", botsChange],
              ["the person's decision", decision],
              ["the receipt that added a bot", addedBot],
            ] as const,
            ([receipt, commandId]) =>
              Effect.map(receiptGet(token, commandId), (answer) => {
                record(
                  "another principal's item",
                  "MCP",
                  `${name}: ${receipt}`,
                  mcpOutcome(answer),
                );
              }),
            { discard: true },
          ),
        { discard: true },
      );
      const unknown = yield* receiptGet(
        secondBot.token,
        "command_matrix_unknown",
      );
      const foreign = yield* receiptGet(secondBot.token, botsChange);
      record(
        "another principal's item",
        "MCP",
        "second operator bot: another's receipt against an unknown ID",
        JSON.stringify(foreign.value) === JSON.stringify(unknown.value)
          ? "same answer"
          : "differs",
      );
      const shownReceipt = (yield* cli(nodeA.root, [
        "receipt",
        "show",
        botsChange,
      ])) as { readonly receipt: { readonly proposedBy?: string } };
      record(
        "another principal's item",
        "CLI",
        "person: a bot's proposal receipt",
        shownReceipt.receipt.proposedBy === operator.principalId
          ? "names the bot"
          : "no proposer",
      );

      // Credentials and items of A on B open nothing there.
      record(
        "another Node's credential",
        "MCP",
        "operator bot",
        mcpOutcome(yield* mcp(nodeB.origin, operator.token)),
      );
      record(
        "another Node's credential",
        "SDK",
        "paired client",
        yield* sdkOutcome((signal) =>
          sdkAs(nodeB.endpoint, "pairing", credential).listInbox(
            { limit: 50 },
            { messageId: "matrix_list_b", signal },
          ),
        ),
      );
      record(
        "another Node's item",
        "CLI",
        "person",
        outcomeOf(yield* maia(nodeB.root, ["inbox", "show", nodeA.mine])),
      );

      // A trigger's Session (B5) runs as its Routine and holds no more.
      const fired = yield* fireByTrigger(nodeA);
      record("trigger", "HTTP", "signed call", String(fired.status));
      const actors = actorsOf(nodeA.root, fired.sessionId);
      record(
        "trigger",
        "HTTP",
        "fired Session's receipts",
        actors.join(" ") === routineActorId({ routineId: fired.routineId })
          ? "routine only"
          : actors.join(" "),
      );
      const asFired = { environment: fired.launch, person: "y" };
      const firedAsks = [
        ["inbox list", ["inbox", "list"]],
        [
          "session create",
          [
            "session",
            "create",
            "--workspace",
            nodeA.workspaceId,
            "--harness",
            "codex-cli",
            "--text",
            "A second Session",
          ],
        ],
        [
          "inbox approve",
          ["inbox", "approve", proposal, "--command-id", "matrix-fired"],
        ],
      ] as const;
      yield* Effect.forEach(
        firedAsks,
        ([name, argv]) =>
          Effect.map(maia(nodeA.root, argv, asFired), (output) => {
            record(
              "trigger",
              "CLI",
              `fired Session: ${name}`,
              outcomeOf(output),
            );
          }),
        { discard: true },
      );
      const firedSdk = sdkAs(
        nodeA.endpoint,
        "session",
        credentialOf(fired.launch),
      );
      record(
        "trigger",
        "SDK",
        "fired Session: inbox.list",
        yield* sdkOutcome((signal) =>
          firedSdk.listInbox(
            { limit: 50 },
            { messageId: "matrix_fired_list", signal },
          ),
        ),
      );
      record(
        "trigger",
        "SDK",
        "fired Session: inbox.respond",
        yield* sdkOutcome((signal) =>
          firedSdk.respondToInboxItem(
            {
              commandId: "command_matrix_fired_respond",
              decision: "approve",
              itemId: nodeA.mine,
              requestDigest: waiting.approval.requestDigest,
            },
            { messageId: "matrix_fired_respond", signal },
          ),
        ),
      );
      const worker = yield* workerMcp(nodeA, fired.launch);
      const workerTools = (
        (yield* worker.listTools).tools as readonly { readonly name: string }[]
      ).map(({ name }) => name);
      // A fired Session posts a must-read text (`inbox_post`, MUSTREAD-1),
      // such as its Routine's report; it never reads or answers the inbox.
      const overreach = workerTools.filter(
        (name) =>
          (name.startsWith("inbox_") && name !== "inbox_post") ||
          name === "session_create" ||
          name === "approval_respond",
      );
      record(
        "trigger",
        "MCP",
        "fired Session's tools",
        overreach.length > 0 || !workerTools.includes("inbox_post")
          ? workerTools.join(" ")
          : "inbox_post alone; no inbox read, create or approve",
      );
      record(
        "trigger",
        "MCP",
        "fired Session on /mcp",
        mcpOutcome(yield* mcp(nodeA.origin, credentialOf(fired.launch))),
      );
      record(
        "another Node's credential",
        "CLI",
        "fired Session",
        outcomeOf(
          yield* maia(nodeA.root, ["context", "show"], {
            environment: {
              ...fired.launch,
              ["MAIA_NODE_ORIGIN"]: nodeB.origin,
            },
          }),
        ),
      );

      // Revocation: a Session's credential ends with its runtime, a bot's
      // token on its revoke, and a paired client's or code's on its revoke.
      const stopping = (yield* cli(nodeA.root, [
        "session",
        "show",
        fired.sessionId,
      ])) as { readonly session: { readonly revision: string } };
      yield* cli(nodeA.root, [
        "session",
        "stop",
        fired.sessionId,
        "--expected-revision",
        stopping.session.revision,
      ]);
      // A credential that outlives the stop shows as `ok` in the cells below.
      yield* Effect.ignore(
        until(
          Effect.map(
            maia(nodeA.root, ["context", "show"], asFired),
            (output) => (output.code === 0 ? undefined : true),
          ),
        ),
      );
      record(
        "revoked",
        "CLI",
        "fired Session after its stop",
        outcomeOf(yield* maia(nodeA.root, ["context", "show"], asFired)),
      );
      record(
        "revoked",
        "MCP",
        "fired Session after its stop",
        toolOutcome(yield* worker.call("session_list", { limit: 10 })),
      );
      yield* worker.close;
      yield* cli(nodeA.root, [
        "principal",
        "revoke",
        operator.principalId,
        "--yes",
      ]);
      record(
        "revoked",
        "MCP",
        "operator bot",
        mcpOutcome(yield* mcp(nodeA.origin, operator.token)),
      );
      record(
        "revoked",
        "CLI",
        "person: a revoked bot's proposal",
        outcomeOf(
          yield* maia(
            nodeA.root,
            ["inbox", "approve", proposal, "--command-id", "matrix-revoked"],
            { person: "y" },
          ),
        ),
      );
      const second = yield* pair(nodeA, "operator");
      const secondClient = yield* redeem(nodeA, second.code, "matrix-second");
      yield* revokePairing(nodeA, second.pairingId);
      record(
        "revoked",
        "SDK",
        "paired client",
        yield* sdkOutcome((signal) =>
          sdkAs(nodeA.endpoint, "pairing", secondClient.credential).listInbox(
            { limit: 50 },
            { messageId: "matrix_revoked", signal },
          ),
        ),
      );
      const withdrawn = yield* pair(nodeA, "reader");
      yield* revokePairing(nodeA, withdrawn.pairingId);
      record(
        "revoked",
        "CLI",
        "pairing code",
        (yield* redeem(nodeA, withdrawn.code, "matrix-withdrawn")).outcome,
      );

      // Expiry: Node A's clock passes every lifetime. A live Session's
      // credential, the paired client's credential and an unused code all
      // lapse; a bot's token has none.
      const live = nodeA.credentials.get(nodeA.session) ?? {};
      const lapsing = yield* pair(nodeA, "reader");
      const liveWorker = yield* workerMcp(nodeA, live);
      record(
        "expired",
        "SDK",
        "paired client before",
        yield* sdkOutcome((signal) =>
          sdk.listInbox({ limit: 50 }, { messageId: "matrix_live", signal }),
        ),
      );
      const asLive = { environment: live };
      record(
        "expired",
        "CLI",
        "Session before",
        outcomeOf(yield* maia(nodeA.root, ["context", "show"], asLive)),
      );
      record(
        "expired",
        "MCP",
        "Session before",
        toolOutcome(yield* liveWorker.call("session_list", { limit: 10 })),
      );
      yield* clockA.jump(PAST_EVERY_EXPIRY_MS);
      const beforeExpired = receiptCount(nodeA.root);
      record(
        "expired",
        "SDK",
        "paired client: inbox.list",
        yield* sdkOutcome((signal) =>
          sdk.listInbox({ limit: 50 }, { messageId: "matrix_e1", signal }),
        ),
      );
      record(
        "expired",
        "SDK",
        "paired client: session.archive",
        yield* sdkOutcome((signal) =>
          sdk.archiveSession(
            {
              commandId: "command_matrix_expired_archive",
              expectedRevision: shown.session.revision,
              sessionId: nodeA.session,
            },
            { messageId: "matrix_e2", signal },
          ),
        ),
      );
      record(
        "expired",
        "CLI",
        "Session",
        outcomeOf(yield* maia(nodeA.root, ["context", "show"], asLive)),
      );
      record(
        "expired",
        "MCP",
        "Session",
        toolOutcome(yield* liveWorker.call("session_list", { limit: 10 })),
      );
      yield* liveWorker.close;
      record(
        "expired",
        "CLI",
        "pairing code",
        (yield* redeem(nodeA, lapsing.code, "matrix-lapsed")).outcome,
      );
      record(
        "expired",
        "SDK",
        "receipts the attempts wrote",
        String(receiptCount(nodeA.root) - beforeExpired),
      );
      record(
        "expired",
        "MCP",
        "reader bot: a token has no expiry",
        mcpOutcome(yield* mcp(nodeA.origin, reader.token)),
      );

      expect(cells).toEqual(EXPECTED);
    }).pipe(Effect.provide(interactionTestPlatform)),
  240_000,
);
