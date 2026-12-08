import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { Connection, Turn } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterAll, beforeAll } from "vitest";

import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import { sessionTemporaryRoot } from "../../../runtime/session-temporary/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import { ownWorkerCli } from "../../worker-mcp/index.js";
import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
} from "../session.js";

import {
  DRIVER_SOURCE,
  GATEWAY_DRIVER_SOURCE,
  SANDBOX_DRIVER_SOURCE,
  UNRECOGNISED_DRIVER_SOURCE,
} from "./driver-sources.js";
import { promptEcho } from "./sdk-frames.js";

/**
 * The folders and stand-in drivers a Claude Session test file runs against.
 * They exist once `useSessionFixture` has registered its hooks and the file's
 * tests start; importers read them as live bindings.
 */
export let directory = "";
let driverPath = "";
export let gatewayDriverPath = "";
export let sandboxDriverPath = "";
export let unrecognisedDriverPath = "";

/** A stand-in driver in the fixture folder, readable by its owner alone. */
const writeDriver = async (name: string, source: string): Promise<string> => {
  const path = join(directory, name);
  await writeFile(path, source, { encoding: "utf8", mode: 0o600 });
  return path;
};

const createFolders = async (): Promise<void> => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-claude-")));
};

/**
 * Removes a test folder and, for each Session root in it, the short per-user
 * temporary root a launch moved outside it because the path was too long for
 * sandbox sockets, as under a long `TMPDIR`.
 * @param folder The test folder whose children are Session roots.
 */
export const removeTestFolder = async (folder: string): Promise<void> => {
  const roots = await readdir(folder).catch((): string[] => []);
  await Promise.all(
    roots
      .map((root) => sessionTemporaryRoot(join(folder, root, "0".repeat(16))))
      .filter((temporary) => !temporary.startsWith(`${folder}/`))
      .map((temporary) => rm(temporary, { force: true, recursive: true })),
  );
  await rm(folder, { force: true, recursive: true });
};

/** Creates the fixture folders and drivers before the file's tests and removes them after. */
export const useSessionFixture = (): void => {
  beforeAll(async () => {
    await createFolders();
    driverPath = await writeDriver("claude-driver.mjs", DRIVER_SOURCE);
    gatewayDriverPath = await writeDriver(
      "claude-gateway-driver.mjs",
      GATEWAY_DRIVER_SOURCE,
    );
    sandboxDriverPath = await writeDriver(
      "claude-sandbox-driver.mjs",
      SANDBOX_DRIVER_SOURCE,
    );
    unrecognisedDriverPath = await writeDriver(
      "claude-unrecognised-driver.mjs",
      UNRECOGNISED_DRIVER_SOURCE,
    );
  });

  afterAll(async () => {
    await removeTestFolder(directory);
  });
};

/**
 * One move of a scripted Claude. `take` waits for the next user message the
 * Session queues and echoes it, as the replay flag makes Claude do. `await`
 * waits for the message and holds its echo until `echo`. Any other move writes
 * its message as given.
 */
export type Move = "await" | "echo" | "take" | SDKMessage;

/** What a scripted Claude saw: the user messages it took and the interrupts it got. */
export type Seen = { interrupts: number; readonly taken: string[] };

export type Script = {
  readonly args?: readonly string[];
  readonly beforeResult?: readonly SDKMessage[];
  /** The stand-in to launch; the echo driver by default. */
  readonly driver?: string;
  /** Like the Agent SDK, reject initialization once the process exits. */
  readonly exitsAtStart?: boolean;
  readonly failed?: boolean;
  /** Scripts Claude's loop move by move, in place of one echo per prompt. */
  readonly moves?: readonly Move[];
  readonly seen?: Seen;
  readonly subscriptionType?: string;
};

/**
 * The Agent SDK's initialization for a custom spawner: it rejects when the
 * process exits first, tagged with the SDK's fixed error class.
 */
const initialization = (spawned: SpawnedProcess, script: Script) => {
  const answered = Promise.resolve({
    account:
      script.subscriptionType === undefined
        ? {}
        : { subscriptionType: script.subscriptionType },
  });
  if (script.exitsAtStart !== true) return answered;
  const rejected = new Promise<never>((_, reject) => {
    spawned.once("exit", (code) => {
      reject(
        Object.assign(
          new Error(`Claude Code process exited with code ${String(code)}`),
          { errorClass: "process_exited_nonzero", exitCode: code },
        ),
      );
    });
  });
  rejected.catch(() => {
    /* The Session reads the rejection; this copy keeps Node quiet. */
  });
  return rejected;
};

/** SDK messages use snake_case fields, so these fixtures come from entries. */
export const sdkMessage = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

const result = (text: string, failed: boolean) =>
  sdkMessage([
    ["is_error", failed],
    ["num_turns", 2],
    ["result", text],
    ["subtype", failed ? "error_during_execution" : "success"],
    ["total_cost_usd", 0.01],
    ["type", "result"],
    [
      "usage",
      Object.fromEntries([
        ["cache_creation_input_tokens", 0],
        ["cache_read_input_tokens", 4],
        ["input_tokens", 10],
        ["output_tokens", 3],
      ]),
    ],
  ]);

/**
 * An async iterator over what `pull` yields. Like the SDK's async generator,
 * `return()` waits for the `next()` in flight.
 */
const messageIterator = (
  pull: () => Promise<IteratorResult<SDKMessage, undefined>>,
) => {
  let inFlight: Promise<unknown> = Promise.resolve();
  const iterator = {
    next: () => {
      const pulled = pull();
      inFlight = pulled;
      return pulled;
    },
    return: () =>
      inFlight.then(() => ({ done: true as const, value: undefined })),
    [Symbol.asyncIterator]: () => iterator,
  };
  return iterator;
};

/** SDK messages for each prompt, built without loop statements. */
const scriptedMessages = (
  prompt: AsyncIterable<SDKUserMessage>,
  reply: (text: string) => Promise<readonly SDKMessage[]>,
) => {
  const prompts = prompt[Symbol.asyncIterator]();
  const queued: SDKMessage[] = [];
  const pull = async (): Promise<IteratorResult<SDKMessage, undefined>> => {
    const message = queued.shift();
    if (message !== undefined) return { done: false, value: message };
    const turn = await prompts.next();
    if (turn.done === true) return { done: true, value: undefined };
    queued.push(...(await reply(String(turn.value.message.content))));
    return pull();
  };
  return messageIterator(pull);
};

/** Claude's loop played from its moves, then idle until the prompt queue closes. */
const scriptedMoves = (
  prompt: AsyncIterable<SDKUserMessage>,
  moves: readonly Move[],
  taken: string[],
) => {
  const prompts = prompt[Symbol.asyncIterator]();
  let remaining = moves;
  let held = "";
  const next = async (): Promise<IteratorResult<SDKMessage, undefined>> => {
    const [move, ...rest] = remaining;
    remaining = rest;
    if (typeof move === "object") return { done: false, value: move };
    if (move === "echo") return { done: false, value: promptEcho(held) };
    const turn = await prompts.next();
    if (turn.done === true) return { done: true, value: undefined };
    if (move === undefined) return next();
    held = String(turn.value.message.content);
    taken.push(held);
    return move === "take" ? { done: false, value: promptEcho(held) } : next();
  };
  return messageIterator(next);
};

const echoReply =
  (spawned: SpawnedProcess, script: Script) => async (text: string) => {
    const lines = createInterface({ input: spawned.stdout });
    const echoed = new Promise<string>((resolve) => {
      lines.once("line", resolve);
    });
    spawned.stdin.write(`${text}\n`);
    const { echo } = JSON.parse(await echoed) as { readonly echo: string };
    lines.close();
    return [
      ...(script.beforeResult ?? []),
      result(`echo: ${echo}`, script.failed === true),
    ];
  };

type QueryOptions = Parameters<ClaudeQueryFunction>[0]["options"];

/** The MCP and plugin flags, as the Agent SDK writes them. */
const toolingArguments = (options: QueryOptions): string[] => [
  ...(Object.keys(options.mcpServers ?? {}).length === 0
    ? []
    : ["--mcp-config", JSON.stringify({ mcpServers: options.mcpServers })]),
  ...(options.plugins ?? []).flatMap((plugin) => [
    plugin.skipMcpDiscovery === true ? "--plugin-dir-no-mcp" : "--plugin-dir",
    plugin.path,
  ]),
];

/** The settings and permission flags, as the Agent SDK writes them. */
const settingsArguments = (options: QueryOptions): string[] => [
  ...(options.sandbox === undefined
    ? []
    : ["--settings", JSON.stringify({ sandbox: options.sandbox })]),
  `--setting-sources=${(options.settingSources ?? []).join(",")}`,
  ...(options.permissionMode === undefined
    ? []
    : ["--permission-mode", options.permissionMode]),
  // The Agent SDK adds the stdio permission tool when a callback exists.
  ...(options.canUseTool === undefined
    ? []
    : ["--permission-prompt-tool", "stdio"]),
];

/** The session and tool-list flags, as the Agent SDK writes them. */
const sessionArguments = (options: QueryOptions): string[] => [
  ...(options.resume === undefined ? [] : [`--resume=${options.resume}`]),
  ...(options.sessionId === undefined
    ? []
    : [`--session-id=${options.sessionId}`]),
  ...(options.disallowedTools === undefined
    ? []
    : ["--disallowedTools", options.disallowedTools.join(",")]),
  ...Object.entries(options.extraArgs ?? {}).flatMap(([name, value]) =>
    typeof value === "string" ? [`--${name}`, value] : [`--${name}`],
  ),
];

/** Every flag the Agent SDK writes from its options, after the leading ones. */
export const sdkArguments = (options: QueryOptions): string[] => [
  ...toolingArguments(options),
  ...settingsArguments(options),
  ...sessionArguments(options),
];

/** Asks for the Claude process synchronously, as the Agent SDK does. */
const spawnScripted = (script: Script, options: QueryOptions) => {
  const spawn = options.spawnClaudeCodeProcess;
  if (spawn === undefined) throw new Error("Maia must supply the spawner.");
  return spawn({
    args: [
      ...(script.args ?? ["--strict-mcp-config"]),
      ...sdkArguments(options),
    ],
    command: options.pathToClaudeCodeExecutable ?? "",
    cwd: options.cwd,
    env: Object.fromEntries([
      ...Object.entries(options.env ?? {}),
      ["ANTHROPIC_API_KEY", "must-not-reach-claude"],
      ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
    ]),
    signal: new AbortController().signal,
  });
};

/**
 * Behaves like the Agent SDK: asks for its process synchronously, then turns
 * each prompt into one stdin line and settles it from the echoed stdout line.
 */
export const scriptedQuery =
  (script: Script): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawned = spawnScripted(script, options);
    const initialized = initialization(spawned, script);
    const messages =
      script.moves === undefined
        ? scriptedMessages(prompt, echoReply(spawned, script))
        : scriptedMoves(prompt, script.moves, script.seen?.taken ?? []);
    return Object.assign(messages, {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: () => initialized,
      interrupt: () => {
        if (script.seen !== undefined) script.seen.interrupts += 1;
        return Promise.resolve();
      },
    }) as unknown as Query;
  };

export const connection = (root: string): Connection => ({
  configRoot: { kind: "maia-managed", path: join(root, "account") },
  connectionId: "connection_claude",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "claude-code",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "claude-work",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
});

const noQueuedTurns: Turn[] = [];

export const activation = (
  root: string,
  request?: ExecutorSessionActivationInput["request"],
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_claude_session",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: request ?? { kind: "start" },
  runtimeDirectory: join(root, "0".repeat(16)),
  sessionId: "session_claude",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_claude",
});

/**
 * The approved executable: it runs the stand-in with its log, so the command
 * line holds the SDK's flags alone, as a real launch does.
 */
const writeApprovedClaude = async (
  root: string,
  log: string,
  script: Script,
): Promise<string> => {
  const claude = join(root, "claude");
  await writeFile(
    claude,
    `#!/bin/sh\nunset PWD\nexec '${process.execPath}' '${script.driver ?? driverPath}' '${log}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
  return claude;
};

export const setup = async (script: Script) => {
  const root = await mkdtemp(join(directory, "session-"));
  const log = join(root, "launch.json");
  const claude = await writeApprovedClaude(root, log, script);
  const limits: { connectionId: string; limitedUntil: string }[] = [];
  const dependencies: ClaudeExecutorDependencies = {
    environment: Object.fromEntries([
      ["ANTHROPIC_API_KEY", "ambient-key"],
      ["HOME", "/home/maia"],
      ["PATH", "/usr/bin:/bin"],
    ]),
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: scriptedQuery(script),
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: (input) =>
      Effect.sync(() => {
        limits.push({ ...input });
      }),
    resolveExecutable: () => Effect.succeed({ executable: claude }),
    sessionCredential: (sessionId) =>
      Effect.succeed({
        credentialFile: join(root, "state", sessionId, "credential"),
        origin: "http://127.0.0.1:41999",
      }),
    workerCli: ownWorkerCli(process.execPath),
  };
  return { dependencies, limits, log, root };
};

export type Conversation = Effect.Success<
  ReturnType<typeof openClaudeConversation>
>;

export const run = <TValue>(input: {
  readonly request?: ExecutorSessionActivationInput["request"];
  readonly script: Script;
  readonly use: (conversation: Conversation) => Effect.Effect<TValue, unknown>;
}) =>
  setup(input.script).then(async (context) => ({
    ...context,
    value: await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root, input.request),
          dependencies: context.dependencies,
        }).pipe(Effect.flatMap(input.use)),
      ),
    ),
  }));
