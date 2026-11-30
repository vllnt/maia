import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

import {
  captureValue,
  decodeAdapter,
  fill,
  findExecutable,
  loadTool,
  programName,
  referenceVariable,
} from "./tools.mjs";

const adapter = {
  attach: ["/opt/tool", "--session", "{session}"],
  executables: ["/opt/tool"],
  hiddenPane: { capture: { pane: "pane.id" }, command: ["/opt/tool", "tab"] },
  name: "example",
  open: { capture: { pane: "" }, command: ["/opt/tool", "open"] },
  run: ["/opt/tool", "run", "{pane}", "{line}"],
  stop: [["/opt/tool", "stop", "{session}"]],
  visiblePane: {
    capture: { pane: "pane.id" },
    command: ["/opt/tool", "split", "{target}", "{direction}"],
  },
};

void test("accepts a complete description and refuses gaps and extra keys", () => {
  assert.equal(decodeAdapter(adapter).name, "example");
  const withoutAttach = Object.fromEntries(
    Object.entries(adapter).filter(([key]) => key !== "attach"),
  );
  assert.throws(() => decodeAdapter(withoutAttach));
  assert.throws(() => decodeAdapter({ ...adapter, extra: true }));
});

void test("describes the reference terminal multiplexer and GNU screen in the same format", () => {
  ["reference-terminal-multiplexer", "screen"].forEach((name) => {
    const path = fileURLToPath(new URL(`${name}.json`, import.meta.url));
    assert.equal(
      decodeAdapter(JSON.parse(readFileSync(path, "utf8"))).name,
      name,
    );
  });
});

void test("takes the reference terminal multiplexer's program from its variable, and names none itself", () => {
  const path = fileURLToPath(
    new URL("reference-terminal-multiplexer.json", import.meta.url),
  );
  const { executables } = decodeAdapter(JSON.parse(readFileSync(path, "utf8")));
  assert.deepEqual(executables, ["{reference}"]);
  assert.equal(
    programName("{reference}", { [referenceVariable]: "/opt/reference" }),
    "/opt/reference",
  );
  assert.equal(programName("screen", {}), "screen");
  assert.throws(
    () => programName("{reference}", {}),
    /MAIA_TERMINAL_REFERENCE names no program/u,
  );
});

void test("finds an executable by path or on PATH, and names a missing one", () => {
  const sh = findExecutable("sh", "/nonexistent:/bin:/usr/bin");
  assert.equal(findExecutable(sh, ""), sh);
  assert.throws(
    () => findExecutable("maia-no-such-tool", "/bin"),
    /maia-no-such-tool is not installed/u,
  );
});

void test("fills placeholders and refuses an unknown one", () => {
  const known = new Map([
    ["pane", "p1"],
    ["session", "maia-bench-1"],
  ]);
  assert.equal(fill("{session}:{pane}", known), "maia-bench-1:p1");
  assert.equal(fill("no placeholder", known), "no placeholder");
  assert.throws(
    () => fill("{workspace}", known),
    /No value for \{workspace\}/u,
  );
});

void test("captures the whole output or a value at a dotted JSON path", () => {
  assert.equal(captureValue(" %3\n", ""), "%3");
  assert.equal(
    captureValue('{"result":{"pane":{"id":"w1-2"}}}', "result.pane.id"),
    "w1-2",
  );
  assert.equal(captureValue('{"id":7}', "id"), "7");
  assert.throws(
    () => captureValue('{"result":{}}', "result.pane.id"),
    /no value at result\.pane\.id/u,
  );
});

/** @param {string} script */
const shell = (script) => ["sh", "-c", script];

/** A tool whose commands are shell one-liners that print pane IDs. */
const shellTool = {
  attach: ["true"],
  executables: ["sh"],
  hiddenPane: {
    capture: { pane: "result.pane.id" },
    command: shell(`echo '{"result":{"pane":{"id":"h{index}"}}}'`),
  },
  name: "shell",
  open: { capture: { pane: "" }, command: shell("echo p0") },
  run: ["true"],
  stop: [["true"]],
  visiblePane: {
    capture: { pane: "" },
    command: shell("echo {target}.{direction}{index}"),
  },
};

/**
 * Opens `shellTool` with `fields` in a fresh state directory.
 * @param {import("node:test").TestContext} context @param {Readonly<Record<string, unknown>>} fields
 */
const openShellTool = async (context, fields) => {
  const state = mkdtempSync(join(tmpdir(), "maia-terminal-tool-"));
  context.after(() => {
    rmSync(state, { force: true, recursive: true });
  });
  const path = join(state, "tool.json");
  writeFileSync(path, JSON.stringify({ ...shellTool, ...fields }));
  const setup = {
    columns: 200,
    environment: { ["PATH"]: "/usr/bin:/bin" },
    id: "t1",
    rows: 50,
    scrollback: 100,
    shell: "/bin/sh",
    state,
  };
  return { session: await loadTool(path, false).open(setup), state };
};

void test("splits visible panes breadth first and captures a dotted pane ID", async (context) => {
  const { session } = await openShellTool(context, {});
  assert.deepEqual(await session.addPanes(3, true), [
    "p0.right1",
    "p0.down2",
    "p0.right1.down3",
  ]);
  assert.deepEqual(await session.addPanes(1, false), ["h4"]);
});

void test("starts the tool through {executable}, the real path of its first executable", async (context) => {
  const { session } = await openShellTool(context, {
    attach: ["{executable}", "-c", "true"],
    open: {
      capture: { pane: "" },
      command: ["{executable}", "-c", "echo p0"],
    },
  });
  const sh = findExecutable("sh", "/usr/bin:/bin");
  assert.equal(session.firstPane, "p0");
  assert.deepEqual(session.attach, [sh, "-c", "true"]);
});

/** Waits until `pid` has exited, at most 5 s. @param {number} pid @returns {Promise<boolean>} */
const exits = async (pid, tries = 50) => {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  if (tries === 0) return false;
  await sleep(100);
  return exits(pid, tries - 1);
};

void test("opens once the server answers, and stops the server with the session", async (context) => {
  const { session, state } = await openShellTool(context, {
    ready: ["test", "-e", "{state}/up"],
    server: [
      "sh",
      "-c",
      "echo $$ > {state}/server.pid; sleep 0.3; touch {state}/up; exec sleep 30",
    ],
  });
  assert.ok(existsSync(join(state, "up")));
  const pid = Number(readFileSync(join(state, "server.pid"), "utf8"));
  await session.stop();
  assert.ok(await exits(pid));
});
