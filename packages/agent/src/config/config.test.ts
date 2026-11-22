import assert from "node:assert/strict";
import test from "node:test";

import { MaiaConfigError, parseMaiaConfig } from "./config.js";

const FILE = "/srv/maia/config.toml";

const refused = (text: string): MaiaConfigError => {
  try {
    parseMaiaConfig({ file: FILE, text });
  } catch (error) {
    if (error instanceof MaiaConfigError) return error;
    throw error;
  }
  return assert.fail("the config was accepted");
};

const THINKING_EXPECTED =
  'Expected "off" | "minimal" | "low" | "medium" | "high" | "xhigh"';

void test("a valid file decodes, and every key it leaves out takes its default", () => {
  assert.deepEqual(
    parseMaiaConfig({
      file: FILE,
      text: `
schema_version = 1 # the only version

[runtime]
profile = "work"

[agent]
model = "openai-codex/gpt-5.6-luna"
thinking = "low"
`,
    }),
    {
      agent: { model: "openai-codex/gpt-5.6-luna", thinking: "low" },
      log: { level: "info" },
      network: {},
      runtime: { profile: "work" },
      schemaVersion: 1,
      telemetry: { enabled: false },
    },
  );
  const defaults = {
    agent: {},
    log: { level: "info" },
    network: {},
    runtime: { profile: "default" },
    schemaVersion: 1,
    telemetry: { enabled: false },
  };
  assert.deepEqual(parseMaiaConfig({ file: FILE, text: "" }), defaults);
  assert.deepEqual(
    parseMaiaConfig({ file: FILE, text: "[agent]\n# nothing set\n" }),
    defaults,
  );
});

void test("an unknown table or key fails, naming it, its file and its line", () => {
  const unknownTable = refused('schema_version = 1\n\n[bogus]\nkey = "x"\n');
  assert.deepEqual(unknownTable.problems, [
    { line: 3, message: "bogus: unknown setting" },
  ]);
  assert.equal(unknownTable.message, `${FILE}:3: bogus: unknown setting`);
  assert.equal(unknownTable.file, FILE);
  assert.equal(unknownTable._tag, "MaiaConfigError");

  assert.equal(
    refused('[agent]\nmodel = "x"\nextra = "y"\n').message,
    `${FILE}:3: agent.extra: unknown setting`,
  );
  assert.equal(
    refused("verbose = true\n").message,
    `${FILE}:1: verbose: unknown setting`,
  );
});

void test("a wrong type fails, naming the key, the expected type and the line", () => {
  assert.equal(
    refused("[runtime]\nprofile = 5\n").message,
    `${FILE}:2: runtime.profile: Expected string`,
  );
  assert.equal(
    refused('\n\n[agent]\nmodel = "x"\nthinking = 3\n').message,
    `${FILE}:5: agent.thinking: ${THINKING_EXPECTED}`,
  );
  assert.equal(
    refused('schema_version = "1"\n').message,
    `${FILE}:1: schema_version: Expected number`,
  );
  assert.equal(
    refused("[agent]\nmodel = true\n").message,
    `${FILE}:2: agent.model: Expected string`,
  );
});

void test("a value out of range fails, naming the key, the range and the line", () => {
  assert.equal(
    refused("schema_version = 2\n").message,
    `${FILE}:1: schema_version: Expected a value between 1 and 1`,
  );
  assert.equal(
    refused('[agent]\nthinking = "max"\n').message,
    `${FILE}:2: agent.thinking: ${THINKING_EXPECTED}`,
  );
  assert.equal(
    refused('[agent]\nmodel = ""\n').message,
    `${FILE}:2: agent.model: Expected a value with a length between 1 and 256`,
  );
  assert.equal(
    refused(`[agent]\nmodel = "${"m".repeat(257)}"\n`).message,
    `${FILE}:2: agent.model: Expected a value with a length between 1 and 256`,
  );
  assert.deepEqual(refused('[runtime]\nprofile = "-no"\n').problems, [
    {
      line: 2,
      message:
        "runtime.profile: Expected a string matching the RegExp ^[A-Za-z0-9][A-Za-z0-9._-]*$",
    },
  ]);
  assert.match(
    refused(`[runtime]\nprofile = "${"p".repeat(65)}"\n`).message,
    /^\/srv\/maia\/config\.toml:2: runtime\.profile: Expected a value with a length between 1 and 64$/u,
  );
});

void test("the network, log and telemetry tables decode, and each refuses a bad value naming its key", () => {
  assert.deepEqual(
    parseMaiaConfig({
      file: FILE,
      text: [
        "[network]",
        'https_proxy = "http://proxy.example.com:3128"',
        'ca_file = "/etc/maia/ca.pem"',
        "[log]",
        'level = "debug"',
        "[telemetry]",
        "enabled = true",
      ].join("\n"),
    }),
    {
      agent: {},
      log: { level: "debug" },
      network: {
        caFile: "/etc/maia/ca.pem",
        httpsProxy: "http://proxy.example.com:3128",
      },
      runtime: { profile: "default" },
      schemaVersion: 1,
      telemetry: { enabled: true },
    },
  );
  assert.equal(
    refused('[log]\nlevel = "trace"\n').message,
    `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"`,
  );
  assert.equal(
    refused("[log]\nlevel = 3\n").message,
    `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"`,
  );
  assert.match(
    refused('[network]\nhttps_proxy = "proxy.example.com:3128"\n').message,
    /^\/srv\/maia\/config\.toml:2: network\.https_proxy: Expected a string matching the RegExp /u,
  );
  assert.equal(
    refused('[network]\nca_file = ""\n').message,
    `${FILE}:2: network.ca_file: Expected a value with a length between 1 and 4096`,
  );
  assert.equal(
    refused('[network]\nhttp_proxy = "http://p.example.com"\n').message,
    `${FILE}:2: network.http_proxy: unknown setting`,
  );
  assert.equal(
    refused('[telemetry]\nenabled = "yes"\n').message,
    `${FILE}:2: telemetry.enabled: Expected boolean`,
  );
  assert.doesNotMatch(
    refused('[network]\nhttps_proxy = "user:secret@proxy"\n').message,
    /secret/u,
    "a proxy value can carry a credential and is never quoted",
  );
});

void test("a syntax problem fails with its line", () => {
  assert.equal(
    refused("[agent]\nmodel = vendor/model\n").message,
    `${FILE}:2: agent.model: the value must be a "double-quoted string", an integer, true or false`,
  );
});

void test("every problem is reported, in line order", () => {
  assert.deepEqual(
    refused(
      [
        "[runtime]",
        "profile = 5",
        "[agent]",
        'thinking = "max"',
        "[bogus]",
        'model = "x"',
        'model = "y"',
      ].join("\n"),
    ).problems.map(({ line, message }) => [line, message]),
    [
      [2, "runtime.profile: Expected string"],
      [4, `agent.thinking: ${THINKING_EXPECTED}`],
      [5, "bogus: unknown setting"],
      [7, "bogus.model: defined twice, first on line 6"],
    ],
  );
});

void test("an error never quotes the value it refuses", () => {
  const { message } = refused('[runtime]\nprofile = "sk-private value"\n');
  assert.match(message, /runtime\.profile/u);
  assert.doesNotMatch(message, /sk-private/u);
});
