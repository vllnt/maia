import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Connection, SessionStreamRecord } from "@maiaos/protocol";
import { ConfigProvider, Effect, Redacted, Semaphore } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  sandboxSocketBytes,
  sessionTemporaryRoot,
  UNIX_SOCKET_PATH_BYTES,
} from "../../../runtime/session-temporary/index.js";
import type { LaunchDirectory } from "../../../runtime/start-directory/index.js";
import { gatewayKeyRef } from "../../../secret-store/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
} from "../../../session/stream/index.js";
import { makeSessionTestDatabase } from "../../../testing/database.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../../testing/fake-gateway.js";
import { passedVariables } from "../../../testing/launcher-environment.js";
import { makeLeakScan } from "../../../testing/leak-scan.js";
import { makeMemorySecretStore } from "../../../testing/memory-secret-store.js";
import { sessionStreamOrderingViolations } from "../../../testing/session-stream-ordering.js";
import { skillFolder, syncedSkillAt } from "../../../testing/skills-sync.js";
import { MAIA_WORKER_SKILL } from "../../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import {
  makeInProcessGatewayProxy,
  tokenDigest,
} from "../../testing/gateway-proxy.js";
import { WORKER_MCP_SERVER, WORKER_MCP_TOOLS } from "../../worker-mcp/index.js";
import { claudeTurnMessageId } from "../messages/index.js";
import { loadClaudeRecording } from "../testing/agent-sdk.js";
import {
  activation,
  connection,
  type Conversation,
  directory,
  gatewayDriverPath,
  run,
  sandboxDriverPath,
  type Script,
  scriptedQuery,
  sdkMessage,
  setup,
  unrecognisedDriverPath,
  useSessionFixture,
} from "../testing/session-fixture.js";

import {
  claudeSessionLaunchRequest,
  requireExpectedClaudeSpawn,
} from "./launch.js";
import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
} from "./session.js";

useSessionFixture();

/** A `packages` folder under the root, with its identity moved by `skew` to model a swap. */
const packagesDirectory = async (
  root: string,
  skew: number,
): Promise<LaunchDirectory> => {
  const path = join(root, "packages");
  await mkdir(path, { recursive: true });
  const info = await stat(path);
  return { dev: info.dev, ino: info.ino + skew, path: await realpath(path) };
};

/** The Session's temporary folder for the fixture's runtime directory. */
const expectedTemporary = (root: string): string =>
  join(root, "ct", "0".repeat(16), "a96cbb90b1c4");

const settleOnce = (
  context: Awaited<ReturnType<typeof setup>>,
  launch: Partial<ExecutorSessionActivationInput> = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      openClaudeConversation({
        activation: {
          ...activation(context.root),
          access: "write",
          ...launch,
        },
        dependencies: context.dependencies,
      }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
    ),
  );
const launchedTemporary = async (
  context: Awaited<ReturnType<typeof setup>>,
): Promise<string | undefined> => {
  const launch = JSON.parse(await readFile(context.log, "utf8")) as {
    readonly env: Record<string, string>;
  };
  return launch.env.TMPDIR;
};

/** The error a Session start fails with when the stand-in exits at once. */
const startFailure = (driver: string) =>
  run({
    script: { driver, exitsAtStart: true },
    use: () => Effect.void,
  }).then(
    (): NodeRuntimeError | undefined => undefined,
    (error: unknown) => error as NodeRuntimeError,
  );

const settle = (conversation: Conversation, message: string) =>
  conversation
    .prompt({ message, requestId: "claude.turn.1", turnId: "turn_1" })
    .pipe(Effect.flatMap((prompted) => Effect.result(prompted.settled)));

describe("Claude Code Session conversation", () => {
  it("launches Claude through the manager and settles a turn through the bridge", async () => {
    const { log, root, value } = await run({
      script: { subscriptionType: "Claude Max" },
      use: (conversation) =>
        settle(conversation, "read the README").pipe(
          Effect.flatMap((settled) =>
            (conversation.observe ?? Effect.die("unobservable")).pipe(
              Effect.map((observed) => ({ conversation, observed, settled })),
            ),
          ),
        ),
    });
    expect(value.settled).toMatchObject({
      success: {
        reportedSessionCostUsd: 0.01,
        responseText: "echo: read the README",
        tokenUsage: {
          cachedInputTokens: 4,
          inputTokens: 14,
          modelCallCount: 2,
          outputTokens: 3,
          reasoningOutputTokens: 0,
          totalTokens: 17,
        },
      },
    });
    expect(value.conversation.binding.runtimeThreadId).toMatch(
      /^[\da-f-]{36}$/u,
    );
    expect(value.observed.activity.lastEventKind).toBe("result:success");
    const launch = JSON.parse(await readFile(log, "utf8")) as {
      readonly argv: readonly string[];
      readonly env: Record<string, string>;
    };
    expect(launch.argv).toContain("--replay-user-messages");
    expect(launch.env).toMatchObject(
      Object.fromEntries([
        ["CLAUDE_AGENT_SDK_CLIENT_APP", "maia/0.0.0"],
        ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
        ["CLAUDE_CONFIG_DIR", join(root, "account")],
        ["DISABLE_AUTOUPDATER", "1"],
        ["HOME", "/home/maia"],
        ["TMPDIR", expectedTemporary(root)],
      ]),
    );
    expect(Object.keys(launch.env)).not.toContain("ANTHROPIC_API_KEY");
  });

  it("names the turn by the UUID its person message carries, which the Node keeps", async () => {
    const { value } = await run({
      script: { subscriptionType: "Claude Max" },
      use: (conversation) =>
        conversation
          .prompt({
            message: "hi",
            requestId: "claude.turn.1",
            turnId: "turn_1",
          })
          .pipe(Effect.tap(({ settled }) => settled)),
    });
    expect(value.nativeTurnId).toBe(claudeTurnMessageId("turn_1"));
  });

  it("announces the Session's leased ports as MAIA_PORTS and leaves PORT alone", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: {
            ...context.dependencies,
            environment: Object.fromEntries([
              ...Object.entries(context.dependencies.environment),
              ["PORT", "3000"],
            ]),
            leasedPorts: (sessionId) =>
              Effect.succeed(sessionId === "session_claude" ? [41_003] : []),
          },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    const launch = JSON.parse(await readFile(context.log, "utf8")) as {
      readonly env: Record<string, string>;
    };
    expect(launch.env).toMatchObject(
      Object.fromEntries([["MAIA_PORTS", "41003"]]),
    );
    expect(Object.keys(launch.env)).not.toContain("PORT");
  });

  it("hands the worker MCP entry the Session's credential file, and the process no MAIA_ variable (G1)", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const credentialFile = join(
      context.root,
      "state",
      "session-credentials",
      "session_claude",
      "credential",
    );
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: {
            ...context.dependencies,
            sessionCredential: () =>
              Effect.succeed({
                credentialFile,
                origin: "http://127.0.0.1:41999",
              }),
          },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    const launch = JSON.parse(await readFile(context.log, "utf8")) as {
      readonly argv: readonly string[];
      readonly env: Record<string, string>;
    };
    expect(launch.argv.join(" ")).toContain(
      JSON.stringify([
        "mcp",
        "--worker",
        "--credential-file",
        credentialFile,
        "--origin",
        "http://127.0.0.1:41999",
      ]).slice(1, -1),
    );
    expect(
      Object.keys(launch.env).filter((key) => key.startsWith("MAIA_")),
    ).toEqual([]);
  });

  it("asks the process host to deny the Session tree reads of the runtime directory and auth file", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
    const request = claudeSessionLaunchRequest({
      activation: activation(context.root),
      environment: {},
      readDenials,
      spawn: {
        args: [],
        command: "/usr/bin/claude",
        env: {},
        signal: new AbortController().signal,
      },
    });
    expect(request.readDenials).toEqual(readDenials);
    expect(request.filesystem).toBeUndefined();
    expect(request.owner.kind).toBe("claude-code-session");
    // A coding Session's tree asks for Claude's own sandbox, which holds the denials.
    const coding = claudeSessionLaunchRequest({
      activation: { ...activation(context.root), access: "write" },
      environment: {},
      readDenials,
      spawn: {
        args: [],
        command: "/usr/bin/claude",
        env: {},
        signal: new AbortController().signal,
      },
    });
    expect(coding.filesystem).toBe("vendor-sandbox");
    expect(coding.readDenials).toBeUndefined();
  });

  it("hands a coding worker's read denials, where they lie, to Claude's sandbox, its rules and Maia's guard", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const runtime = join(context.root, "runtime");
    const linked = join(context.root, "linked-runtime");
    await mkdir(runtime);
    await symlink(runtime, linked);
    // The auth file need not exist yet; Maia denies it where it would lie.
    const home = join(context.root, "home");
    await mkdir(home);
    await symlink(home, join(context.root, "linked-home"));
    const auth = join(context.root, "linked-home", "auth.json");
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const options = (access: ExecutorSessionActivationInput["access"]) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
              readDenials: [linked, auth],
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const reading = await options("read");
    expect(reading?.disallowedTools).toBeUndefined();
    const coding = await options("write");
    const located = [
      linked,
      await realpath(runtime),
      auth,
      join(await realpath(home), "auth.json"),
      join(context.root, "state"),
    ];
    expect(coding?.sandbox?.filesystem?.denyRead).toEqual(
      expect.arrayContaining(located),
    );
    // Claude's rules name an absolute path with two leading slashes.
    expect(coding?.disallowedTools).toEqual([
      ...located.flatMap((path) => [
        `Read(//${path.slice(1)})`,
        `Read(//${path.slice(1)}/**)`,
      ]),
      "Edit(//sys/**)",
    ]);
    const guard = coding?.hooks?.PreToolUse?.[0]?.hooks[0];
    const decision = await guard?.(
      Object.fromEntries([
        ["cwd", directory],
        ["hook_event_name", "PreToolUse"],
        ["session_id", "s"],
        [
          "tool_input",
          Object.fromEntries([["file_path", join(runtime, "auth.token")]]),
        ],
        ["tool_name", "Read"],
        ["tool_use_id", "t"],
        ["transcript_path", ""],
      ]) as Parameters<NonNullable<typeof guard>>[0],
      undefined,
      { signal: new AbortController().signal },
    );
    expect(JSON.stringify(decision)).toContain(
      "The path belongs to the Maia Node; no Session reads it.",
    );
    // Another Session's credential file: refused, never offered to a person.
    const other = await guard?.(
      Object.fromEntries([
        ["cwd", directory],
        ["hook_event_name", "PreToolUse"],
        ["session_id", "s"],
        [
          "tool_input",
          Object.fromEntries([
            [
              "file_path",
              join(
                context.root,
                "state",
                "session-credentials",
                "other",
                "credential",
              ),
            ],
          ]),
        ],
        ["tool_name", "Read"],
        ["tool_use_id", "t"],
        ["transcript_path", ""],
      ]) as Parameters<NonNullable<typeof guard>>[0],
      undefined,
      { signal: new AbortController().signal },
    );
    expect(JSON.stringify(other)).toContain(
      "The path belongs to the Maia Node; no Session reads it.",
    );
  });

  it("passes the Session's effort and Agent instruction to Claude Code exactly, and refuses an effort it lacks", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (
      chosen: { effort?: "max" | "ultra"; instruction?: string } = {},
    ) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              executor: {
                connectionId: "connection_claude",
                kind: "claude-code",
                ...chosen,
              },
            },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      );
    await open({ effort: "max", instruction: "Report only defects." });
    expect(seen.at(-1)).toMatchObject({
      effort: "max",
      systemPrompt: "Report only defects.",
    });
    await open();
    expect(seen.at(-1)?.effort).toBeUndefined();
    expect(seen.at(-1)?.systemPrompt).toBeUndefined();
    const before = seen.length;
    await expect(open({ effort: "ultra" })).rejects.toMatchObject({
      message: expect.stringContaining("effort"),
    });
    expect(seen).toHaveLength(before);
  });

  it("takes the Session's new model and effort before a turn, and only what changed", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const calls: string[] = [];
    const query = context.dependencies.query;
    const turn = (
      conversation: Conversation,
      index: number,
      settings: NonNullable<Parameters<Conversation["prompt"]>[0]["settings"]>,
    ) =>
      conversation
        .prompt({
          message: `turn ${String(index)}`,
          requestId: `claude.turn.${String(index)}`,
          settings,
          turnId: `turn_${String(index)}`,
        })
        .pipe(Effect.flatMap((prompted) => prompted.settled));
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: {
            ...activation(context.root),
            executor: {
              connectionId: "connection_claude",
              kind: "claude-code",
              model: "model-a",
            },
          },
          dependencies: {
            ...context.dependencies,
            query: (request) =>
              Object.assign(query(request), {
                applyFlagSettings: (settings: { effortLevel?: unknown }) => {
                  calls.push(`effort ${String(settings.effortLevel)}`);
                  return Promise.resolve();
                },
                setModel: (model?: string) => {
                  calls.push(`model ${String(model)}`);
                  return Promise.resolve();
                },
              }),
          },
        }).pipe(
          Effect.flatMap((conversation) =>
            Effect.gen(function* () {
              yield* turn(conversation, 1, {});
              yield* turn(conversation, 2, { useDefaultEffort: true });
              yield* turn(conversation, 3, { useDefaultEffort: true });
              yield* turn(conversation, 4, { effort: "low", model: "model-b" });
              yield* turn(conversation, 5, { effort: "low", model: "model-b" });
              // A level Claude Code does not define is never mapped to another.
              yield* turn(conversation, 6, {
                effort: "ultra",
                model: "model-b",
              });
              yield* turn(conversation, 7, {
                effort: "high",
                model: "model-a",
              });
              yield* turn(conversation, 8, { model: "model-a" });
            }),
          ),
        ),
      ),
    );
    expect(calls).toEqual([
      "effort null",
      "model model-b",
      "effort low",
      "model model-a",
      "effort high",
      "effort null",
    ]);
  });

  it("gives a worker the repository's AGENTS.md and CLAUDE.md as instructions, and loads none of its settings", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    await writeFile(join(directory, "AGENTS.md"), "Quote P9-MARKER.\n");
    await writeFile(join(directory, "CLAUDE.md"), "Prefer pnpm.\n");
    try {
      await Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: activation(context.root),
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return context.dependencies.query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      );
    } finally {
      await rm(join(directory, "AGENTS.md"));
      await rm(join(directory, "CLAUDE.md"));
    }
    expect(seen.at(-1)?.systemPrompt).toEqual({
      append:
        "Instructions from the repository's AGENTS.md:\n\nQuote P9-MARKER.\n\nInstructions from the repository's CLAUDE.md:\n\nPrefer pnpm.",
      preset: "claude_code",
      type: "preset",
    });
    expect(seen.at(-1)?.settingSources).toEqual([]);
  });

  it("starts and resumes Claude in the Session's start directory and keeps the sandbox on the root", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const dependencies = {
      ...context.dependencies,
      query: (request: Parameters<ClaudeQueryFunction>[0]) => {
        seen.push(request.options);
        return query(request);
      },
    };
    const open = async (
      launch: Partial<ExecutorSessionActivationInput>,
      skew: number,
    ) => {
      const startDirectory = await packagesDirectory(context.root, skew);
      return Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              ...launch,
              startDirectory,
            },
            dependencies,
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => ({ options: seen.at(-1), startDirectory }));
    };
    const started = await open({}, 0);
    expect(started.options?.cwd).toBe(started.startDirectory.path);
    const rooted = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: { ...activation(context.root), access: "write" },
          dependencies,
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    ).then(() => seen.at(-1));
    expect(started.options?.sandbox).toEqual(rooted?.sandbox);
    const resumed = await open(
      {
        request: {
          kind: "resume",
          runtimeSessionId: "11111111-1111-4111-8111-111111111111",
          runtimeThreadId: "11111111-1111-4111-8111-111111111111",
        },
      },
      0,
    );
    expect(resumed.options?.cwd).toBe(resumed.startDirectory.path);
  });

  it("fails closed before it spawns Claude when the start directory changed", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const startDirectory = await packagesDirectory(context.root, 1);
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), startDirectory },
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
  });

  it("gives a coding worker the editors and a sandboxed Bash confined to its worktree", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const options = (access: ExecutorSessionActivationInput["access"]) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const reading = await options("read");
    expect(reading?.tools).toEqual(["Glob", "Grep", "Read", "ToolSearch"]);
    expect(reading?.sandbox).toBeUndefined();
    const coding = await options("write");
    expect(coding?.tools).toEqual([
      "Glob",
      "Grep",
      "Read",
      "Bash",
      "Edit",
      "NotebookEdit",
      "Write",
      "ToolSearch",
    ]);
    expect(coding?.allowedTools).toEqual([
      ...(coding?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(coding?.mcpServers).toEqual({
      [WORKER_MCP_SERVER]: {
        args: [
          "-c",
          'cd / && exec "$@"',
          "maia-worker-mcp",
          await realpath(process.execPath),
          fileURLToPath(
            new URL(
              "../../../../../../apps/cli/dist/bin/maia.mjs",
              import.meta.url,
            ),
          ),
          "mcp",
          "--worker",
          "--credential-file",
          join(context.root, "state", "session_claude", "credential"),
          "--origin",
          "http://127.0.0.1:41999",
        ],
        command: "/bin/sh",
      },
    });
    const temporary = expectedTemporary(context.root);
    expect(coding?.sandbox).toEqual({
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      credentials: {
        envVars: [
          { mode: "deny", name: "ANTHROPIC_AUTH_TOKEN" },
          { mode: "deny", name: "ANTHROPIC_BASE_URL" },
        ],
      },
      enabled: true,
      failIfUnavailable: true,
      filesystem: {
        allowRead: [directory, temporary],
        allowWrite: [directory, temporary],
        denyRead: [
          "/home/maia",
          "/Users",
          "/home",
          "/root",
          "/Volumes",
          "/mnt",
          "/media",
          join(context.root, "state"),
          join(context.root, "ct"),
          dirname(directory),
          dirname(dirname(directory)),
        ],
        denyWrite: [join(context.root, "state")],
      },
      network: { allowedDomains: [] },
    });
    expect(coding?.settingSources).toEqual([]);
    expect(coding?.permissionMode).toBe("dontAsk");
  });

  it("hands a coding worker Maia's worker Skill as a launch plugin and the Skill tool", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (preparation?: ActivationPreparation, script?: Script) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access: "write" },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return (script === undefined ? query : scriptedQuery(script))(
                  request,
                );
              },
            },
            ...(preparation === undefined ? {} : { preparation }),
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const injected: ActivationPreparation = {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    };
    const plugin = join(
      context.root,
      "state",
      "harness",
      "claude",
      "worker-skills",
      MAIA_WORKER_SKILL.digest.slice(0, 32),
    );
    const options = await open(injected);
    expect(options?.plugins).toEqual([
      { path: plugin, skipMcpDiscovery: true, type: "local" },
    ]);
    expect(options?.skills).toEqual(["maia:maia-worker"]);
    expect(options?.tools).toContain("Skill");
    expect(options?.allowedTools).toEqual([
      ...(options?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(options?.settingSources).toEqual([]);
    expect(
      await readFile(join(plugin, "skills/maia-worker/SKILL.md"), "utf8"),
    ).toBe(MAIA_WORKER_SKILL.markdown);
    expect(
      JSON.parse(
        await readFile(join(plugin, ".claude-plugin/plugin.json"), "utf8"),
      ),
    ).toMatchObject({ name: "maia" });
    await expect(readdir(join(context.root, "account"))).resolves.toEqual([]);

    const asking = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: { ...activation(context.root), access: "write" },
          dependencies: {
            ...context.dependencies,
            approvals: {
              ask: () => Effect.succeed({ decision: "deny", reason: "no" }),
            },
            query: (request) => {
              seen.push(request.options);
              return query(request);
            },
          },
          preparation: injected,
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    ).then(() => seen.at(-1));
    expect(asking?.tools).toEqual(
      expect.arrayContaining(["AskUserQuestion", "Skill"]),
    );
    expect(asking?.plugins).toEqual(options?.plugins);

    const plain = await open();
    expect(plain?.plugins).toBeUndefined();
    expect(plain?.skills).toBeUndefined();
    expect(plain?.tools).not.toContain("Skill");
    const stale = await open({
      skills: [{ digest: "0".repeat(64), name: "maia-worker" }],
    });
    expect(stale?.plugins).toBeUndefined();

    await expect(
      open(injected, {
        args: ["--plugin-dir", plugin],
        subscriptionType: "Claude Max",
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await expect(
      open(injected, {
        args: ["--plugin-dir-no-mcp", join(context.root, "elsewhere")],
        subscriptionType: "Claude Max",
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("names each synced Skill for the Skill tool, from the Session's own plugin (D-234)", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const notes = await syncedSkillAt(
      join(context.root, "skills-sync"),
      ["team", "team-notes"],
      skillFolder("# notes\n"),
    );
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: {
            ...context.dependencies,
            query: (request) => {
              seen.push(request.options);
              return context.dependencies.query(request);
            },
          },
          preparation: {
            skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
            syncedSkills: [notes],
          },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    const options = seen.at(-1);
    expect(options?.skills).toEqual(["maia:maia-worker", "maia:team-notes"]);
    expect(options?.tools).toContain("Skill");
    expect(options?.plugins).toEqual([
      {
        path: join(
          context.root,
          "state",
          "harness",
          "claude",
          "session-skills",
          activation(context.root).sessionId,
        ),
        skipMcpDiscovery: true,
        type: "local",
      },
    ]);
  });

  it("gives every read-only Session the worker MCP and Skill, whatever its role (D-480)", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (
      role: "orchestrator" | "worker",
      preparation: ActivationPreparation,
    ) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), role },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
            preparation,
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const injected: ActivationPreparation = {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    };
    const decide = async (
      options: (typeof seen)[number] | undefined,
      tool: string,
    ) => {
      const guard = options?.hooks?.PreToolUse?.[0]?.hooks[0];
      return JSON.stringify(
        await guard?.(
          Object.fromEntries([
            ["cwd", directory],
            ["hook_event_name", "PreToolUse"],
            ["session_id", "s"],
            ["tool_input", {}],
            ["tool_name", tool],
            ["tool_use_id", "t"],
            ["transcript_path", ""],
          ]) as Parameters<NonNullable<typeof guard>>[0],
          undefined,
          { signal: new AbortController().signal },
        ),
      );
    };
    const mcpTool = `mcp__${WORKER_MCP_SERVER}__context_show`;

    const orchestrator = await open("orchestrator", injected);
    expect(orchestrator?.tools).toEqual([
      "Glob",
      "Grep",
      "Read",
      "Skill",
      "ToolSearch",
    ]);
    expect(orchestrator?.allowedTools).toEqual([
      ...(orchestrator?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(Object.keys(orchestrator?.mcpServers ?? {})).toEqual([
      WORKER_MCP_SERVER,
    ]);
    expect(orchestrator?.skills).toEqual(["maia:maia-worker"]);
    expect(orchestrator?.sandbox).toBeUndefined();
    expect(await decide(orchestrator, mcpTool)).toBe(
      JSON.stringify({ continue: true }),
    );
    expect(await decide(orchestrator, "ToolSearch")).toBe(
      JSON.stringify({ continue: true }),
    );
    expect(await decide(orchestrator, "Write")).toContain('"deny"');

    const worker = await open("worker", injected);
    expect(worker?.tools).toEqual(orchestrator?.tools);
    expect(worker?.allowedTools).toEqual(orchestrator?.allowedTools);
    expect(Object.keys(worker?.mcpServers ?? {})).toEqual([WORKER_MCP_SERVER]);
    expect(worker?.skills).toEqual(["maia:maia-worker"]);
    expect(worker?.sandbox).toBeUndefined();
    expect(await decide(worker, mcpTool)).toBe(
      JSON.stringify({ continue: true }),
    );
    expect(await decide(worker, "Write")).toContain('"deny"');
  });

  it("closes an idle Session whose message stream is still waiting", async () => {
    const { value } = await run({
      script: { subscriptionType: "Claude Max" },
      use: (conversation) =>
        Effect.sleep("100 millis").pipe(Effect.as(conversation.binding)),
    });
    expect(value.runtimeThreadId).toMatch(/^[\da-f-]{36}$/u);
  }, 5000);

  it("resumes the recorded Claude session id after a restart", async () => {
    const recorded = "5f0c7a52-6d2b-4d5e-9f0e-0c3f1d6f2a11";
    const { value } = await run({
      request: {
        kind: "resume",
        runtimeSessionId: recorded,
        runtimeThreadId: recorded,
      },
      script: { subscriptionType: "Claude Pro" },
      use: (conversation) => Effect.succeed(conversation.binding),
    });
    expect(value.runtimeThreadId).toBe(recorded);
  });

  it("opens a new conversation under the recorded id when no turn reached the last one", async () => {
    const recorded = "8a1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
    const { log, value } = await run({
      request: {
        empty: true,
        kind: "resume",
        runtimeSessionId: recorded,
        runtimeThreadId: recorded,
      },
      script: { subscriptionType: "Claude Pro" },
      use: (conversation) =>
        settle(conversation, "hi").pipe(Effect.as(conversation.binding)),
    });
    expect(value.runtimeThreadId).toBe(recorded);
    const launch = JSON.parse(await readFile(log, "utf8")) as {
      readonly argv: readonly string[];
    };
    expect(launch.argv).toContain(`--session-id=${recorded}`);
    expect(launch.argv.join(" ")).not.toContain("--resume");
  });

  it("fails closed without a subscription login or with a flag outside the profile", async () => {
    await expect(
      run({ script: {}, use: () => Effect.void }),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    await expect(
      run({
        script: {
          args: ["--dangerously-skip-permissions"],
          subscriptionType: "Claude Max",
        },
        use: () => Effect.void,
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("says why Claude did not initialize: its exit, the SDK's class and a known cause, never its text", async () => {
    const sandbox = await startFailure(sandboxDriverPath);
    expect(sandbox).toMatchObject({
      code: "configuration_invalid",
      message:
        "Claude Code did not finish its initialization (exit code 1; Agent SDK process_exited_nonzero): its Bash sandbox cannot start on this host because bubblewrap (bwrap) and socat are not installed. Install them, for example with 'apt install bubblewrap socat'.",
    });
    expect(Buffer.byteLength(sandbox?.message ?? "")).toBeLessThanOrEqual(256);
    const unrecognised = await startFailure(unrecognisedDriverPath);
    expect(unrecognised).toMatchObject({
      code: "transport_failed",
      message:
        "Claude Code did not finish its initialization (exit code 3; Agent SDK process_exited_nonzero). Maia keeps no copy of its 54 bytes of error output; run 'maia doctor'.",
    });
    expect(unrecognised?.message).not.toContain("sk-ant");
  });

  it("moves a coding Session's temporary folder to the short private per-user folder when the runtime folder is too long for its sockets", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const runtimeDirectory = join(
      context.root,
      "s".repeat(80),
      "maia",
      "0".repeat(16),
    );
    const root = sessionTemporaryRoot(runtimeDirectory);
    expect(root).toMatch(/^\/tmp\/maia-\d+\/ct-[\da-f]{12}$/u);
    try {
      await settleOnce(context, { runtimeDirectory });
      const temporary = await launchedTemporary(context);
      expect(temporary?.startsWith(`${root}/`)).toBe(true);
      expect(
        sandboxSocketBytes({
          runtimeDirectory,
          sessionId: activation(context.root).sessionId,
        }),
      ).toBeLessThanOrEqual(UNIX_SOCKET_PATH_BYTES);
      const folders = await Promise.all(
        [dirname(root), root, temporary ?? ""].map((folder) => lstat(folder)),
      );
      expect(
        folders.map((info) => [info.isDirectory(), info.mode & 0o777]),
      ).toEqual([
        [true, 0o700],
        [true, 0o700],
        [true, 0o700],
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  describe("the Session's temporary folder", () => {
    const recorded = "5f0c7a52-6d2b-4d5e-9f0e-0c3f1d6f2a11";
    it("is recreated private when a stopped Session is continued after it was removed", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      await settleOnce(context);
      await rm(temporary, { recursive: true });
      await settleOnce(context, {
        request: {
          kind: "resume",
          runtimeSessionId: recorded,
          runtimeThreadId: recorded,
        },
      });
      const resumed = await stat(temporary);
      expect(resumed.mode & 0o777).toBe(0o700);
      expect(await launchedTemporary(context)).toBe(temporary);
    });

    it("is used instead of the old folder under the state directory, which stays untouched", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const old = join(context.root, "state", "ct", "a96cbb90b1c4");
      await mkdir(old, { recursive: true });
      await writeFile(join(old, "left-over"), "x", "utf8");
      await settleOnce(context);
      expect(await launchedTemporary(context)).toBe(
        expectedTemporary(context.root),
      );
      expect(await readdir(old)).toEqual(["left-over"]);
    });

    it("tightens a folder left with loose permissions", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      await mkdir(temporary, { mode: 0o755, recursive: true });
      await chmod(temporary, 0o755);
      await settleOnce(context);
      const tightened = await stat(temporary);
      expect(tightened.mode & 0o777).toBe(0o700);
    });

    it("refuses a folder that is a link", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      const elsewhere = join(context.root, "elsewhere");
      await mkdir(elsewhere);
      await mkdir(dirname(temporary), { recursive: true });
      await symlink(elsewhere, temporary);
      await expect(settleOnce(context)).rejects.toMatchObject({
        code: "storage_failed",
      });
      expect(await readdir(elsewhere)).toEqual([]);
    });
  });
});

const GATEWAY_KEY = `fake${"0a".repeat(10)}`;

/** Every file under a root that holds the text, as paths relative to it. */
const filesContaining = async (root: string, text: string) => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map(async (entry) => ({
      path: join(entry.parentPath, entry.name).slice(root.length + 1),
      text: await readFile(join(entry.parentPath, entry.name), "utf8"),
    })),
  );
  return contents
    .filter((file) => file.text.includes(text))
    .map((file) => file.path);
};

type GatewayKeySource = "environment" | "store";

/** The Node environment a launch reads a referenced key from; the store source has none. */
const keyEnvironment = (source: GatewayKeySource, set = true) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env:
        source === "environment" && set
          ? { ["MAIA_GATEWAY_API_KEY"]: GATEWAY_KEY }
          : {},
    }),
  );

const gatewaySetup = async (
  fake: FakeGateway,
  state: "disabled" | "enabled",
  keySource: GatewayKeySource = "store",
) => {
  const context = await setup({ driver: gatewayDriverPath });
  const proxy = makeInProcessGatewayProxy();
  const secrets = makeMemorySecretStore();
  await Effect.runPromise(
    secrets.put(
      gatewayKeyRef("connection_gateway"),
      Redacted.make(GATEWAY_KEY),
    ),
  );
  const record: Connection = {
    ...connection(context.root),
    connectionId: "connection_gateway",
    executor: "gateway",
    gateway: {
      baseUrl: fake.baseUrl,
      ...(keySource === "environment"
        ? { keyEnv: "MAIA_GATEWAY_API_KEY" }
        : {}),
    },
    state,
  };
  const usage: unknown[] = [];
  const dependencies: ClaudeExecutorDependencies = {
    ...context.dependencies,
    gatewayProxy: proxy.proxy,
    readConnection: () => Effect.succeed(record),
    recordUsage: (...input) =>
      Effect.sync(() => {
        usage.push(input);
      }),
    // A referenced key needs no secret store: the Node has none to give.
    ...(keySource === "store" ? { secrets } : {}),
  };
  const gatewayActivation: ExecutorSessionActivationInput = {
    ...activation(context.root),
    executor: {
      connectionId: "connection_gateway",
      kind: "claude-code",
      model: "anthropic/claude-sonnet-4.5",
    },
  };
  return {
    ...context,
    activation: gatewayActivation,
    dependencies,
    proxy,
    usage,
  };
};

const throughTurnEnd = (
  take: Effect.Effect<readonly SessionStreamRecord[], unknown>,
): Effect.Effect<SessionStreamRecord[], unknown> =>
  take.pipe(
    Effect.flatMap((records) =>
      records.some((record) => record.type === "turn.completed")
        ? Effect.succeed([...records])
        : throughTurnEnd(take).pipe(
            Effect.map((rest) => [...records, ...rest]),
          ),
    ),
  );

describe("Claude Code Session item stream", () => {
  it("streams the prompt and Claude's messages to an attached viewer", async () => {
    const recording = await loadClaudeRecording("tools");
    const context = await setup({
      beforeResult: recording.messages.filter(
        (message) => message.type !== "result",
      ),
      subscriptionType: "Claude Max",
    });
    const records = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_claude",
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_claude");
          const ingest = yield* hub.openIngest("session_claude");
          const conversation = yield* openClaudeConversation({
            activation: activation(context.root),
            dependencies: context.dependencies,
            items: ingest.items,
          });
          ingest.turnStarted("turn_claude");
          const settled = yield* settle(conversation, "read the README");
          ingest.turnCompleted(
            settled._tag === "Success" ? "completed" : "failed",
          );
          return yield* throughTurnEnd(viewer.take);
        }),
      ),
    );
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    const completed = records.flatMap((record) =>
      record.type === "item.completed" ? [record.item] : [],
    );
    expect(completed.map((item) => item.kind)).toEqual([
      "message",
      "tool_call",
      "command",
      "file_change",
      "file_change",
      "command",
      "message",
      "usage",
    ]);
    expect(completed[0]).toEqual({
      kind: "message",
      role: "user",
      text: "read the README",
    });
    expect(records.at(-1)).toMatchObject({
      status: "completed",
      type: "turn.completed",
    });
  });
});

describe("Claude Code Session with unreadable frames", () => {
  it("drops frames it cannot read and still settles the turn and its stream", async () => {
    const context = await setup({
      beforeResult: [
        sdkMessage([["type", "assistant"]]),
        sdkMessage([
          ["message", Object.fromEntries([["content", [JSON.parse("null")]]])],
          ["type", "assistant"],
        ]),
        sdkMessage([
          ["message", {}],
          ["type", "user"],
        ]),
        sdkMessage([
          ["event", Object.fromEntries([["type", "message_start"]])],
          ["type", "stream_event"],
        ]),
      ],
      subscriptionType: "Claude Max",
    });
    const records = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_claude",
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_claude");
          const ingest = yield* hub.openIngest("session_claude");
          const conversation = yield* openClaudeConversation({
            activation: activation(context.root),
            dependencies: context.dependencies,
            items: ingest.items,
          });
          ingest.turnStarted("turn_claude");
          const settled = yield* settle(conversation, "hi");
          expect(settled).toMatchObject({
            success: { responseText: "echo: hi" },
          });
          ingest.turnCompleted("completed");
          return yield* throughTurnEnd(viewer.take);
        }),
      ).pipe(Effect.timeout("10 seconds")),
    );
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    expect(
      records.flatMap((record) =>
        record.type === "item.completed" ? [record.item.kind] : [],
      ),
    ).toEqual(["message", "usage"]);
  });
});

describe("Claude Code Session on a gateway Connection", () => {
  let fake: FakeGateway | undefined;
  afterAll(async () => {
    await fake?.close();
  });

  it.each(["store", "environment"] as const)(
    "sends each turn to the gateway with its bearer token and keeps the key out of argv and files (key from the %s)",
    async (source) => {
      await fake?.close();
      fake = await startFakeGateway();
      const context = await gatewaySetup(fake, "enabled", source);
      const scan = makeLeakScan();
      const settled = await Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: context.activation,
            dependencies: context.dependencies,
            items: scan.items,
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ).pipe(
          Effect.provide(keyEnvironment(source)),
          Effect.provide(scan.logs),
        ),
      );
      expect(settled).toMatchObject({ success: { responseText: "echo: hi" } });
      expect(
        fake.requests.map(({ authorization, method, path }) => ({
          authorization,
          method,
          path,
        })),
      ).toEqual([
        {
          authorization: `Bearer ${GATEWAY_KEY}`,
          method: "POST",
          path: "/v1/messages",
        },
      ]);
      expect(JSON.parse(fake.requests[0]?.body ?? "{}")).toMatchObject({
        model: "anthropic/claude-sonnet-4.5",
      });
      const launch = JSON.parse(await readFile(context.log, "utf8")) as {
        readonly argv: readonly string[];
        readonly env: Record<string, string>;
      };
      expect(passedVariables(Object.keys(launch.env))).toEqual(
        [
          "ANTHROPIC_AUTH_TOKEN",
          "ANTHROPIC_BASE_URL",
          "ANTHROPIC_MODEL",
          "CLAUDE_AGENT_SDK_CLIENT_APP",
          "CLAUDE_CODE_ENTRYPOINT",
          "CLAUDE_CONFIG_DIR",
          "DISABLE_AUTOUPDATER",
          "HOME",
          "PATH",
          "TMPDIR",
        ].toSorted(),
      );
      expect(launch.env.ANTHROPIC_BASE_URL).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+$/u,
      );
      expect(launch.env.ANTHROPIC_BASE_URL).not.toBe(fake.baseUrl);
      expect(context.proxy.tokens).toHaveLength(1);
      expect(launch.env.ANTHROPIC_AUTH_TOKEN).toBe(
        tokenDigest(context.proxy.tokens[0] ?? ""),
      );
      expect(launch.env.ANTHROPIC_AUTH_TOKEN).not.toBe(
        tokenDigest(GATEWAY_KEY),
      );
      expect(JSON.stringify(launch.env)).not.toContain(GATEWAY_KEY);
      expect(context.proxy.requests.map(({ sessionId }) => sessionId)).toEqual([
        context.activation.sessionId,
      ]);
      expect(launch.env.CLAUDE_CONFIG_DIR).toBe(
        join(
          context.root,
          "state",
          "harness",
          "claude",
          "session_claude",
          "config",
        ),
      );
      expect(launch.argv.join(" ")).not.toContain(GATEWAY_KEY);
      expect(await filesContaining(context.root, GATEWAY_KEY)).toEqual([]);
      expect(scan.count()).toBeGreaterThan(0);
      expect(scan.text()).not.toContain(GATEWAY_KEY);
      expect(JSON.stringify(settled)).not.toContain(GATEWAY_KEY);
      expect(context.limits).toEqual([]);
      expect(context.usage).toEqual([]);
    },
  );

  it("refuses to launch when the referenced variable is not set, naming the Connection and starting nothing", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "enabled", "environment");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ).pipe(Effect.provide(keyEnvironment("environment", false))),
      ),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringMatching(/'claude-work'.*MAIA_GATEWAY_API_KEY/u),
    });
    await expect(readFile(context.log, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(fake.requests).toHaveLength(before);
    expect(context.proxy.requests).toEqual([]);
  });

  it("refuses to launch a gateway Session on a Node that cannot start its proxy, starting nothing", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "enabled");
    const { gatewayProxy: _proxy, ...withoutProxy } = context.dependencies;
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: context.activation,
            dependencies: withoutProxy,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("model proxy"),
    });
    await expect(readFile(context.log, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(fake.requests).toHaveLength(before);
  });

  it("ends the Session when its proxy is lost for good", async () => {
    fake ??= await startFakeGateway();
    const context = await gatewaySetup(fake, "enabled");
    const loss = makeNodeRuntimeError("transport_failed", "proxy lost");
    const losing = makeInProcessGatewayProxy(Effect.fail(loss));
    const failure = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: context.activation,
          dependencies: { ...context.dependencies, gatewayProxy: losing.proxy },
        }).pipe(
          Effect.flatMap((conversation) => Effect.flip(conversation.failure)),
        ),
      ),
    );
    expect(failure).toBe(loss);
  });

  it("fails closed when the gateway Connection is disabled", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "disabled");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(fake.requests).toHaveLength(before);
    expect(context.proxy.requests).toEqual([]);
  });

  it("starts no proxy for a vendor-login Session", async () => {
    const context = await setup({ subscriptionType: "synthetic plan" });
    const proxy = makeInProcessGatewayProxy();
    const settled = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: { ...context.dependencies, gatewayProxy: proxy.proxy },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    expect(settled).toMatchObject({ success: { responseText: "echo: hi" } });
    expect(proxy.requests).toEqual([]);
  });
});

const SESSION_UUID = "6f1c8f0e-52e1-4b1f-9a8c-0d0f5f3f7a11";

/** The permission mode and Session id the Agent SDK writes for a new worker. */
const identity = [
  "--permission-mode",
  "dontAsk",
  `--session-id=${SESSION_UUID}`,
];

describe("Claude worker MCP boundary", () => {
  it("admits only the exact generated config and refuses changes, duplication and non-strict launches", () => {
    const workerMcp = {
      args: ["mcp", "--worker"],
      command: "/opt/maia/bin/maia",
    };
    const config = JSON.stringify({
      mcpServers: { [WORKER_MCP_SERVER]: workerMcp },
    });
    const expected = {
      access: "read" as const,
      executable: "/opt/claude",
      readDenials: [],
      session: { id: SESSION_UUID, resumed: false },
      workerMcp,
      workingDirectory: "/worktree",
    };
    const request = {
      args: [
        "--strict-mcp-config",
        "--mcp-config",
        config,
        "--setting-sources=",
        ...identity,
      ],
      command: expected.executable,
      cwd: expected.workingDirectory,
      env: {},
      signal: new AbortController().signal,
    };
    expect(requireExpectedClaudeSpawn(request, expected)).toBe(request);
    [
      ["--mcp-config", config, "--setting-sources=", ...identity],
      [...request.args, "--mcp-config", config],
      [
        "--strict-mcp-config",
        "--mcp-config",
        config.replace("--worker", "--other"),
        "--setting-sources=",
        ...identity,
      ],
      ["--strict-mcp-config", "--setting-sources=", ...identity],
    ].forEach((arguments_) => {
      expect(
        requireExpectedClaudeSpawn({ ...request, args: arguments_ }, expected),
      ).toMatchObject({ code: "configuration_invalid" });
    });
  });

  it("refuses any flag the Agent SDK writes twice, whatever its name", () => {
    const workerMcp = {
      args: ["mcp", "--worker"],
      command: "/opt/maia/bin/maia",
    };
    const expected = {
      access: "read" as const,
      executable: "/opt/claude",
      readDenials: [],
      session: { id: SESSION_UUID, resumed: false },
      workerMcp,
      workingDirectory: "/worktree",
    };
    const base = [
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: { [WORKER_MCP_SERVER]: workerMcp } }),
      "--setting-sources=",
      ...identity,
    ];
    const decide = (extra: readonly string[]) =>
      requireExpectedClaudeSpawn(
        {
          args: [...base, ...extra],
          command: expected.executable,
          cwd: expected.workingDirectory,
          env: {},
          signal: new AbortController().signal,
        },
        expected,
      );
    const flags = [
      ["--allowedTools", "Read"],
      ["--effort", "high"],
      ["--input-format", "stream-json"],
      ["--output-format", "stream-json"],
      ["--tools", "Read"],
      ["--verbose"],
    ];
    expect(flags.map((flag) => "code" in decide(flag))).toEqual(
      flags.map(() => false),
    );
    expect(flags.map((flag) => "code" in decide([...flag, ...flag]))).toEqual(
      flags.map(() => true),
    );
  });
});

/** Inline settings, as the Agent SDK passes them. */
const settings = (value: unknown) => ["--settings", JSON.stringify(value)];

describe("Claude coding worker sandbox boundary", () => {
  const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
  const sandbox = {
    allowUnsandboxedCommands: false,
    enabled: true,
    failIfUnavailable: true,
    filesystem: {
      allowWrite: ["/worktree"],
      denyRead: ["/home", ...readDenials],
    },
  };
  const expected = {
    access: "write" as const,
    executable: "/opt/claude",
    readDenials,
    sandbox,
    session: { id: SESSION_UUID, resumed: false },
    workingDirectory: "/worktree",
  };
  const rules = [
    "--disallowedTools",
    [
      ...readDenials.flatMap((path) => [`Read(/${path})`, `Read(/${path}/**)`]),
      "Edit(//sys/**)",
    ].join(","),
  ];
  const admitted = [
    ...settings({ sandbox }),
    "--setting-sources=",
    ...rules,
    ...identity,
  ];
  const request = (arguments_: readonly string[]) => ({
    args: [...arguments_],
    command: expected.executable,
    cwd: expected.workingDirectory,
    env: {},
    signal: new AbortController().signal,
  });
  const decided = (arguments_: readonly string[]) =>
    requireExpectedClaudeSpawn(request(arguments_), expected);

  it("admits Maia's exact sandbox settings, no setting sources and its denial rules", () => {
    expect(decided(admitted)).toMatchObject({ args: admitted });
    // A reading worker's tree keeps Landlock; it carries no settings or rules.
    expect(
      requireExpectedClaudeSpawn(request(["--setting-sources=", ...identity]), {
        ...expected,
        access: "read",
      }),
    ).toMatchObject({ args: ["--setting-sources=", ...identity] });
  });

  it("refuses a repeated or swapped permission mode and Session identity, new or resumed", () => {
    const other = "11111111-2222-4333-8444-555555555555";
    const resumed = {
      ...expected,
      session: { id: SESSION_UUID, resumed: true },
    };
    const refusals = [
      decided([...admitted, "--permission-mode", "bypassPermissions"]),
      decided([...admitted, "--permission-mode", "dontAsk"]),
      decided([...admitted, `--resume=${other}`]),
      decided([...admitted, `--session-id=${other}`]),
      decided(
        admitted.filter((argument) => !argument.startsWith("--session-id")),
      ),
      decided(
        admitted.map((argument) =>
          argument === "dontAsk" ? "default" : argument,
        ),
      ),
      requireExpectedClaudeSpawn(request(admitted), resumed),
      requireExpectedClaudeSpawn(
        request([
          ...admitted.filter(
            (argument) => !argument.startsWith("--session-id"),
          ),
          `--resume=${SESSION_UUID}`,
          `--session-id=${other}`,
        ]),
        resumed,
      ),
    ].map((decision) => ("code" in decision ? decision.code : "admitted"));
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
    expect(
      requireExpectedClaudeSpawn(
        request([
          ...admitted.filter(
            (argument) => !argument.startsWith("--session-id"),
          ),
          `--resume=${SESSION_UUID}`,
        ]),
        resumed,
      ),
    ).toMatchObject({ command: "/opt/claude" });
  });

  it("refuses a missing, weakened, file-based, duplicate or conflicting setting", () => {
    const disabled = JSON.stringify({ sandbox: { enabled: false } });
    const refusals = [
      rules,
      ["--settings", disabled, "--setting-sources=", ...rules],
      ...[
        { allowUnsandboxedCommands: true },
        { enabled: false },
        { failIfUnavailable: false },
        { filesystem: { denyRead: [readDenials[0]] } },
      ].map((change) => [
        ...settings({ sandbox: { ...sandbox, ...change } }),
        "--setting-sources=",
        ...rules,
      ]),
      [
        ...settings({ apiKeyHelper: "/bin/true", sandbox }),
        "--setting-sources=",
        ...rules,
      ],
      [
        "--settings",
        "/worktree/.claude/settings.json",
        "--setting-sources=",
        ...rules,
      ],
      [...admitted, ...settings({ sandbox })],
      [...admitted, `--settings=${disabled}`],
      [...admitted, "--managed-settings", disabled],
      [...settings({ sandbox }), ...rules],
      [...settings({ sandbox }), "--setting-sources=project", ...rules],
      [...admitted, "--setting-sources", "user"],
      [...settings({ sandbox }), "--setting-sources="],
      [
        ...settings({ sandbox }),
        "--setting-sources=",
        "--disallowedTools",
        "Edit(//sys/**)",
      ],
      [...admitted, "--disallowed-tools", "Bash(true)"],
    ].map((arguments_) => {
      const decision = decided(arguments_);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
    expect(decided(rules)).toMatchObject({
      message:
        "The Agent SDK changed the settings or denial rules of a Claude Code worker.",
    });
  });

  it("refuses settings that differ from Maia's anywhere, even by an added field", () => {
    const refusals = [
      { ...sandbox, filesystem: { ...sandbox.filesystem, disabled: true } },
      {
        ...sandbox,
        filesystem: { ...sandbox.filesystem, allowRead: readDenials },
      },
      { ...sandbox, network: { allowedDomains: ["*"] } },
    ].map((changed) => {
      const decision = decided([
        ...settings({ sandbox: changed }),
        "--setting-sources=",
        ...rules,
      ]);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("reads the command line by the Agent SDK's grammar: a flag Claude would take as a value, after `--` or unknown refuses", () => {
    const hidden = (flag: string) => {
      const at = admitted.indexOf(flag);
      return [
        ...admitted.slice(0, at),
        "--system-prompt",
        ...admitted.slice(at),
      ];
    };
    const withoutSources = admitted.filter(
      (argument) => argument !== "--setting-sources=",
    );
    const refusals = [
      hidden("--setting-sources="),
      hidden("--settings"),
      hidden("--disallowedTools"),
      // A flag Claude would take as another flag's value.
      [
        ...withoutSources.slice(0, 2),
        "--allowedTools",
        "--setting-sources=",
        ...withoutSources.slice(2),
      ],
      [...withoutSources, "--", "--setting-sources="],
      [...admitted, "--debug"],
      [...admitted, "worktree-prompt"],
      [...admitted, "-p"],
      [...admitted.slice(0, -1), "--session-id"],
    ].map((arguments_) => {
      const decision = decided(arguments_);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("refuses a reading launch that carries settings or drops the empty setting sources", () => {
    const reading = { ...expected, access: "read" as const };
    const refusals = [
      [],
      [...settings({ sandbox }), "--setting-sources="],
      ["--setting-sources=project"],
      ["--setting-sources=", "--setting-sources=user"],
    ].map((arguments_) => {
      const decision = requireExpectedClaudeSpawn(request(arguments_), reading);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("refuses a coding Session whose command line turns Claude's sandbox off", async () => {
    const context = await setup({
      args: [
        "--strict-mcp-config",
        "--settings",
        JSON.stringify({ sandbox: { enabled: false } }),
      ],
      subscriptionType: "Claude Max",
    });
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access: "write" },
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });
});
