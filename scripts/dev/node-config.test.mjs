import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  nodeSettingOf,
  withNodePortRange,
  withNodeSetting,
  writeNodePortRange,
  writeNodeSetting,
} from "./node-config.mjs";

const RANGE = "20310-20399";
const LINE = `port_range = "${RANGE}"`;

void test("each file gets the range under [node] and keeps its other lines", () => {
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const cases = [
    ["", `[node]\n${LINE}\n`],
    ['[log]\nlevel = "debug"\n', `[log]\nlevel = "debug"\n\n[node]\n${LINE}\n`],
    [
      "[node]\nmax_active_sessions = 3\n",
      `[node]\n${LINE}\nmax_active_sessions = 3\n`,
    ],
    [
      '[node]\nmax_active_sessions = 3\n  port_range = "41000-41999"\n',
      `[node]\nmax_active_sessions = 3\n${LINE}\n`,
    ],
    [
      '[node] # limits\nmax_active_sessions = 3\n\n[log]\nlevel = "warn"\n',
      `[node] # limits\n${LINE}\nmax_active_sessions = 3\n\n[log]\nlevel = "warn"\n`,
    ],
    [
      '[log]\nlevel = "warn"\n[node]\nmax_active_sessions = 3',
      `[log]\nlevel = "warn"\n[node]\n${LINE}\nmax_active_sessions = 3\n`,
    ],
  ];
  cases.forEach(([text, expected]) => {
    assert.equal(withNodePortRange(text, RANGE), expected, text);
  });
});

void test("a port_range under another table is left alone", () => {
  assert.equal(
    withNodePortRange('[other]\nport_range = "x"\n', RANGE),
    `[other]\nport_range = "x"\n\n[node]\nport_range = "${RANGE}"\n`,
  );
});

void test("the file is created private to the user, and a second write changes nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    writeNodePortRange(home, RANGE);
    const path = join(home, "config.toml");
    const first = readFileSync(path, "utf8");
    assert.equal(first, `[node]\nport_range = "${RANGE}"\n`);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(home).mode & 0o777, 0o700);
    writeNodePortRange(home, RANGE);
    assert.equal(readFileSync(path, "utf8"), first);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("sets any [node] key and reports whether the file changed", () => {
  assert.equal(
    withNodeSetting("[node]\nmax_load_per_cpu = 1\n", "max_load_per_cpu", "4"),
    "[node]\nmax_load_per_cpu = 4\n",
  );
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    assert.equal(writeNodeSetting(home, "max_load_per_cpu", "4"), true);
    assert.equal(writeNodeSetting(home, "max_load_per_cpu", "4"), false);
    writeNodePortRange(home, RANGE);
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      `[node]\n${LINE}\nmax_load_per_cpu = 4\n`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("reads a [node] key and nothing under another table", () => {
  const text =
    '[log]\nmax_load_per_cpu = 9\n\n[node] # limits\nport_range = "1-2"\nmax_load_per_cpu = 4 # loaded host\n\n[other]\nx = 1\n';
  assert.equal(nodeSettingOf(text, "max_load_per_cpu"), "4");
  assert.equal(nodeSettingOf(text, "port_range"), '"1-2"');
  assert.equal(nodeSettingOf(text, "x"), undefined);
  assert.equal(nodeSettingOf("[log]\nx = 1\n", "x"), undefined);
});
