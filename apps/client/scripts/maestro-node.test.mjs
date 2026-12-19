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

/** The fixed exports of the relay harness the wrapper loads. */
const HARNESS_BASE = [
  `import { makeTemporaryDirectory } from ${JSON.stringify(HELPER)};`,
  "export const BOOT_MAESTRO_ENV = {};",
  'export const SEEDED_MAESTRO_ENV = { MAIA_EXPECT_REPLY: "", MAIA_SEND_TEXT: "", MAIA_SESSION_TITLE: "seed" };',
  'export const parseSeededMaestroCommand = () => ({ arguments_: [], command: "true", custom: true, expectedTurns: 0, verifyRelay: false });',
  "export const spawnSeededCommand = () => Promise.resolve(0);",
  'export const verifySeededRelay = () => ({ ok: true, summary: "fixed" });',
].join("\n");

/** A seeding that fails after `delay` ms with the planted text. */
const failingSeed = (/** @type {number} */ delay) =>
  [
    "  return new Promise((_resolve, reject) => {",
    `    setTimeout(() => { reject(new Error(${JSON.stringify(PLANTED_ERROR)})); }, ${String(delay)});`,
    "  });",
  ].join("\n");

/** A seeding that succeeds, whose Node takes 300 ms to stop and says when it starts and ends. */
const SUCCEEDING_SEED = [
  "  const stop = () => {",
  "    process.stdout.write('stopping\\n');",
  "    return new Promise((resolve) => {",
  "      setTimeout(() => { process.stdout.write('stopped\\n'); resolve(); }, 300);",
  "    });",
  "  };",
  '  return Promise.resolve({ code: "fake", node: { stop }, tap: { close: () => Promise.resolve(), origin: "http://127.0.0.1:1", stats: {} } });',
].join("\n");

/**
 * A stand-in harness whose seeding first makes a folder with the real
 * temporary-directory helper, as startNode makes the Node's root, and says so.
 * @param {string} seed the rest of the seeding's body
 */
const harnessOf = (seed) =>
  [
    HARNESS_BASE,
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
  const e2e = join(root, "apps", "web", "e2e");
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
  child.stdout.on("data", (chunk) => {
    output.push(String(chunk));
    if (signal && String(chunk).startsWith(signalOn)) child.kill(signal);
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
 * Runs the real maestro-node.mjs against a stand-in harness built from `seed`.
 * @param {string} seed
 * @param {{ signal?: NodeJS.Signals; signalOn?: string }} [options]
 */
const runWrapper = async (seed, { signal, signalOn = "seeding " } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "m-wrapper-"));
  try {
    return await runScript(writeTree(root, harnessOf(seed)), {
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
  assert.equal(existsSync(folder), false, "the folder is removed");
});

void test("maestro-node.mjs keeps its SIGTERM handler until its last stop ends, so a signal during that stop still lets it finish", async () => {
  const { code, signal, text } = await runWrapper(SUCCEEDING_SEED, {
    signal: "SIGTERM",
    signalOn: "stopping",
  });
  assert.deepEqual(
    { code, signal, stopped: text.includes("stopped") },
    { code: 143, signal: "none", stopped: true },
    "the stop ends before the wrapper exits with 143",
  );
});
