import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NEUTRAL_HOSTNAME } from "../harness-fixture-scan.mjs";

import {
  cleanEnvironment,
  VENDOR_COMMANDS,
  vendorClis,
} from "./record-harness-fixtures.mjs";

/** Every variable a recording gets: nothing else of the calling shell reaches it. */
const ALLOWED = [
  "HOME",
  "HOSTNAME",
  "LOGNAME",
  "MAIA_RECORD_CLI",
  "MAIA_RECORD_FIXTURES",
  "MAIA_RECORD_HOME",
  "MAIA_RECORD_HOSTNAME",
  "MAIA_RECORD_USER",
  "PATH",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
];

const HOME = "/tmp/maia-record-test";

describe("harness fixture recording environment", () => {
  const environment = cleanEnvironment(HOME, ["test-echo", "other-executor"]);

  it("runs under the temporary home and the neutral names", () => {
    expect(environment.HOME).toBe(HOME);
    expect(environment.HOSTNAME).toBe(NEUTRAL_HOSTNAME);
    expect(environment.USER).toBe("maia");
    expect(environment.XDG_STATE_HOME).toBe(`${HOME}/.local/state`);
  });

  it("hands the real names to the recorder to redact and scan for", () => {
    expect(environment.MAIA_RECORD_HOSTNAME).toBe(hostname());
    expect(environment.MAIA_RECORD_USER).toBe(userInfo().username);
    expect(environment.MAIA_RECORD_FIXTURES).toBe("test-echo,other-executor");
  });

  it("holds no login, token or other variable of the calling shell", () => {
    expect(Object.keys(environment).toSorted()).toEqual(ALLOWED);
  });
});

const vendors = Object.keys(VENDOR_COMMANDS);

/** What a person's shell may hold: a key, an endpoint and a login folder of each vendor CLI. */
const planted = {
  ["ANTHROPIC_API_KEY"]: "planted-key-a",
  ["ANTHROPIC_AUTH_TOKEN"]: "planted-key-b",
  ["ANTHROPIC_BASE_URL"]: "https://planted.example.com",
  ["CLAUDE_CONFIG_DIR"]: "/planted/login-a",
  ["CODEX_HOME"]: "/planted/login-b",
  ["OPENAI_API_KEY"]: "planted-key-c",
  ["OPENAI_BASE_URL"]: "https://planted.example.com/v1",
};

const unplant = () => {
  Object.keys(planted).forEach((name) => {
    Reflect.deleteProperty(process.env, name);
  });
};

describe("a vendor recording's environment", () => {
  beforeAll(() => {
    Object.assign(process.env, planted);
  });

  afterAll(unplant);

  it("inherits no credential, endpoint or login folder of the calling shell", () => {
    const environment = cleanEnvironment(HOME, vendors);
    expect(Object.keys(environment).toSorted()).toEqual(ALLOWED);
    Object.values(planted).forEach((value) => {
      expect(Object.values(environment).join("\n")).not.toContain(value);
    });
  });

  it("names no endpoint: the model address is the recorder's own loopback one", () => {
    const values = Object.values(cleanEnvironment(HOME, vendors));
    expect(values.filter((value) => /^[a-z]+:\/\//iu.test(value))).toEqual([]);
  });

  it("keeps every folder a CLI may write under the temporary home", () => {
    const folders = Object.entries(cleanEnvironment(HOME, vendors))
      .filter(([name]) => /^(?:HOME|TMPDIR|USERPROFILE|XDG_)/u.test(name))
      .map(([, value]) => value);
    expect(folders).toHaveLength(8);
    expect(
      folders.filter(
        (value) => value !== HOME && !value.startsWith(`${HOME}/`),
      ),
    ).toEqual([]);
  });
});

/** A folder that holds a CLI, and a folder that holds a link to it. */
const directory = realpathSync(mkdtempSync(join(tmpdir(), "maia-record-cli-")));
const executable = join(directory, "claude");
const linked = join(directory, "linked");

beforeAll(() => {
  writeFileSync(executable, "");
  chmodSync(executable, 0o755);
  mkdirSync(linked);
  symlinkSync(executable, join(linked, "claude"));
});

afterAll(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe("a vendor CLI", () => {
  it("is the one this host has, asked for its version alone", () => {
    /** @type {string[]} */
    const asked = [];
    const clis = vendorClis(vendors, { ["PATH"]: directory }, (found) => {
      asked.push(found);
      return "9.8.7 (a vendor CLI)\n";
    });
    expect(clis).toEqual({ ["claude-code"]: { executable, version: "9.8.7" } });
    expect(asked).toEqual([executable]);
    const environment = cleanEnvironment(HOME, vendors, clis);
    expect(JSON.parse(environment.MAIA_RECORD_CLI ?? "")).toEqual(clis);
  });

  it("is the file a link on the PATH points at, which is the path a Node approves", () => {
    expect(vendorClis(vendors, { ["PATH"]: linked }, () => "9.8.7")).toEqual({
      ["claude-code"]: { executable, version: "9.8.7" },
    });
  });

  it("is absent for an executor that launches none", () => {
    expect(
      vendorClis(["test-echo"], { ["PATH"]: directory }, () => "1.2.3"),
    ).toEqual({});
  });
});
