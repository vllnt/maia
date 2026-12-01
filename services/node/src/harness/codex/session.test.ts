import { mkdir, readdir, readFile, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import type { Connection } from "@maiaos/protocol";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Logger,
  Queue,
  Redacted,
  Schedule,
  Scope,
  Semaphore,
} from "effect";
import { constVoid } from "effect/Function";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, it } from "vitest";

import { makeApprovalService } from "../../approval/index.js";
import {
  failureDetailOf,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { gatewayKeyRef } from "../../secret-store/index.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../testing/fake-gateway.js";
import { makeLeakScan } from "../../testing/leak-scan.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../../testing/port-lease-database.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import type { GatewayLaunch } from "../gateway/index.js";
import { WORKER_MCP_SERVER, WORKER_MCP_TOOLS } from "../worker-mcp/index.js";

import {
  type CodexExecutorDependencies,
  freshTurnState,
  openCodexConversation,
  whileHeld,
} from "./session.js";
import {
  CODEX_WORKER_GIT_CONFIG,
  codexHostLaunch,
  codexProgramReads,
  codexSessionCacheDirectory,
  codexSessionGitConfigFile,
  codexSessionLaunch,
  codexWriteProfileArguments,
} from "./session-launch.js";
import { GATEWAY_DRIVER_SOURCE } from "./testing/gateway-driver-source.js";
import {
  activation,
  connection,
  directory,
  driverPath,
  type Harness,
  received,
  receivedMethods,
  settledCode,
  setup,
  useSessionFixture,
} from "./testing/session-fixture.js";

const GATEWAY_DRIVER_FILE = "gateway-driver.mjs";

useSessionFixture({ [GATEWAY_DRIVER_FILE]: GATEWAY_DRIVER_SOURCE });

const observe = (
  conversation: Effect.Success<ReturnType<typeof openCodexConversation>>,
) => conversation.observe ?? Effect.die(new Error("Codex must be observable."));

/** The error a turn failed with; a settled turn fails the test. */
const failureOf = (run: ConversationPromptRun) =>
  Effect.flip(
    run.settled.pipe(
      Effect.flatMap(() => Effect.die(new Error("The turn settled."))),
    ),
  );

/** Waits until the fake app-server received `count` turn interrupts. */
const untilInterrupts = (log: string, count: number) =>
  Effect.promise(() =>
    expect
      .poll(async () => {
        const methods = await receivedMethods(log);
        return methods.filter((method) => method === "turn/interrupt");
      })
      .toHaveLength(count),
  );

const untilReceived = (log: string, method: string) =>
  Effect.promise(() =>
    expect.poll(() => receivedMethods(log)).toContain(method),
  );

const withConversation = <TValue>(
  mode: string,
  use: (
    conversation: Effect.Success<ReturnType<typeof openCodexConversation>>,
    harness: Harness,
  ) => Effect.Effect<TValue, NodeRuntimeError>,
  options: {
    readonly effort?: "ultra";
    readonly request?: ExecutorSessionActivationInput["request"];
  } = {},
) =>
  setup(mode).then(({ dependencies, harness }) =>
    Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root, options.request, options.effort),
          dependencies,
        }).pipe(Effect.flatMap((conversation) => use(conversation, harness))),
      ),
    ).then((value) => ({ harness, value })),
  );

/** The app-server arguments one launch of this access used. */
const launchArguments = async (
  access: ExecutorSessionActivationInput["access"],
  preparation?: ActivationPreparation,
  extra: Partial<ExecutorSessionActivationInput> = {},
): Promise<string[]> => {
  const { dependencies, harness } = await setup("mcp");
  await Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: { ...activation(harness.root), access, ...extra },
        dependencies,
        ...(preparation === undefined ? {} : { preparation }),
      }),
    ),
  );
  return (
    JSON.parse(await readFile(`${harness.log}.launch`, "utf8")) as {
      argv: string[];
    }
  ).argv;
};

/** The `turn/start` parameters of one prompt on a Session with this effort. */
const turnStartParameters = (effort?: "ultra") =>
  withConversation(
    "happy",
    (conversation) =>
      conversation
        .prompt({ message: "hi", requestId: "codex.turn.1", turnId: "turn_1" })
        .pipe(Effect.flatMap((run) => run.settled)),
    effort === undefined ? {} : { effort },
  )
    .then(({ harness }) => received(harness.log))
    .then((messages) =>
      messages.find((message) => message.method === "turn/start"),
    );

/** The developer instructions a launch's arguments set, one `-c` value for each. */
const developerInstructionsOf = (argv: readonly string[]) =>
  argv.filter((value) => value.startsWith("developer_instructions="));

/** The `-c model=` overrides on a command line. */
const modelOverrides = (argv: readonly string[]) =>
  argv.filter(
    (argument, index) =>
      argv[index - 1] === "-c" && argument.startsWith("model="),
  );

describe("Codex app-server Session conversation", () => {
  it("launches the account's app-server and settles a turn with the final message", async () => {
    const { harness, value } = await withConversation("happy", (conversation) =>
      conversation
        .prompt({
          message: "summarize",
          requestId: "codex.turn.1",
          turnId: "turn_1",
        })
        .pipe(
          Effect.flatMap((run) => run.settled),
          Effect.flatMap((settled) =>
            observe(conversation).pipe(
              Effect.map((observed) => ({ conversation, observed, settled })),
            ),
          ),
        ),
    );
    expect(value.settled).toEqual({ responseText: "final answer" });
    expect(value.observed.activity).toMatchObject({
      declinedRequests: 0,
      eventCount: 7,
      lastEventKind: "turn/completed",
    });
    expect(value.observed.process).not.toBeNull();
    expect(value.conversation.binding).toEqual({
      runtimeSessionId: "thread_01",
      runtimeThreadId: "thread_01",
    });
    expect(value.conversation.executableVersion).toBe("0.153.4");
    const launchText = await readFile(`${harness.log}.launch`, "utf8");
    const launch = JSON.parse(launchText);
    expect(launch.argv).toEqual(
      expect.arrayContaining([
        "app-server",
        "--stdio",
        'default_permissions="maia-read"',
        "mcp_servers={}",
      ]),
    );
    expect(launch.env).toEqual(
      Object.fromEntries([
        ["CODEX_HOME", join(harness.root, "account")],
        [
          "TMPDIR",
          join(
            harness.root,
            "state",
            "harness",
            "codex",
            "session_codex",
            "tmp",
          ),
        ],
      ]),
    );
    const methods = await received(harness.log);
    expect(methods.map((message) => message.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "mcpServerStatus/list",
      "initialize",
      "initialized",
      "account/read",
      "thread/start",
      "turn/start",
    ]);
    expect(methods[7]?.params).toEqual({ cwd: directory });
    expect(launch.argv).toContain('approval_policy="never"');
  });

  it("passes the Session's effort on every turn it starts, and none when it has none", async () => {
    const withEffort = await turnStartParameters("ultra");
    expect(withEffort?.params).toMatchObject({ effort: "ultra" });
    const without = await turnStartParameters();
    expect(without?.params).not.toHaveProperty("effort");
  });

  it("disables every configured MCP server by name and the out-of-profile capabilities", async () => {
    const { harness } = await withConversation("mcp", () => Effect.void);
    const launch = JSON.parse(
      await readFile(`${harness.log}.launch`, "utf8"),
    ) as { argv: string[] };
    expect(launch.argv).toEqual(
      expect.arrayContaining([
        "mcp_servers.railway.enabled=false",
        'mcp_servers."odd.name".enabled=false',
        'web_search="disabled"',
        "computer_use",
        "hooks",
      ]),
    );
    expect(launch.argv[launch.argv.indexOf("hooks") - 1]).toBe("--disable");
  });

  it("runs a reading worker on maia-read and a coding worker on maia-write", async () => {
    const [reading, coding] = await Promise.all([
      launchArguments("read"),
      launchArguments("write"),
    ]);
    expect(reading).toContain('default_permissions="maia-read"');
    expect(reading.join(" ")).not.toContain("maia-write");
    expect(reading).not.toContain("default_mode_request_user_input");
    expect(coding).toEqual(
      expect.arrayContaining([
        'permissions.maia-write.extends=":read-only"',
        'default_permissions="maia-write"',
        'web_search="disabled"',
      ]),
    );
    expect(coding).not.toContain("default_mode_request_user_input");
    expect(coding.join(" ")).not.toContain("maia-read");
  });

  it("drops the prompt sections a worker cannot use and gives a coding worker the injected Skill as developer instructions", async () => {
    const injected = {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    };
    const [reading, coding, optedOut, stale] = await Promise.all([
      launchArguments("read", injected),
      launchArguments("write", injected),
      launchArguments("write", { skills: [] }),
      launchArguments("write", {
        skills: [{ digest: "c".repeat(64), name: "maia-worker" }],
      }),
    ]);
    const promptArguments = [
      "-c",
      "skills.include_instructions=false",
      "-c",
      "skills.bundled.enabled=false",
      "-c",
      "agents.enabled=false",
    ];
    const instructions = `developer_instructions=${JSON.stringify(MAIA_WORKER_SKILL.instructions)}`;
    expect(
      [reading, coding, optedOut, stale].map((argv) => {
        const start = argv.indexOf("skills.include_instructions=false") - 1;
        return argv.slice(start, start + promptArguments.length);
      }),
    ).toEqual([
      promptArguments,
      promptArguments,
      promptArguments,
      promptArguments,
    ]);
    expect(coding[coding.indexOf(instructions) - 1]).toBe("-c");
    expect(MAIA_WORKER_SKILL.instructions).toMatch(/^# Maia worker\n/u);
    expect(
      [reading, optedOut, stale].flatMap((argv) =>
        argv.filter((value) => value.startsWith("developer_instructions=")),
      ),
    ).toEqual([]);
  });

  it("gives the Project's instructions as developer instructions ahead of the Agent's, and alone for a Session without an Agent instruction", async () => {
    const project =
      '<maia-project-instructions project="project_01" revision="2">\nRun the tests.\n</maia-project-instructions>';
    const executor = {
      connectionId: "connection_codex",
      instruction: "Report only defects.",
      kind: "codex-cli",
    } as const;
    const [both, alone, agentOnly, neither] = await Promise.all([
      launchArguments("read", undefined, {
        executor,
        projectInstructions: project,
      }),
      launchArguments("read", undefined, { projectInstructions: project }),
      launchArguments("read", undefined, { executor }),
      launchArguments("read"),
    ]);
    expect(developerInstructionsOf(both)).toEqual([
      `developer_instructions=${JSON.stringify(`${project}\n\nReport only defects.`)}`,
    ]);
    expect(developerInstructionsOf(alone)).toEqual([
      `developer_instructions=${JSON.stringify(project)}`,
    ]);
    expect(developerInstructionsOf(agentOnly)).toEqual([
      `developer_instructions=${JSON.stringify("Report only defects.")}`,
    ]);
    expect(developerInstructionsOf(neither)).toEqual([]);
  });

  it("grants a coding worker its cache folder and the Git metadata its preparation allowed", async () => {
    const { dependencies, harness } = await setup("happy");
    const coding = { ...activation(harness.root), access: "write" as const };
    const cache = codexSessionCacheDirectory(coding);
    const gitConfigFile = codexSessionGitConfigFile(coding);
    await mkdir(join(cache, "left-by-a-worker"), { recursive: true });
    const gitRead = {
      commonDirectory: "/repo/.git",
      gitDirectory: "/repo/.git/worktrees/coder",
    };
    const during = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: coding,
          dependencies,
          preparation: { gitRead, skills: [] },
        }).pipe(
          Effect.andThen(
            Effect.promise(() =>
              Promise.all([readdir(cache), readFile(gitConfigFile, "utf8")]),
            ),
          ),
        ),
      ),
    );
    expect(during).toEqual([[], CODEX_WORKER_GIT_CONFIG]);
    await expect(readdir(cache)).rejects.toMatchObject({ code: "ENOENT" });
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { argv: string[]; env: string[] });
    const grants = {
      cacheDirectory: cache,
      gitConfigFile,
      gitRead,
      platform: process.platform,
    };
    expect(launches.at(-1)?.argv).toEqual(
      expect.arrayContaining([
        ...codexWriteProfileArguments(grants, {
          denials: [],
          reads: codexProgramReads(process.execPath, process.platform),
        }),
      ]),
    );
    expect(launches.at(-1)?.argv).toContain(
      `shell_environment_policy.set.GIT_CONFIG_GLOBAL=${JSON.stringify(gitConfigFile)}`,
    );
    expect(
      launches.flatMap((launch) =>
        launch.env.filter((name) => /^(?:GIT_|xcrun_db)/u.test(name)),
      ),
    ).toEqual([]);
    const reading = await launchArguments("read");
    expect(reading.join(" ")).not.toContain("cache");
    expect(reading.join(" ")).not.toContain("shell_environment_policy");
  });

  it("ends the Session when Codex starts an MCP server anyway", async () => {
    const { value } = await withConversation("mcp-leak", (conversation) =>
      Effect.flip(conversation.failure),
    );
    expect(value.code).toBe("configuration_invalid");
  });

  it("fails closed for a signed-out account and an unqualified Codex version", async () => {
    await expect(
      withConversation("signed-out", () => Effect.void),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    await expect(
      withConversation("old", () => Effect.void),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("records a vendor usage limit on the account and fails the turn", async () => {
    const { harness, value } = await withConversation("limit", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.2",
          turnId: "turn_2",
        })
        .pipe(Effect.flatMap(settledCode)),
    );
    expect(value).toBe("saturated");
    expect(harness.limits).toEqual([
      {
        connectionId: "connection_01",
        limitedUntil: new Date(1_791_046_697 * 1000).toISOString(),
      },
    ]);
  });

  it("fails a turn Codex refused with a reason that never repeats the provider's text", async () => {
    const { value } = await withConversation("unauthorized", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.401",
          turnId: "turn_01",
        })
        .pipe(Effect.flatMap(failureOf)),
    );
    expect(value.failure).toEqual({
      code: "authentication_failed",
      message:
        "The model provider rejected the credentials (HTTP 401). Check the Connection's sign-in or API key.",
    });
    expect(JSON.stringify(value.failure)).not.toContain("sk-");
  });

  it("fails at once and interrupts Codex when it retries a refused credential", async () => {
    const { value } = await withConversation(
      "auth-retry",
      (conversation, harness) =>
        conversation
          .prompt({
            message: "work",
            requestId: "codex.turn.auth",
            turnId: "turn_01",
          })
          .pipe(
            Effect.flatMap(failureOf),
            Effect.tap(() => untilReceived(harness.log, "turn/interrupt")),
          ),
    );
    expect(value.failure?.code).toBe("authentication_failed");
  });

  it("interrupts the native turn and declines vendor approval requests", async () => {
    const interrupted = await withConversation("interrupt", (conversation) =>
      conversation
        .prompt({
          message: "long work",
          requestId: "codex.turn.3",
          turnId: "turn_3",
        })
        .pipe(
          Effect.tap((run) => run.interrupt ?? Effect.void),
          Effect.flatMap(settledCode),
        ),
    );
    expect(interrupted.value).toBe("transport_failed");
    const sent = await received(interrupted.harness.log);
    expect(sent.at(-1)).toMatchObject({
      method: "turn/interrupt",
      params: { threadId: "thread_01", turnId: "turn_native" },
    });
    const approval = await withConversation("approval", (conversation) =>
      conversation
        .prompt({
          message: "try something",
          requestId: "codex.turn.4",
          turnId: "turn_4",
        })
        .pipe(
          Effect.flatMap((run) => run.settled),
          Effect.andThen(observe(conversation)),
        ),
    );
    expect(approval.value.activity.declinedRequests).toBe(1);
    const replies = await received(approval.harness.log);
    expect(replies).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: -32_000 }),
        id: "server_1",
      }),
    );
  });

  it("announces the Session's leased ports as MAIA_PORTS and leaves PORT alone", async () => {
    const { dependencies, harness } = await setup("happy");
    const leased: string[] = [];
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies: {
            ...dependencies,
            environment: Object.fromEntries([
              ...Object.entries(dependencies.environment),
              ["PORT", "3000"],
            ]),
            leasedPorts: (sessionId) =>
              Effect.sync(() => {
                leased.push(sessionId);
                return [41_001, 41_002];
              }),
          },
        }),
      ),
    );
    expect(leased).toEqual(["session_codex"]);
    const launch = JSON.parse(
      await readFile(`${harness.log}.launch`, "utf8"),
    ) as { readonly env: Readonly<Record<string, unknown>> };
    expect(launch.env).toMatchObject(
      Object.fromEntries([["MAIA_PORTS", "41001,41002"]]),
    );
    expect(launch.env).not.toHaveProperty("PORT");
  });

  it("hands the real launch, never the discovery app-server or argv, the Session's own credential", async () => {
    const { dependencies, harness } = await setup("happy");
    const minted: string[] = [];
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies: {
            ...dependencies,
            sessionCredential: (sessionId) =>
              Effect.sync(() => {
                minted.push(sessionId);
                return Object.fromEntries([
                  ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
                  ["MAIA_SESSION_CREDENTIAL", "c".repeat(43)],
                ]);
              }),
          },
        }),
      ),
    );
    expect(minted).toEqual(["session_codex"]);
    const logged = await readFile(`${harness.log}.launches`, "utf8");
    const launches = logged
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly argv: readonly string[];
            readonly credential?: string;
            readonly env: readonly string[];
            readonly origin?: string;
          },
      );
    expect(launches).toHaveLength(2);
    expect(launches[0]?.credential ?? undefined).toBeUndefined();
    expect(launches[0]?.origin ?? undefined).toBeUndefined();
    expect(launches[1]).toMatchObject({
      credential: "c".repeat(43),
      origin: "http://127.0.0.1:41999",
    });
    expect(launches.flatMap((launch) => launch.argv).join(" ")).not.toContain(
      "c".repeat(43),
    );
    expect(launches[1]?.env.filter((key) => key.startsWith("MAIA_"))).toEqual([
      "MAIA_NODE_ORIGIN",
      "MAIA_SESSION_CREDENTIAL",
    ]);
  });

  it("does not launch when its credential cannot be minted", async () => {
    const { dependencies, harness } = await setup("happy");
    const failure = await Effect.runPromise(
      Effect.flip(
        Effect.scoped(
          openCodexConversation({
            activation: activation(harness.root),
            dependencies: {
              ...dependencies,
              sessionCredential: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "A Session that has ended gets no credential.",
                  ),
                ),
            },
          }),
        ),
      ),
    );
    expect(failure.code).toBe("storage_conflict");
    const logged = await readFile(`${harness.log}.launches`, "utf8");
    expect(logged.trim().split("\n")).toHaveLength(1);
  });

  it("denies the runtime directory and auth file in Codex's own profile, never through the process host", async () => {
    const { dependencies, harness } = await setup("happy");
    const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
    const launch = codexSessionLaunch({
      activation: activation(harness.root),
      base: dependencies.environment,
      connection: connection(harness.root),
      disabledMcpServers: [],
      executable: "/usr/bin/codex",
      prefixArguments: [],
      profile: {
        access: "read",
        sandbox: { denials: readDenials, reads: ["/usr/bin/codex"] },
      },
    });
    expect(launch).not.toHaveProperty("readDenials");
    expect(launch.arguments_).toContain(
      'permissions.maia-read.filesystem={":root"="deny",":minimal"="read","/usr/bin/codex"="read","/run/user/1000/maia/abc"="deny","/home/u/.maia/auth.json"="deny",":workspace_roots"={"."="read"}}',
    );
  });

  it("gives a host app-server the host's memory cap and keeps a sandboxed one at 4 GiB (SELF-FU12)", async () => {
    const { dependencies, harness } = await setup("happy");
    const sandboxed = codexSessionLaunch({
      activation: activation(harness.root),
      base: dependencies.environment,
      connection: connection(harness.root),
      disabledMcpServers: [],
      executable: "/usr/bin/codex",
      prefixArguments: [],
      profile: { access: "read", sandbox: { denials: [], reads: [] } },
    }).maximumMemoryBytes;
    const host = codexHostLaunch({
      activation: { ...activation(harness.root), hostAuthority: {} },
      base: dependencies.environment,
      executable: "/usr/bin/codex",
      prefixArguments: [],
    }).maximumMemoryBytes;
    expect(sandboxed).toBe(4 * 1024 * 1024 * 1024);
    expect(host).toBe(64 * 1024 * 1024 * 1024);
  });

  it("passes the Session's model as one -c override on a worker, host and gateway command line", async () => {
    const { dependencies, harness } = await setup("happy");
    const base = activation(harness.root);
    const chosen = {
      ...base,
      executor: { ...base.executor, model: "model-large-1" },
    };
    const worker = (
      input: ExecutorSessionActivationInput,
      gateway?: GatewayLaunch,
    ) =>
      codexSessionLaunch({
        activation: input,
        base: dependencies.environment,
        connection: connection(harness.root),
        disabledMcpServers: [],
        executable: "/usr/bin/codex",
        ...(gateway === undefined ? {} : { gateway }),
        prefixArguments: [],
        profile: { access: "read", sandbox: { denials: [], reads: [] } },
      }).arguments_;
    const host = codexHostLaunch({
      activation: chosen,
      base: dependencies.environment,
      executable: "/usr/bin/codex",
      prefixArguments: [],
    }).arguments_;
    expect(modelOverrides(worker(chosen))).toEqual(['model="model-large-1"']);
    expect(modelOverrides(host)).toEqual(['model="model-large-1"']);
    expect(modelOverrides(worker(base))).toEqual([]);
    expect(
      modelOverrides(
        worker(chosen, {
          baseUrl: "https://gateway.example.com",
          key: Redacted.make("unused"),
          model: "model-large-1",
        }),
      ),
    ).toEqual(['model="model-large-1"']);
  });

  it("lets Codex on Linux read its own program, which its sandbox starts again", async () => {
    expect(
      codexProgramReads(
        "/home/u/.local/share/codex-cli/node_modules/@openai/codex/bin/codex.js",
        "linux",
      ),
    ).toEqual(["/home/u/.local/share/codex-cli/node_modules/@openai"]);
    expect(codexProgramReads("/opt/codex/bin/codex", "linux")).toEqual([
      "/opt/codex/bin/codex",
    ]);
    expect(
      codexProgramReads(
        "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js",
        "darwin",
      ),
    ).toEqual([]);
    const { dependencies, harness } = await setup("happy");
    const realHome = join(harness.root, "real-home");
    const linkedHome = join(harness.root, "linked-home");
    await mkdir(realHome);
    await symlink(realHome, linkedHome);
    const readDenials = [
      "/run/user/1000/maia/abc",
      join(linkedHome, ".maia", "auth.json"),
    ];
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...activation(harness.root), access: "write" },
          dependencies: { ...dependencies, platform: "linux", readDenials },
        }),
      ),
    );
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { argv: string[] });
    const filesystem = launches
      .at(-1)
      ?.argv.find((argument) =>
        argument.startsWith("permissions.maia-write.filesystem="),
      );
    expect(filesystem).toContain(`${JSON.stringify(process.execPath)}="read"`);
    expect(filesystem).toContain('"/run/user/1000/maia/abc"="deny"');
    expect(filesystem).toContain(
      `${JSON.stringify(join(linkedHome, ".maia", "auth.json"))}="deny"`,
    );
    expect(filesystem).toContain(
      `${JSON.stringify(join(await realpath(realHome), ".maia", "auth.json"))}="deny"`,
    );
  });

  it("resumes the recorded thread after a restart", async () => {
    const { harness, value } = await withConversation(
      "happy",
      (conversation) => Effect.succeed(conversation.binding),
      {
        request: {
          kind: "resume",
          runtimeSessionId: "thread_saved",
          runtimeThreadId: "thread_saved",
        },
      },
    );
    expect(value.runtimeThreadId).toBe("thread_saved");
    const methods = await received(harness.log);
    expect(methods.at(-1)).toMatchObject({
      method: "thread/resume",
      params: { threadId: "thread_saved" },
    });
  });

  it("resumes a thread whose history outgrows one exchange's bound", async () => {
    const { value } = await withConversation(
      "long-history",
      (conversation) => Effect.succeed(conversation.binding),
      {
        request: {
          kind: "resume",
          runtimeSessionId: "thread_long",
          runtimeThreadId: "thread_long",
        },
      },
    );
    expect(value.runtimeThreadId).toBe("thread_long");
  });
});

const GATEWAY_KEY = "gw_codex_key_0123456789";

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
  const { dependencies, harness } = await setup("gateway");
  const connectionId = "connection_gateway";
  const secrets = makeMemorySecretStore();
  await Effect.runPromise(
    secrets.put(gatewayKeyRef(connectionId), Redacted.make(GATEWAY_KEY)),
  );
  const record: Connection = {
    ...connection(harness.root),
    connectionId,
    executor: "gateway",
    gateway: {
      baseUrl: fake.baseUrl,
      ...(keySource === "environment"
        ? { keyEnv: "MAIA_GATEWAY_API_KEY" }
        : {}),
    },
    state,
  };
  return {
    activation: {
      ...activation(harness.root),
      executor: {
        connectionId,
        kind: "codex-cli",
        model: "openai/gpt-5",
      },
    } satisfies ExecutorSessionActivationInput,
    dependencies: {
      ...dependencies,
      readConnection: () => Effect.succeed(record),
      resolveExecutable: () =>
        Effect.succeed({
          executable: process.execPath,
          prefixArguments: [driverPath(GATEWAY_DRIVER_FILE), harness.log],
        }),
      // A referenced key needs no secret store: the Node has none to give.
      ...(keySource === "store" ? { secrets } : {}),
    } satisfies CodexExecutorDependencies,
    harness,
  };
};

describe("Codex reconnecting to an unreachable provider", () => {
  effectIt.effect(
    "fails the turn after a retry window with no progress and interrupts Codex",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("reconnect"),
        );
        const retried = yield* Deferred.make<true>();
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error")
                Deferred.doneUnsafe(retried, Effect.succeed(true));
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.reconnect",
          turnId: "turn_01",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* Deferred.await(retried);
        yield* TestClock.adjust("29 seconds");
        const early = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );
        yield* TestClock.adjust("1 second");
        const failure = yield* Fiber.join(settled);

        expect(early._tag).toBe("None");
        expect(failure.failure).toEqual({
          code: "connection_failed",
          message: "Codex could not reach the model provider.",
        });
        yield* untilReceived(harness.log, "turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );

  effectIt.effect(
    "bounds the window from the first retry after progress and names a 429",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("retry-progress-retry"),
        );
        const retries = yield* Queue.unbounded<true>();
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error") Queue.offerUnsafe(retries, true);
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.window",
          turnId: "turn_01",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* Queue.take(retries);
        yield* Queue.take(retries);
        yield* TestClock.adjust("30 seconds");
        const failure = yield* Fiber.join(settled);

        expect(failure.failure).toEqual({
          code: "rate_limited",
          message:
            "The model provider is limiting the request rate (HTTP 429).",
        });
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("Codex turn usage", () => {
  it("settles a completed turn with its tokens and model calls", async () => {
    const { value } = await withConversation("usage", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.usage",
          turnId: "turn_usage",
        })
        .pipe(Effect.flatMap((run) => run.settled)),
    );
    expect(value).toEqual({
      responseText: "final answer",
      tokenUsage: {
        cachedInputTokens: 90,
        inputTokens: 240,
        modelCallCount: 2,
        outputTokens: 10,
        reasoningOutputTokens: 2,
        totalTokens: 250,
      },
    });
  });
});

describe("Codex turns Maia fails while Codex still runs them", () => {
  it("keeps a turn whose retry text only mentions a 401", async () => {
    const { value } = await withConversation("stale-401-text", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.t",
          turnId: "turn_t",
        })
        .pipe(Effect.flatMap((run) => run.settled)),
    );
    expect(value).toEqual({ responseText: "final answer" });
  });

  it("never lets a late record of an ended turn reach the next turn", async () => {
    const { value } = await withConversation("stale", (conversation) =>
      Effect.gen(function* () {
        const first = yield* conversation
          .prompt({
            message: "one",
            requestId: "codex.turn.a",
            turnId: "turn_a",
          })
          .pipe(Effect.flatMap(failureOf));
        const second = yield* conversation
          .prompt({
            message: "two",
            requestId: "codex.turn.b",
            turnId: "turn_b",
          })
          .pipe(Effect.flatMap((run) => run.settled));
        return { first: first.code, second };
      }),
    );
    expect(value).toEqual({
      first: "authentication_failed",
      second: { responseText: "final answer" },
    });
  });

  effectIt.effect(
    "leaves the outcome unknown when Codex does not confirm it stopped",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("deaf-auth"),
        );
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.deaf",
          turnId: "turn_01",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* untilReceived(harness.log, "turn/interrupt");
        yield* TestClock.adjust("10 seconds");
        const failure = yield* Fiber.join(settled);

        expect(failure.code).toBe("deadline_exceeded");
        expect(failure.failure?.code).toBe("authentication_failed");
      }).pipe(Effect.scoped),
    30_000,
  );

  effectIt.effect(
    "lets a person's interrupt during the stop window wait only for its rest",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("deaf-auth"),
        );
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.deaf-person",
          turnId: "turn_01",
        });
        const declared = yield* Effect.forkChild(failureOf(run));
        yield* untilReceived(harness.log, "turn/interrupt");
        yield* TestClock.adjust("5 seconds");
        const person = yield* Effect.forkChild(
          (run.interrupt ?? Effect.void).pipe(Effect.andThen(failureOf(run))),
        );
        yield* untilInterrupts(harness.log, 3);
        yield* TestClock.adjust("5 seconds");

        expect((yield* Fiber.join(declared)).code).toBe("deadline_exceeded");
        expect((yield* Fiber.join(person)).code).toBe("deadline_exceeded");
      }).pipe(Effect.scoped),
    30_000,
  );

  effectIt.effect(
    "lets a person's interrupt after a retry window wait only for the stop window's rest",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("deaf-reconnect"),
        );
        const retried = yield* Deferred.make<true>();
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error")
                Deferred.doneUnsafe(retried, Effect.succeed(true));
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.deaf-retry",
          turnId: "turn_01",
        });
        const declared = yield* Effect.forkChild(failureOf(run));
        yield* Deferred.await(retried);
        yield* TestClock.adjust("30 seconds");
        yield* untilReceived(harness.log, "turn/interrupt");
        yield* TestClock.adjust("3 seconds");
        const person = yield* Effect.forkChild(
          (run.interrupt ?? Effect.void).pipe(Effect.andThen(failureOf(run))),
        );
        yield* untilInterrupts(harness.log, 3);
        yield* TestClock.adjust("7 seconds");

        expect(
          [yield* Fiber.join(declared), yield* Fiber.join(person)].map(
            (failure) => [failure.code, failure.failure?.code],
          ),
        ).toEqual([
          ["deadline_exceeded", "connection_failed"],
          ["deadline_exceeded", "connection_failed"],
        ]);
      }).pipe(Effect.scoped),
    30_000,
  );

  it("keeps the outcome unknown when Codex dies instead of confirming the stop", async () => {
    const { value } = await withConversation("dying-auth", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.d",
          turnId: "turn_d",
        })
        .pipe(Effect.flatMap(failureOf)),
    );
    expect(value.code).not.toBe("authentication_failed");
    expect(value.failure).toBeUndefined();
  });

  effectIt.effect(
    "never fails a turn whose request waits on a person after a retry",
    () =>
      Effect.gen(function* () {
        const asking = yield* Effect.promise(() =>
          askingConversation("retry-ask"),
        );
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.wait",
          turnId: "turn_wait",
        });
        const settled = yield* Effect.forkChild(Effect.result(run.settled));
        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              const listed = await Effect.runPromise(
                asking.approvals.list({ limit: 10 }),
              );
              return listed.items.length;
            })
            .toBe(1),
        );
        yield* TestClock.adjust("31 seconds");
        const early = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );

        expect(early._tag).toBe("None");
        expect(
          yield* Effect.promise(() => receivedMethods(asking.harness.log)),
        ).not.toContain("turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );

  effectIt.effect(
    "runs no retry window while a request asked before the retry waits on a person",
    () =>
      Effect.gen(function* () {
        const asking = yield* Effect.promise(() =>
          askingConversation("ask-retry"),
        );
        const retried = yield* Deferred.make<true>();
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error")
                Deferred.doneUnsafe(retried, Effect.succeed(true));
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.held",
          turnId: "turn_held",
        });
        const settled = yield* Effect.forkChild(run.settled);
        yield* Deferred.await(retried);
        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              const listed = await Effect.runPromise(
                asking.approvals.list({ limit: 10 }),
              );
              return listed.items.length;
            })
            .toBe(1),
        );
        const [pending] = (yield* asking.approvals.list({ limit: 10 })).items;
        if (pending === undefined) return yield* Effect.die("none pending");
        yield* TestClock.adjust("31 seconds");
        yield* asking.approvals
          .respond("actor_local_user", {
            answer: "SQLite",
            approvalId: pending.approvalId,
            commandId: "command_answer_held",
            decision: "answer",
            requestDigest: pending.requestDigest,
          })
          .pipe(Effect.ignore);

        expect(yield* Fiber.join(settled)).toEqual({
          responseText: "final answer",
        });
        expect(
          yield* Effect.promise(() => receivedMethods(asking.harness.log)),
        ).not.toContain("turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("Codex request waits", () => {
  effectIt.effect(
    "answering a request lets the next retry notice start a window again",
    () =>
      Effect.gen(function* () {
        const asking = yield* Effect.promise(() =>
          askingConversation("ask-retry-again"),
        );
        const retries = yield* Queue.unbounded<true>();
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error") Queue.offerUnsafe(retries, true);
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.again",
          turnId: "turn_again",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* Queue.take(retries);
        const pending = yield* pendingIn(asking);
        // The first retry notice came while the request waited: no window.
        yield* TestClock.adjust("31 seconds");
        const held = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );
        yield* asking.approvals.respond("actor_local_user", {
          answer: "SQLite",
          approvalId: pending.approvalId,
          commandId: "command_answer_again",
          decision: "answer",
          requestDigest: pending.requestDigest,
        });
        // The answer ended the wait, so the second notice opens a window.
        yield* Queue.take(retries);
        yield* TestClock.adjust("29 seconds");
        const running = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );
        yield* TestClock.adjust("1 second");
        const failure = yield* Fiber.join(settled);

        expect([held._tag, running._tag]).toEqual(["None", "None"]);
        expect(failure.failure?.code).toBe("connection_failed");
        yield* untilReceived(asking.harness.log, "turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );

  effectIt.effect(
    "characterizes the count: it rises with a running wait and falls when the wait is interrupted",
    () =>
      Effect.gen(function* () {
        const state = freshTurnState();
        const waits = yield* FiberSet.make();
        const run = yield* FiberSet.runtime(waits)();
        run(whileHeld(state, Effect.never));
        expect(state.held).toBe(1);
        yield* FiberSet.clear(waits);
        expect(state.held).toBe(0);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "never counts a wait whose fiber set closed before it started",
    () =>
      Effect.gen(function* () {
        const state = freshTurnState();
        const scope = yield* Scope.make();
        const closed = yield* FiberSet.make().pipe(Scope.provide(scope));
        const run = yield* FiberSet.runtime(closed)();
        yield* Scope.close(scope, Exit.void);
        run(whileHeld(state, Effect.never));
        expect(state.held).toBe(0);
      }),
  );
});

describe("Codex Session on a gateway Connection", () => {
  let fake: FakeGateway | undefined;
  afterAll(async () => {
    await fake?.close();
  });

  it.each(["store", "environment"] as const)(
    "sends each turn to the gateway's Responses API with the key from its %s",
    async (source) => {
      await fake?.close();
      fake = await startFakeGateway();
      const context = await gatewaySetup(fake, "enabled", source);
      const scan = makeLeakScan();
      const settled = await Effect.runPromise(
        Effect.scoped(
          openCodexConversation({
            activation: context.activation,
            dependencies: context.dependencies,
            items: scan.items,
          }).pipe(
            Effect.flatMap((conversation) =>
              conversation.prompt({
                message: "hi",
                requestId: "codex.turn.gw",
                turnId: "turn_gw",
              }),
            ),
            Effect.flatMap((run) => run.settled),
          ),
        ).pipe(
          Effect.provide(keyEnvironment(source)),
          Effect.provide(scan.logs),
        ),
      );
      expect(settled).toEqual({ responseText: "from gateway" });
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
          path: "/v1/responses",
        },
      ]);
      expect(JSON.parse(fake.requests[0]?.body ?? "{}")).toMatchObject({
        model: "openai/gpt-5",
      });
      const launch = JSON.parse(
        await readFile(`${context.harness.log}.launch`, "utf8"),
      ) as {
        readonly argv: readonly string[];
        readonly env: Record<string, string>;
      };
      const home = join(
        context.harness.root,
        "state",
        "harness",
        "codex",
        "session_codex",
      );
      expect(launch.env).toMatchObject(
        Object.fromEntries([
          ["CODEX_HOME", join(home, "home")],
          ["MAIA_GATEWAY_API_KEY", "<redacted>"],
          ["TMPDIR", join(home, "tmp")],
        ]),
      );
      expect(
        Object.keys(launch.env).filter(
          (name) => !["HOME", "LANG", "LC_ALL", "PATH", "USER"].includes(name),
        ),
      ).toEqual([
        "TMPDIR",
        "CODEX_HOME",
        "MAIA_GATEWAY_API_KEY",
        "MAIA_NODE_ORIGIN",
        "MAIA_SESSION_CREDENTIAL",
      ]);
      expect(launch.argv).toEqual(
        expect.arrayContaining([
          `model_providers.maia-gateway.base_url="${fake.baseUrl}/v1"`,
          'model_providers.maia-gateway.env_key="MAIA_GATEWAY_API_KEY"',
          'shell_environment_policy.exclude=["MAIA_GATEWAY_API_KEY"]',
        ]),
      );
      expect(launch.argv.join(" ")).not.toContain(GATEWAY_KEY);
      expect(await filesContaining(context.harness.root, GATEWAY_KEY)).toEqual(
        [],
      );
      expect(scan.count()).toBeGreaterThan(0);
      expect(scan.text()).not.toContain(GATEWAY_KEY);
      expect(context.harness.limits).toEqual([]);
    },
  );

  it("refuses to launch when the referenced variable is not set, naming the Connection and starting nothing", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "enabled", "environment");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openCodexConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ).pipe(Effect.provide(keyEnvironment("environment", false))),
      ),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringMatching(/'codex-work'.*MAIA_GATEWAY_API_KEY/u),
    });
    await expect(
      readFile(`${context.harness.log}.launch`, "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(fake.requests).toHaveLength(before);
  });

  it("fails closed when the gateway Connection is disabled", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "disabled");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openCodexConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(fake.requests).toHaveLength(before);
  });
});

/** A coding Session whose requests wait in the Node's real approval store. */
const askingConversation = async (mode: string) => {
  const { dependencies, harness } = await setup(mode);
  const database = openPortLeaseDatabase();
  insertSession(database, "session_codex");
  const approvals = makeApprovalService({
    database,
    semaphore: Effect.runSync(Semaphore.make(1)),
  });
  return {
    activation: { ...activation(harness.root), access: "write" as const },
    approvals,
    dependencies: { ...dependencies, approvals },
    harness,
  };
};

type Asking = Awaited<ReturnType<typeof askingConversation>>;

const pendingIn = (asking: Asking) =>
  Effect.gen(function* () {
    const listed = yield* asking.approvals.list({ limit: 10 });
    const [first] = listed.items;
    if (first === undefined) return yield* Effect.fail("none pending");
    return first;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 500 }),
    Effect.orDie,
  );

/** Prompts once; `decide` answers the request the turn raised, or an interrupt ends the turn. */
const askedTurn = (
  asking: Asking,
  decide: (
    approval: Effect.Success<ReturnType<typeof pendingIn>>,
  ) => Effect.Effect<unknown, unknown>,
  options: { readonly interrupt?: boolean } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.ask",
          turnId: "turn_ask",
        });
        const approval = yield* pendingIn(asking);
        yield* Effect.orDie(decide(approval));
        if (options.interrupt === true)
          yield* Effect.orDie(run.interrupt ?? Effect.void);
        const settled = yield* Effect.result(run.settled);
        return { approval, settled: settled._tag };
      }),
    ),
  );

const replyTo = async (asking: Asking) => {
  const messages = await received(asking.harness.log);
  return messages.find(
    (message) => (message as { id?: unknown }).id === "server_1",
  );
};

/** A request Maia never holds: what the worker got back and what a person saw. */
const declinedRequest = async (mode: string) => {
  const asking = await askingConversation(mode);
  const settled = await Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: asking.activation,
        dependencies: asking.dependencies,
      }).pipe(
        Effect.flatMap((conversation) =>
          conversation.prompt({
            message: "do it",
            requestId: `codex.turn.${mode}`,
            turnId: `turn_${mode}`,
          }),
        ),
        Effect.flatMap((run) => run.settled),
      ),
    ),
  );
  const listed = await Effect.runPromise(
    asking.approvals.list({ limit: 10, pendingOnly: false }),
  );
  return {
    held: listed.items.length,
    reply: await replyTo(asking),
    text: settled.responseText,
  };
};

describe("Codex worker approvals", () => {
  it("lets a coding worker ask questions alone, so Codex refuses escalations itself", async () => {
    const asking = await askingConversation("happy");
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        }),
      ),
    );
    const sent = await received(asking.harness.log);
    expect(
      sent.find((message) => message.method === "thread/start")?.params,
    ).toEqual({ cwd: directory });
    const launch = JSON.parse(
      await readFile(`${asking.harness.log}.launch`, "utf8"),
    ) as { argv: string[] };
    expect(launch.argv).toContain(
      "approval_policy={granular={mcp_elicitations=false,request_permissions=false,rules=false,sandbox_approval=false,skill_approval=false}}",
    );
    expect(launch.argv).not.toContain('approval_policy="never"');
    expect(
      launch.argv[launch.argv.indexOf("default_mode_request_user_input") - 1],
    ).toBe("--enable");
  });

  it("declines every request of a reading worker without asking anyone", async () => {
    const asking = await askingConversation("ask-question");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...asking.activation, access: "read" },
          dependencies: asking.dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "do it",
              requestId: "codex.turn.read",
              turnId: "turn_read",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    );
    expect(settled.responseText).toBe("final answer");
    expect(await replyTo(asking)).toMatchObject({
      error: { code: -32_000 },
      id: "server_1",
    });
    const listed = await Effect.runPromise(
      asking.approvals.list({ limit: 10, pendingOnly: false }),
    );
    expect(listed.items).toEqual([]);
  });

  it("declines a command or patch request without asking anyone", async () => {
    const outcomes = await Promise.all(
      ["ask-command", "ask-patch"].map(declinedRequest),
    );
    const declined = {
      held: 0,
      reply: expect.objectContaining({
        error: expect.objectContaining({ code: -32_000 }),
        id: "server_1",
      }),
      text: "final answer",
    };
    expect(outcomes).toEqual([declined, declined]);
  });

  it("brings a coding worker's question outside Plan mode to a person and the answer back", async () => {
    const asking = await askingConversation("ask-question-default");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "Postgres",
        approvalId: pending.approvalId,
        commandId: "command_answer_default",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      kind: "question",
      summary: "Database\nWhich one?",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["Postgres"] } } },
    });
  });

  it("answers a worker's question with a person's reply", async () => {
    const asking = await askingConversation("ask-question");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "SQLite",
        approvalId: pending.approvalId,
        commandId: "command_answer",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      kind: "question",
      options: [
        { label: "Postgres", optionId: "option_1" },
        { label: "SQLite", optionId: "option_2" },
      ],
      summary: "Database\nWhich one?",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["SQLite"] } } },
    });
  });

  it("denies a pending request when its turn is interrupted", async () => {
    const asking = await askingConversation("ask-question");
    const { approval, settled } = await askedTurn(asking, () => Effect.void, {
      interrupt: true,
    });
    expect(settled).toBe("Failure");
    const shown = await Effect.runPromise(
      asking.approvals.show(approval.approvalId),
    );
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });

  it("denies a pending request when its Session stops", async () => {
    const stopped = await askingConversation("ask-question");
    const approvalId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: stopped.activation,
            dependencies: stopped.dependencies,
          });
          yield* conversation.prompt({
            message: "do it",
            requestId: "codex.turn.stop",
            turnId: "turn_stop",
          });
          return (yield* pendingIn(stopped)).approvalId;
        }),
      ),
    );
    const shown = await Effect.runPromise(stopped.approvals.show(approvalId));
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });
});

describe("Codex worker MCP launch", () => {
  it("admits only Maia's server, with environment names and no secret in argv", async () => {
    const { dependencies, harness } = await setup("mcp-worker");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: { ...activation(harness.root), access: "write" },
            dependencies,
          });
          const run = yield* conversation.prompt({
            message: "hi",
            requestId: "mcp.1",
            turnId: "turn_mcp",
          });
          yield* run.settled;
          expect(
            yield* Effect.raceFirst(
              conversation.failure,
              Effect.succeed("live"),
            ),
          ).toBe("live");
        }),
      ),
    );
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { argv: string[]; credential: null | string },
      );
    expect(launches[0]?.credential).toBeNull();
    expect(launches[0]?.argv.join(" ")).not.toContain(
      `mcp_servers.${WORKER_MCP_SERVER}=`,
    );
    const real = launches.at(-1);
    const config = real?.argv.find((argument) =>
      argument.startsWith(`mcp_servers.${WORKER_MCP_SERVER}=`),
    );
    expect(config).toContain(',"mcp","--worker"]');
    expect(config).toContain(
      'env_vars=["MAIA_SESSION_CREDENTIAL","MAIA_NODE_ORIGIN"]',
    );
    expect(config).toContain(
      `enabled_tools=${JSON.stringify(WORKER_MCP_TOOLS)}`,
    );
    expect(real?.argv.join(" ")).not.toContain("c".repeat(43));
  });
  it("refuses a reserved-name collision before starting a credentialed worker", async () => {
    const { dependencies, harness } = await setup("mcp-collision");
    const failure = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...activation(harness.root), access: "write" },
          dependencies,
        }).pipe(Effect.flip),
      ),
    );
    expect(failure.code).toBe("configuration_invalid");
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText.trim().split("\n");
    expect(launches).toHaveLength(1);
  });
});

/**
 * Opens a conversation against a fake that rejects, then runs `use` on it,
 * with what the Node logged; the open or `use` must fail.
 */
const rejectedOpen = async (
  mode: string,
  request?: ExecutorSessionActivationInput["request"],
  use: (
    conversation: Effect.Success<ReturnType<typeof openCodexConversation>>,
  ) => Effect.Effect<unknown, NodeRuntimeError> = Effect.succeed,
) => {
  const { dependencies, harness } = await setup(mode);
  const logged: unknown[] = [];
  const logger = Logger.make(({ message }) => {
    logged.push(message);
  });
  const error = await Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: activation(harness.root, request),
        dependencies,
      }).pipe(Effect.flatMap(use)),
    ).pipe(Effect.flip, Effect.provide(Logger.layer([logger]))),
  );
  return {
    error,
    logged: JSON.stringify(logged, replaceMaps),
    rejections: logged.filter(
      (message) =>
        Array.isArray(message) &&
        message[0] === "maia.node.codex_request_rejected",
    ).length,
  };
};

const replaceMaps = (_key: string, value: unknown): unknown =>
  value instanceof Map ? Object.fromEntries(value) : value;

describe("Codex rejecting a request", () => {
  it("logs the cause class but no vendor text and stores a Maia-written failure that names the sandbox helper", async () => {
    const { error, logged, rejections } = await rejectedOpen(
      "reject-thread-sandbox",
    );
    expect(rejections).toBe(1);
    expect(failureDetailOf(error)).toEqual({
      code: "codex_thread_start_rejected",
      message:
        "Codex rejected thread/start. Its sandbox helper (bubblewrap) failed on this host: check that bwrap is installed and allowed to create user namespaces, and that Maia is up to date.",
    });
    expect(logged).toContain("maia.node.codex_request_rejected");
    expect(logged).toContain('"method":"thread/start"');
    expect(logged).toContain('"vendorCode":"-32603"');
    expect(logged).toContain('"cause":"sandbox_helper"');
    expect(logged).toContain('"vendorMessageLength":177');
    expect(logged).not.toMatch(/bwrap|sk-|abcdef0123|abc\.def|\\u001b|\\n/u);
  });

  it("points an unrecognised rejection of a resume to maia doctor and logs none of its text", async () => {
    const { error, logged, rejections } = await rejectedOpen(
      "reject-thread-other",
      {
        kind: "resume",
        runtimeSessionId: "thread_01",
        runtimeThreadId: "thread_01",
      },
    );
    expect(rejections).toBe(1);
    expect(failureDetailOf(error)).toEqual({
      code: "codex_thread_resume_rejected",
      message:
        "Codex rejected thread/resume for a reason Maia does not recognise, and Maia keeps no copy of Codex's message: run 'maia doctor' to check Codex's account, executable and worker.",
    });
    expect(logged).toContain('"cause":"unrecognised"');
    expect(logged).toContain('"vendorMessageLength":3042');
    expect(logged).not.toMatch(/unexpected|sk-test|sk-data|x{40}|\\u0007/u);
  });

  it("does the same for a turn Codex refuses to start", async () => {
    const { error, logged, rejections } = await rejectedOpen(
      "reject-turn",
      undefined,
      (conversation) =>
        conversation.prompt({
          message: "work",
          requestId: "codex.turn.reject",
          turnId: "turn_01",
        }),
    );
    expect(failureDetailOf(error)).toEqual({
      code: "codex_turn_start_rejected",
      message:
        "Codex rejected turn/start for a reason Maia does not recognise, and Maia keeps no copy of Codex's message: run 'maia doctor' to check Codex's account, executable and worker.",
    });
    expect(logged).toContain('"vendorCode":"-32600"');
    expect(logged).not.toMatch(/refused|sk-turn/u);
    expect(rejections).toBe(1);
  });
});
