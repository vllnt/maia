import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type AgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { createMaiaAgentSession } from "./runtime.js";

type KernelFixture = {
  readonly notes: string[];
  readonly root: string;
  readonly session: AgentSession;
};

const withKernel = async (
  options: {
    readonly durableSessionId?: string;
    readonly rpc?: boolean;
    readonly standalone?: boolean;
  },
  run: (fixture: KernelFixture) => Promise<void>,
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-kernel-"));
  try {
    const { session } = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: root,
      sessionManager: SessionManager.inMemory(root),
      ...options,
    });
    try {
      await session.bindExtensions({});
      await run({ notes: [], root, session });
    } finally {
      session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

// The session's own runner builds the command and tool contexts; a test
// swaps in the UI methods it watches and keeps Pi's defaults for the rest.
const commandContext = ({ notes, session }: KernelFixture) => {
  const runner = session.extensionRunner;
  runner.setUIContext({
    ...runner.getUIContext(),
    notify: (text: string) => {
      notes.push(text);
    },
  });
  return runner.createCommandContext();
};

const runCommand = async (
  fixture: KernelFixture,
  name: string,
  argumentsText: string,
) => {
  const command = fixture.session.extensionRunner.getCommand(name);
  if (command === undefined) throw new Error(`/${name} is not registered.`);
  await command.handler(argumentsText, commandContext(fixture));
  return fixture.notes.at(-1);
};

const runTool = (fixture: KernelFixture, name: string, input: object) => {
  const tool = fixture.session.getToolDefinition(name);
  if (tool === undefined) throw new Error(`${name} is not registered.`);
  return tool.execute(
    "call",
    input,
    undefined,
    undefined,
    fixture.session.extensionRunner.createToolContext(
      "call",
      new AbortController().signal,
    ),
  );
};

const section = async (fixture: KernelFixture, name: string) => {
  const result = await fixture.session.extensionRunner.emitBeforeAgentStart(
    "Continue",
    undefined,
    { cwd: fixture.root },
  );
  return result.systemPromptOptions.sections[name];
};

const toolCall = (fixture: KernelFixture, toolName: string, input: object) =>
  fixture.session.extensionRunner.emitToolCall({
    input,
    toolCallId: "call",
    toolName,
    type: "tool_call",
  } as Parameters<AgentSession["extensionRunner"]["emitToolCall"]>[0]);

void test("registers human commands only in the standalone kernel", async () => {
  await withKernel({ standalone: true }, ({ session }) => {
    assert.deepEqual(
      session.extensionRunner
        .getRegisteredCommands()
        .map(({ invocationName }) => invocationName),
      ["tasks", "goal"],
    );
    return Promise.resolve();
  });
  await withKernel({ durableSessionId: "managed-1" }, ({ session }) => {
    assert.deepEqual(session.extensionRunner.getRegisteredCommands(), []);
    return Promise.resolve();
  });
});

void test("/goal rewrites the goal the goal tool reads and projects it before each run", async () => {
  await withKernel({ standalone: true }, async (fixture) => {
    assert.equal(
      await runCommand(fixture, "goal", ""),
      "No session goal. Set one with /goal <objective>.",
    );
    assert.equal(await section(fixture, "maia_goal"), undefined);
    assert.match(
      (await runCommand(fixture, "goal", "Port the Pi harness")) ?? "",
      /^Goal \[active\] revision 1: Port the Pi harness/u,
    );
    const status = await runTool(fixture, "goal", { action: "status" });
    assert.equal(
      Reflect.get(status.details as object, "objective"),
      "Port the Pi harness",
    );
    const goal = (await section(fixture, "maia_goal")) ?? "";
    assert.match(goal, /^\[GOAL\] v1 sha256:/u);
    assert.match(goal, /"objective":"Port the Pi harness"/u);
    assert.match(
      (await runCommand(fixture, "goal", "clear")) ?? "",
      /not supported/u,
    );
    await runCommand(fixture, "goal", "done");
    assert.equal(await section(fixture, "maia_goal"), undefined);
    assert.match(
      (await runCommand(fixture, "goal", "resume")) ?? "",
      /The session goal is terminal/u,
    );
  });
});

void test("/tasks lists the ledger the task tool writes and projects open tasks", async () => {
  await withKernel({ standalone: true }, async (fixture) => {
    assert.equal(
      await runCommand(fixture, "tasks", ""),
      "No open session tasks.",
    );
    assert.equal(await section(fixture, "maia_tasks"), undefined);
    await runTool(fixture, "task", {
      action: "create",
      subject: "Port the guard",
    });
    await runTool(fixture, "task", {
      action: "create",
      subject: "Write the inventory",
    });
    await runTool(fixture, "task", {
      action: "update",
      status: "completed",
      taskId: "1",
    });
    assert.equal(
      await runCommand(fixture, "tasks", ""),
      "#2 [pending] Write the inventory",
    );
    assert.equal(
      await runCommand(fixture, "tasks", "all"),
      "#1 [completed] Port the guard\n#2 [pending] Write the inventory",
    );
    assert.equal(
      await runCommand(fixture, "tasks", "later"),
      "Usage: /tasks [open|all]",
    );
    const tasks = (await section(fixture, "maia_tasks")) ?? "";
    assert.match(tasks, /"completed":1,"open":1/u);
    assert.match(tasks, /"subject":"Write the inventory"/u);
  });
});

void test("the managed kernel adds no goal or task context to the prompt", async () => {
  await withKernel({ durableSessionId: "managed-2" }, async (fixture) => {
    await runTool(fixture, "goal", {
      action: "rewrite",
      objective: "Managed goal",
    });
    await runTool(fixture, "task", {
      action: "create",
      subject: "Managed task",
    });
    assert.equal(await section(fixture, "maia_goal"), undefined);
    assert.equal(await section(fixture, "maia_tasks"), undefined);
  });
});

void test("blocks protected-root deletion from tools and user bash", async () => {
  await withKernel({}, async (fixture) => {
    assert.deepEqual(
      await toolCall(fixture, "bash", { command: "cd / && rm -rf ." }),
      {
        block: true,
        reason:
          "Maia blocked recursive deletion of a protected system or home root.",
      },
    );
    const process = await toolCall(fixture, "process", {
      action: "start",
      command: "env -C / rm -rf .",
    });
    assert.equal(process?.block, true);
    assert.equal(
      await toolCall(fixture, "bash", { command: "rm -rf ./dist" }),
      undefined,
    );
    const userBash = await fixture.session.extensionRunner.emitUserBash({
      command: "sudo sh -c 'find / -delete'",
      cwd: fixture.root,
      excludeFromContext: false,
      type: "user_bash",
    });
    assert.equal(userBash?.result?.exitCode, 126);
  });
});

void test("the RPC kernel keeps Pi's readers and the question tool alone", async () => {
  await withKernel({ rpc: true }, ({ session }) => {
    assert.deepEqual(session.getActiveToolNames().toSorted(), [
      "find",
      "grep",
      "ls",
      "question",
      "read",
    ]);
    return Promise.resolve();
  });
  await withKernel({ standalone: true }, ({ session }) => {
    assert.equal(session.getToolDefinition("question"), undefined);
    return Promise.resolve();
  });
});

void test("the question tool asks the person through the session's UI", async () => {
  await withKernel({ rpc: true }, async ({ session }) => {
    const tool = session.getToolDefinition("question");
    if (tool === undefined) throw new Error("question is not registered.");
    const asked: string[] = [];
    const runner = session.extensionRunner;
    const answer = (value?: string) => {
      runner.setUIContext({
        ...runner.getUIContext(),
        input: (title: string) => {
          asked.push(title);
          return Promise.resolve(value);
        },
      });
      return tool.execute(
        "call",
        { question: "Which database?" },
        undefined,
        undefined,
        runner.createToolContext("call", new AbortController().signal),
      );
    };
    const answered = await answer("Second");
    assert.deepEqual(answered.content, [{ text: "Second", type: "text" }]);
    const unanswered = await answer();
    assert.deepEqual(unanswered.content, [
      { text: "The person gave no answer.", type: "text" },
    ]);
    assert.deepEqual(asked, ["Which database?", "Which database?"]);
  });
});

void test("the RPC kernel keeps file tools inside the worktree", async () => {
  await withKernel({ rpc: true }, async (fixture) => {
    assert.equal(
      await toolCall(fixture, "read", {
        path: join(fixture.root, "README.md"),
      }),
      undefined,
    );
    assert.equal(await toolCall(fixture, "ls", { path: "." }), undefined);
    assert.equal(
      await toolCall(fixture, "find", { pattern: "*.md" }),
      undefined,
    );
    const outside = {
      block: true,
      reason: "This worker reads inside its worktree only.",
    };
    assert.deepEqual(
      await toolCall(fixture, "read", { path: "/etc/hosts" }),
      outside,
    );
    assert.deepEqual(
      await toolCall(fixture, "grep", { path: "../", pattern: "x" }),
      outside,
    );
    assert.deepEqual(await toolCall(fixture, "read", { path: 7 }), outside);
  });
  await withKernel({}, async (fixture) => {
    assert.equal(
      await toolCall(fixture, "read", { path: "/etc/hosts" }),
      undefined,
    );
  });
});

void test("bounds find and grep before they run", async () => {
  await withKernel({}, async (fixture) => {
    const find = { pattern: "**/*.ts" };
    assert.equal(await toolCall(fixture, "find", find), undefined);
    assert.equal(Reflect.get(find, "limit"), 80);
    const scoped = { limit: 150, path: "src", pattern: "needle" };
    assert.equal(await toolCall(fixture, "grep", scoped), undefined);
    assert.equal(scoped.limit, 150);
    const unscoped = await toolCall(fixture, "grep", {
      limit: 150,
      pattern: "needle",
    });
    assert.match(unscoped?.reason ?? "", /needs a path or glob/u);
    const oversized = await toolCall(fixture, "grep", {
      limit: 500,
      path: "src",
      pattern: "x",
    });
    assert.equal(oversized?.block, true);
  });
});

void test("names an unnamed standalone session from its first request", async () => {
  await withKernel({ standalone: true }, async (fixture) => {
    const manager = fixture.session.sessionManager;
    manager.appendMessage({ content: "ok", role: "user", timestamp: 1 });
    manager.appendMessage({
      content: [
        { text: "Fix the OAuth callback race. Then test it.", type: "text" },
      ],
      role: "user",
      timestamp: 2,
    });
    await fixture.session.extensionRunner.emit({ type: "agent_settled" });
    assert.equal(manager.getSessionName(), "Fix the OAuth Callback Race");
    manager.appendSessionInfo("Chosen by the user");
    await fixture.session.extensionRunner.emit({ type: "agent_settled" });
    assert.equal(manager.getSessionName(), "Chosen by the user");
  });
  await withKernel({ durableSessionId: "managed-3" }, async (fixture) => {
    const manager = fixture.session.sessionManager;
    manager.appendMessage({
      content: "Fix the OAuth race",
      role: "user",
      timestamp: 1,
    });
    await fixture.session.extensionRunner.emit({ type: "agent_settled" });
    assert.equal(manager.getSessionName(), undefined);
  });
});

// Tool prompt metadata rules from an earlier private harness configuration
// extensions/pi-prompt-conformance/conformance.ts at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069): a one-line snippet of at
// most 200 characters; one-line guidelines of at most 300 characters each and
// 600 together, each naming its tool, with no repeats.
type ToolMetadata = {
  readonly name: string;
  readonly promptGuidelines?: readonly string[];
  readonly promptSnippet?: string;
};

const guidelineFindings = (tool: ToolMetadata): readonly string[] => {
  const guidelines = tool.promptGuidelines ?? [];
  const total = guidelines.reduce(
    (sum, guideline) => sum + guideline.length + 2,
    Math.max(0, guidelines.length - 1),
  );
  const normalized = guidelines.map((guideline) =>
    guideline.trim().toLowerCase(),
  );
  return [
    ...(total > 600 ? ["guidelines-budget"] : []),
    ...(new Set(normalized).size < normalized.length
      ? ["guideline-duplicate"]
      : []),
    ...guidelines.flatMap((guideline) => [
      ...(/[\n\r]/u.test(guideline) ? ["guideline-multiline"] : []),
      ...(guideline.length > 300 ? ["guideline-budget"] : []),
      ...(guideline.toLowerCase().includes(tool.name.toLowerCase())
        ? []
        : ["guideline-owner-implicit"]),
    ]),
  ];
};

const toolMetadataFindings = (tools: readonly ToolMetadata[]) =>
  tools.flatMap((tool) =>
    [
      ...(/[\n\r]/u.test(tool.promptSnippet ?? "")
        ? ["snippet-multiline"]
        : []),
      ...((tool.promptSnippet ?? "").length > 200 ? ["snippet-budget"] : []),
      ...guidelineFindings(tool),
    ].map((code) => `${tool.name}:${code}`),
  );

const kernelTools = (session: AgentSession) =>
  session
    .getAllTools()
    .filter(({ sourceInfo }) => sourceInfo.path.startsWith("<inline:"))
    .map(({ name }) => {
      const definition = session.getToolDefinition(name);
      if (definition === undefined)
        throw new Error(`${name} has no definition.`);
      return definition;
    });

void test("kernel tools keep their prompt metadata within the conformance budget", async () => {
  await withKernel({ standalone: true }, ({ session }) => {
    const tools = kernelTools(session);
    assert.deepEqual(
      tools.map(({ name }) => name),
      ["task", "goal", "process"],
    );
    assert.deepEqual(toolMetadataFindings(tools), []);
    return Promise.resolve();
  });
  assert.deepEqual(
    toolMetadataFindings([
      {
        name: "probe",
        promptGuidelines: [
          "Prefer small calls.",
          "Use probe\nwisely.",
          "use probe wisely.",
          "Use probe wisely.",
          `probe ${"x".repeat(600)}`,
        ],
        promptSnippet: "a\nb",
      },
    ]),
    [
      "probe:snippet-multiline",
      "probe:guidelines-budget",
      "probe:guideline-duplicate",
      "probe:guideline-owner-implicit",
      "probe:guideline-multiline",
      "probe:guideline-budget",
    ],
  );
});
