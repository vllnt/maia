// Records real `codex app-server` notification streams for the Codex item
// adapter's fixtures (S12b). The vendor binary runs unmodified with a private
// CODEX_HOME and talks to a scripted Responses API on loopback, so no account,
// credential or network takes part; codex-scripted-model.json scripts the model's
// replies. The notifications are Codex's own, redacted of host values.
//
// Usage: node services/node/scripts/harness/record-codex-app-server.mjs [codex binary]
// Writes services/node/src/harness/codex/testing/app-server/<scenario>.jsonl.

import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";

/**
 * @typedef {Readonly<Record<string, unknown> & { type: string }>} ModelEvent
 * @typedef {Readonly<{
 *   held?: ReadonlyArray<ModelEvent>;
 *   prompt: string;
 *   reject?: string;
 *   replies?: ReadonlyArray<ReadonlyArray<ModelEvent>>;
 *   sandbox?: string;
 * }>} Scenario
 * @typedef {Readonly<{ id?: unknown; method?: unknown; result?: unknown }>} RpcRecord
 */

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const output = resolve(
  packageDirectory,
  "src/harness/codex/testing/app-server",
);
const codex = process.argv[2] ?? "codex";
const DEADLINE_MS = 60_000;

/** @type {{ readonly scenarios: Readonly<Record<string, Scenario>> }} */
const scriptedModelFile = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("codex-scripted-model.json", import.meta.url)),
    "utf8",
  ),
);
const { scenarios } = scriptedModelFile;

/** Maia's worker flags (session-launch.ts) without the filesystem deny list. */
const workerArguments = [
  ...[
    "apps",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "hooks",
    "image_generation",
    "in_app_browser",
    "memories",
    "multi_agent",
    "plugins",
    "remote_plugin",
    "skill_mcp_dependency_install",
    "tool_suggest",
  ].flatMap((feature) => ["--disable", feature]),
  "-c",
  "mcp_servers={}",
  "-c",
  'web_search="disabled"',
];

/** @param {ReadonlyArray<ModelEvent>} events */
const sse = (events) =>
  events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

/** @param {unknown} value @returns {Record<string, unknown>} */
const objectOf = (value) =>
  typeof value === "object" && value !== null
    ? /** @type {Record<string, unknown>} */ (value)
    : {};

/** @param {unknown} value @param {string} key */
const textAt = (value, key) => {
  const field = objectOf(value)[key];
  return typeof field === "string" ? field : "";
};

/**
 * @param {import("node:http").ServerResponse} response
 * @param {string} message
 */
const rejectRequest = (response, message) => {
  response.writeHead(400, [["content-type", "application/json"]]);
  response.end(
    JSON.stringify({ error: { message, type: "invalid_request_error" } }),
  );
};

/**
 * The scripted reply to model request number `call`.
 * @param {Readonly<{ call: number; onHold: (stop: () => void) => void; response: import("node:http").ServerResponse; scenario: Scenario }>} input
 */
const reply = ({ call, onHold, response, scenario }) => {
  if (scenario.reject !== undefined) {
    rejectRequest(response, scenario.reject);
    return;
  }
  const created = sse([
    { response: { id: `resp_${String(call)}` }, type: "response.created" },
  ]);
  response.writeHead(200, [["content-type", "text/event-stream"]]);
  if (scenario.held !== undefined) {
    response.write(`${created}${sse(scenario.held)}`);
    onHold(() => response.destroy());
    return;
  }
  const replies = scenario.replies ?? [];
  response.end(`${created}${sse(replies[call - 1] ?? replies.at(-1) ?? [])}`);
};

/**
 * One model reply per Responses request: the next scripted reply, a held
 * partial reply the recorder releases after an interrupt, or a rejection.
 * @param {Scenario} scenario
 * @param {(stop: () => void) => void} onHold
 */
const scriptedModel = (scenario, onHold) => {
  let calls = 0;
  return createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (!(request.url ?? "").endsWith("/responses")) {
        response.writeHead(404).end();
        return;
      }
      calls += 1;
      reply({ call: calls, onHold, response, scenario });
    });
  });
};

const codexVersion = () =>
  /\d+\.\d+\.\d+/u.exec(
    spawnSync(codex, ["--version"], { encoding: "utf8" }).stdout,
  )?.[0] ?? "unknown";

/** @param {ReadonlyArray<readonly [string, string]>} paths @param {string} line */
const redact = (paths, line) =>
  paths
    .reduce((text, [path, name]) => text.replaceAll(path, name), line)
    .replaceAll(/"installationId":"[^"]*"/gu, '"installationId":"redacted"')
    .replaceAll(/"serverName":"[^"]*"/gu, '"serverName":"redacted"');

/**
 * @typedef {{
 *   child: import("node:child_process").ChildProcessWithoutNullStreams;
 *   finish: (error?: Error) => void;
 *   id: number;
 *   release: () => void;
 *   scenario: Scenario;
 *   threadId: string;
 *   turnId: string;
 *   waitingForDelta: boolean;
 *   work: string;
 * }} Session
 */

/** @param {Session} session @param {unknown} value */
const send = (session, value) => {
  session.child.stdin.write(`${JSON.stringify(value)}\n`);
};

/** @param {Session} session @param {string} method @param {unknown} parameters */
const request = (session, method, parameters) => {
  session.id += 1;
  send(session, { id: session.id, method, params: parameters });
};

/** Starts the thread after the handshake, then the turn. @param {Session} session @param {RpcRecord} record */
const answerSetup = (session, record) => {
  const result = objectOf(record.result);
  if (record.id === 1) {
    send(session, { method: "initialized", params: {} });
    request(session, "thread/start", {
      approvalPolicy: "never",
      cwd: session.work,
    });
  } else if (record.id === 2) {
    session.threadId = textAt(result.thread, "id");
    request(session, "turn/start", {
      input: [{ text: session.scenario.prompt, type: "text" }],
      threadId: session.threadId,
    });
  } else {
    session.turnId = textAt(result.turn, "id");
  }
};

/** Interrupts a held turn, ends at turn/completed, declines vendor requests. @param {Session} session @param {RpcRecord} record */
const answerTurn = (session, record) => {
  if (session.waitingForDelta && record.method === "item/agentMessage/delta") {
    session.waitingForDelta = false;
    request(session, "turn/interrupt", {
      threadId: session.threadId,
      turnId: session.turnId,
    });
    session.release();
  } else if (record.method === "turn/completed") {
    session.finish();
  } else if (record.method !== undefined && record.id !== undefined) {
    send(session, {
      error: { code: -32_000, message: "Declined by Maia worker policy." },
      id: record.id,
    });
  }
};

/** @param {Session} session @param {RpcRecord} record */
const answer = (session, record) => {
  if (record.id === 1 || record.id === 2 || record.id === 3)
    answerSetup(session, record);
  else answerTurn(session, record);
};

/** @param {string} root @param {string} port @param {Scenario} scenario */
const launch = (root, port, scenario) =>
  spawn(
    codex,
    [
      "app-server",
      "--stdio",
      ...workerArguments,
      "-c",
      `sandbox_mode="${scenario.sandbox ?? "read-only"}"`,
      "-c",
      'model_provider="scripted"',
      "-c",
      'model="gpt-5.5"',
      "-c",
      `model_providers.scripted={name="scripted",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
    ],
    {
      cwd: join(root, "workspace"),
      env: Object.fromEntries([
        ["CODEX_HOME", join(root, "codex-home")],
        ["HOME", root],
        ["PATH", process.env.PATH ?? ""],
        ["TMPDIR", root],
      ]),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

/** Stops the held model reply; nothing to stop until the model holds one. */
const waitForHold = () => {
  // The scripted model replaces this once it holds a reply.
};

/** A private root with a Codex home and a workspace holding one README. @param {string} name */
const prepareRoot = (name) => {
  const root = mkdtempSync(join(tmpdir(), `maia-codex-${name}-`));
  mkdirSync(join(root, "codex-home"));
  mkdirSync(join(root, "workspace"));
  writeFileSync(join(root, "workspace", "README.md"), "hello\n");
  return root;
};

/** Collects every stdout record, redacted, and answers it. @param {Session} session @param {string} root @param {string[]} lines */
const readRecords = (session, root, lines) => {
  const paths = /** @type {const} */ ([
    [session.work, "/workspace"],
    [join(root, "codex-home"), "/codex-home"],
    [root, "/private-root"],
  ]);
  let buffered = "";
  session.child.stdout.setEncoding("utf8");
  session.child.stdout.on("data", (/** @type {string} */ chunk) => {
    buffered += chunk;
    const complete = buffered.split("\n");
    buffered = complete.pop() ?? "";
    complete.filter(Boolean).forEach((line) => {
      lines.push(redact(paths, line));
      /** @type {RpcRecord} */
      const parsed = JSON.parse(line);
      answer(session, parsed);
    });
  });
};

/**
 * @param {Readonly<{ name: string; port: number; root: string; scenario: Scenario; server: import("node:http").Server }>} input
 * @param {(error?: Error) => void} settle
 * @param {{ release: () => void }} held
 * @returns {Session}
 */
const startSession = (input, settle, held) => {
  const child = launch(input.root, String(input.port), input.scenario);
  /** @type {{ timer?: NodeJS.Timeout }} */
  const deadline = {};
  /** @type {Session} */
  const session = {
    child,
    finish: (error) => {
      clearTimeout(deadline.timer);
      child.kill();
      input.server.close();
      rmSync(input.root, { force: true, recursive: true });
      settle(error);
    },
    id: 0,
    release: () => {
      held.release();
    },
    scenario: input.scenario,
    threadId: "",
    turnId: "",
    waitingForDelta: input.scenario.held !== undefined,
    work: join(input.root, "workspace"),
  };
  deadline.timer = setTimeout(() => {
    session.finish(new Error(`${input.name}: no turn completed`));
  }, DEADLINE_MS);
  return session;
};

/** @param {string} name @param {Scenario} scenario @returns {Promise<ReadonlyArray<string>>} */
const record = (name, scenario) =>
  new Promise((resolvePromise, reject) => {
    const root = prepareRoot(name);
    /** @type {string[]} */
    const lines = [];
    const held = { release: waitForHold };
    const server = scriptedModel(scenario, (stop) => {
      held.release = stop;
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      /** @type {Session} */
      const session = startSession(
        { name, port, root, scenario, server },
        (error) => {
          if (error === undefined) resolvePromise(lines);
          else reject(error);
        },
        held,
      );
      readRecords(session, root, lines);
      request(session, "initialize", {
        clientInfo: { name: "maia_node", title: "Maia Node", version: "0.0.0" },
      });
    });
  });

/** @param {string} name @param {Scenario} scenario @param {string} version */
const writeFixture = async (name, scenario, version) => {
  const lines = await record(name, scenario);
  const header = JSON.stringify({
    fixture: "maia.codex-app-server-recording/v1",
    prompt: scenario.prompt,
    recordedAt: new Date().toISOString().slice(0, 10),
    scenario: name,
    vendor: "codex-cli",
    version,
  });
  writeFileSync(
    join(output, `${name}.jsonl`),
    `${[header, ...lines].join("\n")}\n`,
  );
  process.stdout.write(`${name}: ${String(lines.length)} records\n`);
};

const version = codexVersion();
mkdirSync(output, { recursive: true });
await Object.entries(scenarios).reduce(
  (previous, [name, scenario]) =>
    previous.then(() => writeFixture(name, scenario, version)),
  Promise.resolve(),
);
