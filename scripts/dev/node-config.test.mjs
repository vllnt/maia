import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ensureProfileConfig,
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
    const target = { maiaHome: home, profile: "default" };
    writeNodePortRange(target, RANGE);
    const path = join(home, "config.toml");
    const first = readFileSync(path, "utf8");
    assert.equal(first, `[node]\nport_range = "${RANGE}"\n`);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(home).mode & 0o777, 0o700);
    writeNodePortRange(target, RANGE);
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
    const target = { maiaHome: home, profile: "default" };
    assert.equal(writeNodeSetting(target, "max_load_per_cpu", "4"), true);
    assert.equal(writeNodeSetting(target, "max_load_per_cpu", "4"), false);
    writeNodePortRange(target, RANGE);
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      `[node]\n${LINE}\nmax_load_per_cpu = 4\n`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a named profile's settings go into its own file, which starts as a private copy of the home's", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    mkdirSync(home, { mode: 0o700 });
    const shared = '[log]\nlevel = "debug"\n\n[runtime]\nroot = "/srv/dev"\n';
    writeFileSync(join(home, "config.toml"), shared);
    const target = { maiaHome: home, profile: "dev-alpha-0a1b2c" };
    writeNodePortRange(target, RANGE);
    const own = join(home, "profiles", target.profile, "config.toml");
    assert.equal(readFileSync(own, "utf8"), `${shared}\n[node]\n${LINE}\n`);
    assert.equal(statSync(own).mode & 0o777, 0o600);
    assert.equal(
      statSync(join(home, "profiles", target.profile)).mode & 0o777,
      0o700,
    );
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      shared,
      "the home's file is left alone",
    );
    assert.deepEqual(
      readdirSync(join(home, "profiles", target.profile)),
      ["config.toml"],
      "no draft is left behind",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a named profile in a home without a file starts empty", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const fresh = {
      maiaHome: join(root, "fresh-home"),
      profile: "dev-beta-0a1b2c",
    };
    writeNodePortRange(fresh, RANGE);
    assert.equal(
      readFileSync(
        join(fresh.maiaHome, "profiles", fresh.profile, "config.toml"),
        "utf8",
      ),
      `[node]\n${LINE}\n`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a profile's existing file is never replaced, valid or not, and the default profile gets none", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    const target = { maiaHome: home, profile: "dev" };
    const own = join(home, "profiles", "dev", "config.toml");
    mkdirSync(join(home, "profiles", "dev"), { recursive: true });
    writeFileSync(join(home, "config.toml"), '[log]\nlevel = "warn"\n');
    writeFileSync(own, "not toml [");
    assert.equal(ensureProfileConfig(target), own);
    assert.equal(
      readFileSync(own, "utf8"),
      "not toml [",
      "an invalid file stays for the Node to report",
    );
    writeFileSync(own, '[log]\nlevel = "error"\n');
    ensureProfileConfig(target);
    assert.equal(readFileSync(own, "utf8"), '[log]\nlevel = "error"\n');
    assert.equal(
      ensureProfileConfig({ maiaHome: home, profile: "default" }),
      join(home, "config.toml"),
    );
    assert.deepEqual(readdirSync(join(home, "profiles")), ["dev"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
