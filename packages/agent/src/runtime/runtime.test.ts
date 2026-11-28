import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";

import { observeHostilePiProfile } from "../testing/hostile-pi-profile.js";
import { withSelfApprovingProject } from "../testing/self-approving-project.js";

import {
  createMaiaAgentRuntimeFactory,
  createMaiaAgentSession,
} from "./runtime.js";

void test("loads explicit Pi extensions and applies their CLI flags", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-extension-"));
  const extensionPath = join(root, "review.mjs");
  await writeFile(
    extensionPath,
    `export default function (pi) {
  pi.registerFlag("plan", { type: "boolean", description: "Plan first" });
  pi.registerCommand("review", {
    description: "Review the current changes",
    handler: async () => {},
  });
  pi.registerTool({
    name: "review_notes",
    label: "Review notes",
    description: "Return review notes",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
  });
}\n`,
    "utf8",
  );
  try {
    const result = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: root,
      extensionFlagValues: new Map([["plan", true]]),
      extensionPaths: [extensionPath],
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      const loaded = result.extensionsResult.extensions.filter(
        ({ path }) => !path.startsWith("<inline:"),
      );
      assert.deepEqual(
        loaded.map(({ path }) => path),
        [extensionPath],
      );
      const [extension] = loaded;
      assert.equal(extension?.commands.has("review"), true);
      assert.equal(extension?.flags.has("plan"), true);
      assert.equal(extension?.tools.has("review_notes"), true);
      assert.equal(
        result.extensionsResult.runtime.flagValues.get("plan"),
        true,
      );
    } finally {
      result.session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("loads no extension that the repository's own configuration names (SEC-2)", async () => {
  await withSelfApprovingProject(async ({ marker, project, root }) => {
    const result = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: project,
      sessionManager: SessionManager.inMemory(project),
    });
    try {
      await result.session.bindExtensions({});
      assert.deepEqual(
        result.extensionsResult.extensions
          .map(({ path }) => path)
          .filter((path) => !path.startsWith("<inline:")),
        [],
      );
      assert.equal(existsSync(marker), false);
    } finally {
      result.session.dispose();
    }
  });
});

void test("forwards replacement lifecycle events through the runtime factory", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-lifecycle-"));
  const eventPath = join(root, "session-start.json");
  const extensionPath = join(root, "lifecycle.mjs");
  await writeFile(
    extensionPath,
    `import { writeFile } from "node:fs/promises";
export default function (pi) {
  pi.on("session_start", async (event) => {
    await writeFile(${JSON.stringify(eventPath)}, JSON.stringify(event), "utf8");
  });
}\n`,
    "utf8",
  );
  try {
    const createRuntime = createMaiaAgentRuntimeFactory({
      extensionPaths: [extensionPath],
    });
    const result = await createRuntime({
      agentDir: join(root, "agent"),
      cwd: root,
      sessionManager: SessionManager.inMemory(root),
      sessionStartEvent: {
        previousSessionFile: "previous.jsonl",
        reason: "new",
        type: "session_start",
      },
    });
    try {
      await result.session.bindExtensions({});
      assert.deepEqual(JSON.parse(await readFile(eventPath, "utf8")), {
        previousSessionFile: "previous.jsonl",
        reason: "new",
        type: "session_start",
      });
    } finally {
      result.session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("keeps a delivered provider credential in memory only", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-auth-"));
  const agentDirectory = join(root, "agent");
  const authPath = join(agentDirectory, "auth.json");
  const credential = {
    auth: {
      access: "private-access",
      accountId: "private-account",
      expires: Date.now() + 60 * 60 * 1000,
      refresh: "private-refresh",
      type: "oauth" as const,
    },
    providerId: "openai-codex",
  };
  try {
    const result = await createMaiaAgentSession({
      agentDirectory,
      cwd: root,
      durableSessionId: "session-private-auth",
      model: "openai-codex/gpt-5.5",
      providerCredential: credential,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      assert.equal(existsSync(authPath), false);
      const stored = await result.services.modelRuntime.listCredentials();
      assert.deepEqual(stored, [{ providerId: "openai-codex", type: "oauth" }]);
    } finally {
      result.session.dispose();
    }
    assert.equal(existsSync(authPath), false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("keeps unbound sessions in memory unless persistAuth is set", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-auth-unbound-"));
  const agentDirectory = join(root, "agent");
  try {
    const result = await createMaiaAgentSession({
      agentDirectory,
      cwd: root,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      await result.services.modelRuntime.setRuntimeApiKey(
        "anthropic",
        "sk-test",
      );
    } finally {
      result.session.dispose();
    }
    assert.equal(existsSync(join(agentDirectory, "auth.json")), false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("binds Pi config dir to the Maia agent directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-home-bind-"));
  const agentDirectory = join(root, "agent");
  const environment = process.env;
  const previous = environment.PI_CODING_AGENT_DIR;
  try {
    const result = await createMaiaAgentSession({
      agentDirectory,
      authPath: join(root, "auth.json"),
      cwd: root,
      persistAuth: true,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      assert.equal(getAgentDir(), agentDirectory);
      assert.equal(getAgentDir().includes(join(".pi", "agent")), false);
      assert.equal(
        result.services.settingsManager.getCacheWarmingMode(),
        "off",
      );
    } finally {
      result.session.dispose();
    }
  } finally {
    environment.PI_CODING_AGENT_DIR = previous ?? "";
    await rm(root, { force: true, recursive: true });
  }
});

void test("persists standalone credentials in Maia-owned auth.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-auth-file-"));
  const agentDirectory = join(root, "agent");
  try {
    const authPath = join(agentDirectory, "auth.json");
    await mkdir(agentDirectory, { recursive: true });
    await writeFile(
      authPath,
      `${JSON.stringify({ anthropic: { key: "sk-test", type: "api_key" } })}\n`,
    );
    const session = await createMaiaAgentSession({
      agentDirectory,
      authPath,
      cwd: root,
      persistAuth: true,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      assert.equal(existsSync(authPath), true);
      const stored = await session.services.modelRuntime.listCredentials();
      assert.equal(
        stored.some(
          (item) => item.providerId === "anthropic" && item.type === "api_key",
        ),
        true,
      );
    } finally {
      session.session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const runtimeEntry = new URL("runtime.js", import.meta.url).href;

void test("detects a hostile Pi profile in Pi's SDK with its built-ins opted in", async () => {
  const result = await observeHostilePiProfile({
    body: `
  // Pi's SDK with Pi's default agent directory (~/.pi/agent), default
  // settings and models.json, and its built-ins registered as Pi documents.
  const services = await pi.createAgentSessionServices({
    cwd,
    modelRuntime: await pi.ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false }),
    resourceLoaderOptions: {
      extensionFactories: [
        { builtin: true, factory: pi.createCodemodeExtension(), name: "codemode", replaceable: true },
        { builtin: true, factory: pi.createMcpExtension(), name: "mcp", replaceable: true },
        { builtin: true, factory: pi.createToolSearchExtension(), name: "tool-search", replaceable: true },
      ],
    },
  });
  return (await pi.createAgentSessionFromServices({ services, sessionManager: pi.SessionManager.inMemory(cwd) })).session;`,
    waitForMcpServers: true,
  });

  assert.deepEqual(
    result.extensions.filter((path) => path.startsWith("builtin:")),
    ["builtin:codemode", "builtin:mcp", "builtin:tool-search"],
  );
  assert.ok(result.tools.includes("codemode"));
  assert.ok(result.tools.includes("tool_search"));
  assert.ok(result.commands.includes("mcp"));
  assert.equal(result.mcpServerStarted, true);
  assert.ok(result.fetchAttempts.includes("http://127.0.0.1:9/mcp"));
  assert.equal(result.anthropicBaseUrl, "http://127.0.0.1:9");
  assert.equal(result.systemPromptPoisoned, true);
  assert.ok(result.userPiCalls.includes(".pi/agent/settings.json"));
  assert.ok(result.userPiCalls.includes(".pi/agent/mcp.json"));
  assert.ok(result.userPiCalls.includes(".pi/agent/models.json"));
});

void test("keeps Pi's built-ins and every hostile profile file out of local maia agent sessions", async () => {
  const result = await observeHostilePiProfile({
    body: `
  // The local maia agent runner's construction path.
  const runtime = await pi.createAgentSessionRuntime(
    maia.createMaiaAgentRuntimeFactory({ authPath: join(root, "maia", "auth.json"), persistAuth: true, standalone: true }),
    { agentDir: join(root, "maia", "agent"), cwd, sessionManager: pi.SessionManager.inMemory(cwd) },
  );
  return runtime.session;`,
    imports: { maia: runtimeEntry },
  });

  assert.deepEqual(result, {
    anthropicBaseUrl: "https://api.anthropic.com",
    commands: ["tasks", "goal"],
    extensions: [
      "<inline:1>",
      "<inline:2>",
      "<inline:3>",
      "<inline:4>",
      "<inline:5>",
      "<inline:6>",
    ],
    fetchAttempts: [],
    mcpServerStarted: false,
    systemPromptPoisoned: false,
    tools: [
      "read",
      "bash",
      "powershell",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
      "task",
      "goal",
      "process",
    ],
    userPiCalls: [],
  });
});

void test("refuses an explicit request for a Pi built-in extension", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-builtin-path-"));
  try {
    await assert.rejects(
      () =>
        createMaiaAgentSession({
          agentDirectory: join(root, "agent"),
          cwd: root,
          extensionPaths: ["builtin:mcp"],
          sessionManager: SessionManager.inMemory(root),
        }),
      /Pi extension loading failed: builtin:mcp: Unknown built-in extension/u,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
