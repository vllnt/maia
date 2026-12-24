import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

import {
  isTemporaryDirectoryOwned,
  makeTemporaryDirectory,
  nodeRootFolder,
} from "./temporary-directory.mjs";

const helper = new URL("temporary-directory.mjs", import.meta.url).href;

/**
 * A child that makes a directory and prints its path, then exits at once
 * (`exit`) or runs until a signal ends it (`run`).
 * @param {"exit" | "run"} mode
 */
const startChild = async (mode) => {
  const script = `
import { makeTemporaryDirectory } from ${JSON.stringify(helper)};
const directory = makeTemporaryDirectory(${JSON.stringify(join(tmpdir(), "maia-temporary-test-"))});
process.stdout.write(directory.path + "\\n");
if (${JSON.stringify(mode)} === "run") setInterval(() => {}, 1000);
`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await once(child.stdout, "data");
  return { child, path: String(chunk).trim() };
};

/** @param {"SIGINT" | "SIGTERM"} signal */
const killMidRun = async (signal) => {
  const { child, path } = await startChild("run");
  assert.equal(existsSync(path), true);
  const exited = once(child, "exit");
  child.kill(signal);
  const [, endedBy] = await exited;
  assert.equal(existsSync(path), false, `${signal} left ${path}`);
  assert.equal(endedBy, signal, "the signal still ends the process");
};

void test("removes the directory when SIGINT ends the process mid-run", () =>
  killMidRun("SIGINT"));

void test("removes the directory when SIGTERM ends the process mid-run", () =>
  killMidRun("SIGTERM"));

void test("removes the directory when the process exits without removing it", async () => {
  const { child, path } = await startChild("exit");
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.equal(existsSync(path), false);
});

/**
 * A process that on SIGTERM writes to `marker` whether the directory named
 * by its first argument still stands, then exits.
 * @param {string} marker
 */
const ownedScript = (marker) => `
const { existsSync, writeFileSync } = require("node:fs");
process.on("SIGTERM", () => {
  writeFileSync(${JSON.stringify(marker)}, String(existsSync(process.argv[1])));
  process.exit(0);
});
setInterval(() => {}, 1000);
process.stdout.write("ready\\n");
`;

/**
 * A child that makes a directory, starts the owned process there, and prints
 * both; then exits at once (`exit`), runs until a signal ends it (`run`), or
 * runs with its own SIGINT handler that exits 130 a moment later (`handle`).
 * The owned process holds the event loop, so the exit is explicit.
 * @param {"exit" | "handle" | "run"} mode
 * @param {string} marker
 */
const ownerScript = (mode, marker) => `
import { spawn } from "node:child_process";
import { once } from "node:events";
import { makeTemporaryDirectory, ownProcess } from ${JSON.stringify(helper)};
const directory = makeTemporaryDirectory(${JSON.stringify(join(tmpdir(), "maia-temporary-test-"))});
const owned = spawn(process.execPath, ["-e", ${JSON.stringify(ownedScript(marker))}, directory.path], {
  stdio: ["ignore", "pipe", "inherit"],
});
ownProcess(owned);
await once(owned.stdout, "data");
process.stdout.write(JSON.stringify({ path: directory.path, pid: owned.pid }) + "\\n");
if (${JSON.stringify(mode)} === "handle")
  process.once("SIGINT", () => setTimeout(() => process.exit(130), 250));
if (${JSON.stringify(mode)} === "exit") process.exit(0);
else setInterval(() => {}, 1000);
`;

/**
 * Starts the owner and resolves once it prints its directory and the owned
 * process; rejects when it exits first.
 * @param {"exit" | "handle" | "run"} mode
 * @param {string} marker
 */
const startOwner = async (mode, marker) => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", ownerScript(mode, marker)],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const line = await Promise.race([
    once(child.stdout, "data").then(([chunk]) => String(chunk)),
    once(child, "exit").then(() => ""),
  ]);
  if (line === "") throw new Error("the owner exited before it started");
  const started = /** @type {{ path: string; pid: number }} */ (
    JSON.parse(line)
  );
  return { child, ...started };
};

/** @param {number} pid */
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Resolves true once no process has `pid`, or false after `tries` checks
 * 50 ms apart.
 * @param {number} pid
 * @param {number} tries
 * @returns {Promise<boolean>}
 */
const isGoneWithin = async (pid, tries) => {
  if (!isAlive(pid)) return true;
  if (tries <= 1) return false;
  await delay(50);
  return isGoneWithin(pid, tries - 1);
};

/** @param {"SIGINT" | "SIGTERM"} signal */
const stopOwnerMidRun = async (signal) => {
  const markers = mkdtempSync(join(tmpdir(), "maia-temporary-marker-"));
  const marker = join(markers, "stood");
  try {
    const { child, path, pid } = await startOwner("run", marker);
    const exited = once(child, "exit");
    child.kill(signal);
    const [, endedBy] = await exited;
    assert.equal(endedBy, signal, "the signal still ends the process");
    assert.equal(isAlive(pid), false, `${signal} left process ${String(pid)}`);
    assert.equal(readFileSync(marker, "utf8"), "true", "it stopped first");
    assert.equal(existsSync(path), false, `${signal} left ${path}`);
  } finally {
    rmSync(markers, { force: true, recursive: true });
  }
};

void test("stops an owned process before removing the directory when SIGINT ends the process", () =>
  stopOwnerMidRun("SIGINT"));

void test("stops an owned process before removing the directory when SIGTERM ends the process", () =>
  stopOwnerMidRun("SIGTERM"));

void test("leaves SIGINT to a once handler registered after it, while an owned process stops", async () => {
  const markers = mkdtempSync(join(tmpdir(), "maia-temporary-marker-"));
  const marker = join(markers, "stood");
  try {
    const { child, path, pid } = await startOwner("handle", marker);
    const exited = once(child, "exit");
    child.kill("SIGINT");
    const [code, endedBy] = await exited;
    assert.equal(code, 130, "its handler ends the process");
    assert.ok(!endedBy, `${String(endedBy)} ended the process`);
    assert.equal(isAlive(pid), false, `SIGINT left process ${String(pid)}`);
    assert.equal(readFileSync(marker, "utf8"), "true", "it stopped first");
    assert.equal(existsSync(path), false, `SIGINT left ${path}`);
  } finally {
    rmSync(markers, { force: true, recursive: true });
  }
});

void test("stops an owned process when the process exits without stopping it", async () => {
  const markers = mkdtempSync(join(tmpdir(), "maia-temporary-marker-"));
  try {
    const { child, path, pid } = await startOwner(
      "exit",
      join(markers, "stood"),
    );
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
    assert.equal(existsSync(path), false);
    assert.equal(
      await isGoneWithin(pid, 200),
      true,
      `the exit left process ${String(pid)}`,
    );
  } finally {
    rmSync(markers, { force: true, recursive: true });
  }
});

void test("a directory is owned from its making until its removal", () => {
  const directory = makeTemporaryDirectory(join(tmpdir(), "maia-owned-"));
  assert.equal(isTemporaryDirectoryOwned(directory.path), true);
  directory.remove();
  assert.equal(isTemporaryDirectoryOwned(directory.path), false);
  assert.equal(
    isTemporaryDirectoryOwned(join(tmpdir(), "made-elsewhere")),
    false,
  );
});

void test("a test Node's root stays out of /tmp on Linux, and keeps /tmp elsewhere", () => {
  const runner = join(homedir(), ".cache");
  assert.equal(nodeRootFolder({ ["RUNNER_TEMP"]: runner }, "linux"), runner);
  assert.equal(
    nodeRootFolder(
      { ["RUNNER_TEMP"]: "/tmp/runner", ["XDG_RUNTIME_DIR"]: runner },
      "linux",
    ),
    runner,
  );
  assert.equal(
    nodeRootFolder({ ["XDG_RUNTIME_DIR"]: "/tmp" }, "linux"),
    runner,
  );
  assert.equal(nodeRootFolder({ ["XDG_RUNTIME_DIR"]: "run" }, "linux"), runner);
  assert.equal(nodeRootFolder({}, "darwin"), "/tmp");
});
