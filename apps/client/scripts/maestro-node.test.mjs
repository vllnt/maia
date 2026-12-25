import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPTS = import.meta.dirname;
const HELPER = pathToFileURL(
  join(SCRIPTS, "..", "..", "..", "scripts", "lib", "temporary-directory.mjs"),
).href;

/** Text a failed seeding can carry: the Node's stderr and a Session's failure message. */
const PLANTED_STDERR = "PLANTED_NODE_STDERR";
const PLANTED_SESSION = "PLANTED_SESSION_FAILURE";
const PLANTED_ERROR = `The Node exited with 1.\n${PLANTED_STDERR}\nSession failed: ${PLANTED_SESSION}`;

/** A report that prints nothing: the default stand-in for the relay's fixed-field lines. */
const NO_REPORT = "() => Promise.resolve([])";

/**
 * The fixed exports of the relay harness the wrapper loads.
 * @param {string} report the stand-in for `relayReportLines`
 * @param {number} heartbeatMs how often a running flow prints the report
 */
const harnessBase = (report, heartbeatMs) =>
  [
    `import { makeTemporaryDirectory } from ${JSON.stringify(HELPER)};`,
    "export const BOOT_MAESTRO_ENV = {};",
    `export const HEARTBEAT_MS = ${String(heartbeatMs)};`,
    `export const relayReportLines = ${report};`,
    'export const SEEDED_MAESTRO_ENV = { MAIA_EXPECT_REPLY: "", MAIA_SEND_TEXT: "", MAIA_SESSION_TITLE: "seed" };',
    'export const parseSeededMaestroCommand = () => ({ arguments_: [], command: "true", custom: true, expectedTurns: 0, verifyRelay: false });',
    'export const verifySeededRelay = () => ({ ok: true, summary: "fixed" });',
  ].join("\n");

const HARNESS_BASE = harnessBase(NO_REPORT, 60_000);

/** A seeding that fails after `delay` ms with the planted text. */
const failingSeed = (/** @type {number} */ delay) =>
  [
    "  return new Promise((_resolve, reject) => {",
    `    setTimeout(() => { reject(new Error(${JSON.stringify(PLANTED_ERROR)})); }, ${String(delay)});`,
    "  });",
  ].join("\n");

/** A seeding that throws before it returns a promise. */
const THROWING_SEED = `  throw new Error(${JSON.stringify(PLANTED_ERROR)});`;

/**
 * A seeding that succeeds after `delay` ms, whose Node takes `stopMs` ms to
 * stop and says when its stop starts and ends.
 * @param {number} delay
 * @param {number} stopMs
 */
const succeedingSeed = (delay, stopMs) =>
  [
    "  const stop = () => {",
    "    process.stdout.write('stopping\\n');",
    "    return new Promise((resolve) => {",
    `      setTimeout(() => { process.stdout.write('stopped\\n'); resolve(); }, ${String(stopMs)});`,
    "    });",
    "  };",
    '  const seeded = { code: "fake", node: { stop }, tap: { close: () => Promise.resolve(), origin: "http://127.0.0.1:1", stats: {} } };',
    `  return new Promise((resolve) => { setTimeout(() => { resolve(seeded); }, ${String(delay)}); });`,
  ].join("\n");

/** A flow that ends at once with 0. */
const QUICK_FLOW = "() => Promise.resolve(0)";

/** A flow that says it runs, then ends with 1 after 150 ms, as a killed Maestro does. */
const SLOW_FLOW = [
  "() => {",
  "  process.stdout.write('flow running\\n');",
  "  return new Promise((resolve) => { setTimeout(() => { resolve(1); }, 150); });",
  "}",
].join("\n");

/**
 * A stand-in harness whose seeding first makes a folder with the real
 * temporary-directory helper, as startNode makes the Node's root, and says so.
 * @param {string} seed the rest of the seeding's body
 * @param {string} flow the flow command's stand-in
 */
const harnessOf = (seed, flow) =>
  [
    HARNESS_BASE,
    `export const spawnSeededCommand = ${flow};`,
    "export const startSeededMobileNode = () => {",
    `  const folder = makeTemporaryDirectory(${JSON.stringify(join(tmpdir(), "m-seed-"))});`,
    "  process.stdout.write(`seeding ${folder.path}\\n`);",
    seed,
    "};",
  ].join("\n");

/**
 * Copies the real maestro-node.mjs into a scratch tree beside `harness`.
 * @param {string} root
 * @param {string} harness
 */
const writeTree = (root, harness) => {
  const scripts = join(root, "apps", "client", "scripts");
  const e2e = join(root, "apps", "web", "e2e", "relay-tap");
  const bin = join(root, "services", "node", "dist", "bin");
  [scripts, e2e, bin].forEach((folder) => {
    mkdirSync(folder, { recursive: true });
  });
  copyFileSync(
    join(SCRIPTS, "maestro-node.mjs"),
    join(scripts, "maestro-node.mjs"),
  );
  writeFileSync(join(bin, "maia-node.mjs"), "");
  writeFileSync(join(e2e, "relay-tap.ts"), harness);
  return join(scripts, "maestro-node.mjs");
};

/**
 * Runs `script`, sends `signal` when a line starts with `signalOn`, and
 * reads how it ended.
 * @param {string} script
 * @param {{ signal?: NodeJS.Signals; signalOn: string }} options
 */
const runScript = async (script, { signal, signalOn }) => {
  const child = spawn(process.execPath, [script, "--", "true"], {
    env: { ...process.env, ["CI"]: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  /** @type {string[]} */
  const output = [];
  // Chunks can merge lines, so this looks for a line that starts with
  // `signalOn` anywhere in the output so far, and signals once.
  const signals = { sent: false };
  child.stdout.on("data", (chunk) => {
    output.push(String(chunk));
    const lines = output.join("").split("\n");
    if (signal && !signals.sent && lines.some((l) => l.startsWith(signalOn))) {
      signals.sent = true;
      child.kill(signal);
    }
  });
  child.stderr.on("data", (chunk) => {
    output.push(String(chunk));
  });
  const [code, ended] = await once(child, "exit");
  const text = output.join("");
  return {
    code,
    folder: /seeding (\S+)/u.exec(text)?.[1],
    signal: ended ?? "none",
    text,
  };
};

/**
 * Runs the real maestro-node.mjs against a stand-in harness built from
 * `seed` and `flow`.
 * @param {string} seed
 * @param {{ flow?: string; signal?: NodeJS.Signals; signalOn?: string }} [options]
 */
const runWrapper = async (
  seed,
  { flow = QUICK_FLOW, signal, signalOn = "seeding " } = {},
) => {
  const root = mkdtempSync(join(tmpdir(), "m-wrapper-"));
  try {
    return await runScript(writeTree(root, harnessOf(seed, flow)), {
      signal,
      signalOn,
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} text */
const assertNoPlantedText = (text) => {
  [PLANTED_STDERR, PLANTED_SESSION, "The Node exited"].forEach((planted) => {
    assert.ok(!text.includes(planted), `no "${planted}" in the output`);
  });
};

void test("maestro-node.mjs prints one fixed line for a failed seeding, never its error text, exits 1 and removes its folders", async () => {
  const { code, folder, signal, text } = await runWrapper(failingSeed(20));
  assert.ok(folder, "the seeding made its folder");
  assert.deepEqual({ code, signal }, { code: 1, signal: "none" });
  assert.match(text, /^maestro-node\.mjs: seeding failed$/mu);
  assertNoPlantedText(text);
  assert.equal(existsSync(folder), false, "the folder is removed");
});

void test("maestro-node.mjs keeps 143 when a SIGTERM during seeding makes the seeding fail, prints none of its text and removes its folders", async () => {
  const { code, folder, signal, text } = await runWrapper(failingSeed(300), {
    signal: "SIGTERM",
  });
  assert.ok(folder, "the seeding made its folder before the signal");
  assert.deepEqual(
    { code, signal },
    { code: 143, signal: "none" },
    "the wrapper ends its own way, with 143, not by the signal",
  );
  assertNoPlantedText(text);
  assert.ok(!text.includes("seeding failed"), "nothing after a signal");
  assert.equal(existsSync(folder), false, "the folder is removed");
});

void test("maestro-node.mjs prints the fixed line, never the error, for a seeding that throws before it returns a promise", async () => {
  const { code, signal, text } = await runWrapper(THROWING_SEED);
  assert.deepEqual({ code, signal }, { code: 1, signal: "none" });
  assert.match(text, /^maestro-node\.mjs: seeding failed$/mu);
  assertNoPlantedText(text);
});

void test("maestro-node.mjs runs no flow after a SIGTERM during a seeding that then succeeds, stops that Node and exits 143", async () => {
  const { code, signal, text } = await runWrapper(succeedingSeed(200, 50), {
    flow: SLOW_FLOW,
    signal: "SIGTERM",
  });
  assert.deepEqual(
    {
      code,
      flowRan: text.includes("flow running"),
      signal,
      stopped: text.includes("stopped"),
    },
    { code: 143, flowRan: false, signal: "none", stopped: true },
    "no flow, the seeded Node stopped, and 143",
  );
});

void test("maestro-node.mjs keeps 143 and prints no second relay line after a SIGTERM during the flow", async () => {
  const { code, signal, text } = await runWrapper(succeedingSeed(0, 0), {
    flow: SLOW_FLOW,
    signal: "SIGTERM",
    signalOn: "flow running",
  });
  assert.deepEqual({ code, signal }, { code: 143, signal: "none" });
  assert.doesNotMatch(text, /^maestro-node\.mjs: relay /mu);
});

void test("maestro-node.mjs keeps its SIGTERM handler until its last stop ends, so a signal during that stop still lets it finish", async () => {
  const { code, signal, text } = await runWrapper(succeedingSeed(0, 300), {
    signal: "SIGTERM",
    signalOn: "stopping",
  });
  assert.deepEqual(
    { code, signal, stopped: text.includes("stopped") },
    { code: 143, signal: "none", stopped: true },
    "the stop ends before the wrapper exits with 143",
  );
});

/** A seeded Node that makes no folder, so a run the test kills leaves nothing behind. */
const FOLDERLESS_SEED = [
  "export const startSeededMobileNode = () => Promise.resolve({",
  '  code: "fake",',
  "  node: { stop: () => Promise.resolve() },",
  '  tap: { close: () => Promise.resolve(), origin: "http://127.0.0.1:1", stats: {} },',
  "});",
].join("\n");

/**
 * Runs the real maestro-node.mjs against a stand-in harness that has the given
 * report and flow and makes no folder.
 * @param {{ flow: string; report: string; signal?: NodeJS.Signals; signalOn: string }} options
 */
const runReporting = async ({ flow, report, signal, signalOn }) => {
  const root = mkdtempSync(join(tmpdir(), "m-report-"));
  const harness = [
    harnessBase(report, 50),
    `export const spawnSeededCommand = ${flow};`,
    FOLDERLESS_SEED,
  ].join("\n");
  try {
    return await runScript(writeTree(root, harness), { signal, signalOn });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** A report whose lines say which kind of report asked. */
const KIND_REPORT =
  '(_seeded, _turns, { final }) => Promise.resolve([final ? "maestro-node.mjs: lost turn=2 final" : "maestro-node.mjs: heartbeat relay (beat)"])';

/** A flow that runs 1.5 s unless the wrapper ends first, as a hanging Maestro run does. */
const HANGING_FLOW = [
  "() => {",
  "  process.stdout.write('flow running\\n');",
  "  return new Promise((resolve) => { setTimeout(() => { resolve(1); }, 1500); });",
  "}",
].join("\n");

void test("maestro-node.mjs prints the relay report while a flow runs, so a step the runner kills still says where each turn stood", async () => {
  const { signal, text } = await runReporting({
    flow: HANGING_FLOW,
    report: KIND_REPORT,
    signal: "SIGKILL",
    signalOn: "maestro-node.mjs: heartbeat relay",
  });
  assert.equal(
    signal,
    "SIGKILL",
    "the wrapper was killed with its flow running",
  );
  assert.match(text, /^maestro-node\.mjs: heartbeat relay \(beat\)$/mu);
});

void test("maestro-node.mjs prints the final report once, after the relay line, and keeps the flow's exit code", async () => {
  const { code, text } = await runReporting({
    flow: SLOW_FLOW,
    report: KIND_REPORT,
    signalOn: "never",
  });
  assert.equal(code, 1, "the flow's code stands");
  const lines = text.split("\n");
  assert.equal(
    lines.filter((line) => line === "maestro-node.mjs: lost turn=2 final")
      .length,
    1,
  );
  assert.ok(
    lines.indexOf("maestro-node.mjs: lost turn=2 final") >
      lines.indexOf("flow running"),
    "after the flow",
  );
});

void test("maestro-node.mjs prints the final report on a SIGTERM and still exits 143; a report that fails changes nothing", async () => {
  const signalled = await runReporting({
    flow: HANGING_FLOW,
    report: KIND_REPORT,
    signal: "SIGTERM",
    signalOn: "flow running",
  });
  assert.equal(signalled.code, 143);
  assert.match(signalled.text, /^maestro-node\.mjs: lost turn=2 final$/mu);
  const failing = await runReporting({
    flow: SLOW_FLOW,
    report: "() => Promise.reject(new Error('PLANTED_REPORT_FAILURE'))",
    signalOn: "never",
  });
  assert.equal(failing.code, 1, "the flow's code stands");
  assert.ok(!failing.text.includes("PLANTED_REPORT_FAILURE"));
});
