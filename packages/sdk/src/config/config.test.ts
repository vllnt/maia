import assert from "node:assert/strict";
import test from "node:test";

import { MaiaConfigError, parseMaiaConfig } from "./config.js";
import type { NodeSettings } from "./schema.js";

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

const NODE_DEFAULTS: NodeSettings = {
  autoResumeLimit: 3,
  compileCache: true,
  defaultAccountSessions: 2,
  eventRetention: "keep",
  headlessApprovals: "on",
  headroomEnabled: true,
  hostAuthority: "disabled",
  maxActiveSessions: 8,
  maxLoadPerCpu: 1,
  minDiskFreeGib: 10,
  minDiskFreePercent: 10,
  minMemoryAvailablePercent: 10,
  portRange: "41000-41999",
  turnAttachmentMaxBytes: 524_288,
  turnAttachmentTypes:
    "image/gif,image/jpeg,image/png,image/svg+xml,image/webp,text/html",
  warnMemoryAvailablePercent: 20,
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
      node: NODE_DEFAULTS,
      runtime: { profile: "work" },
      schemaVersion: 1,
      telemetry: { enabled: false },
    },
  );
  const defaults = {
    agent: {},
    log: { level: "info" },
    network: {},
    node: NODE_DEFAULTS,
    runtime: {},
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
      node: NODE_DEFAULTS,
      runtime: {},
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

void test("runtime.root takes one absolute folder, and runtime.profile is accepted and ignored", () => {
  assert.deepEqual(
    parseMaiaConfig({
      file: FILE,
      text: '[runtime]\nroot = "/srv/maia-dev2"\nprofile = "old"\n',
    }).runtime,
    { profile: "old", root: "/srv/maia-dev2" },
  );
  assert.match(
    refused('[runtime]\nroot = "relative/root"\n').message,
    /^\/srv\/maia\/config\.toml:2: runtime\.root: Expected a string matching the RegExp /u,
  );
  assert.equal(
    refused('[runtime]\nroot = ""\n').message,
    `${FILE}:2: runtime.root: Expected a value with a length between 1 and 4096`,
  );
});

void test("a syntax problem fails with its line", () => {
  assert.equal(
    refused("[agent]\nmodel = vendor/model\n").message,
    `${FILE}:2: agent.model: the value must be a "double-quoted string", a number, true or false`,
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

/** One `[node]` key, in the file's spelling, with a value the key accepts and the ones it refuses. */
const NODE_KEYS: readonly {
  readonly accepted: readonly [string, unknown];
  readonly key: string;
  readonly property: keyof NodeSettings;
  readonly refused: readonly string[];
}[] = [
  {
    accepted: ["0", 0],
    key: "auto_resume_limit",
    property: "autoResumeLimit",
    refused: ["-1", "101", "2.5", '"3"'],
  },
  {
    accepted: ["false", false],
    key: "compile_cache",
    property: "compileCache",
    refused: ['"no"', "0"],
  },
  {
    accepted: ["64", 64],
    key: "default_account_sessions",
    property: "defaultAccountSessions",
    refused: ["0", "65", "1.5", '"2"'],
  },
  {
    accepted: ['"--goto {path}:{line}"', "--goto {path}:{line}"],
    key: "editor_arguments",
    property: "editorArguments",
    refused: ['"--goto {line}"', '""', "5"],
  },
  {
    accepted: ['"my-editor"', "my-editor"],
    key: "editor_command",
    property: "editorCommand",
    refused: ['"my editor"', '"bin/edit"', '""', "5"],
  },
  {
    accepted: ['"prune"', "prune"],
    key: "event_retention",
    property: "eventRetention",
    refused: ['"delete"', '""', "true"],
  },
  {
    accepted: ['"off"', "off"],
    key: "headless_approvals",
    property: "headlessApprovals",
    refused: ['"yes"', '""', "false"],
  },
  {
    accepted: ["false", false],
    key: "headroom_enabled",
    property: "headroomEnabled",
    refused: ['"false"', "1"],
  },
  {
    accepted: ['"enabled"', "enabled"],
    key: "host_authority",
    property: "hostAuthority",
    refused: ['"on"', "true"],
  },
  {
    accepted: ["1", 1],
    key: "max_active_sessions",
    property: "maxActiveSessions",
    refused: ["0", "65", "-1", "2.5"],
  },
  {
    accepted: ["0.75", 0.75],
    key: "max_load_per_cpu",
    property: "maxLoadPerCpu",
    refused: ["-0.5", "1000.5", '"1"'],
  },
  {
    accepted: ["25", 25],
    key: "min_disk_free_gib",
    property: "minDiskFreeGib",
    refused: ["-1", "1025", "2.5", "1e30", '"10"'],
  },
  {
    accepted: ["15", 15],
    key: "min_disk_free_percent",
    property: "minDiskFreePercent",
    refused: ["-1", "100.5", '"10"'],
  },
  {
    accepted: ["20.5", 20.5],
    key: "min_memory_available_percent",
    property: "minMemoryAvailablePercent",
    refused: ["-1", "101", "true"],
  },
  {
    accepted: [
      '"https://panel.example.internal"',
      "https://panel.example.internal",
    ],
    key: "panel_origin",
    property: "panelOrigin",
    refused: [
      '"http://panel.example.internal"',
      '"panel.example.internal"',
      '"https://panel.example.internal/panel/"',
      '"https://panel.example.internal?next=1"',
      '"https://panel.example.internal/#code"',
      '"https://owner@panel.example.internal"',
      '"https://panel.example.internal:70000"',
      '"https://"',
      '""',
      "true",
    ],
  },
  {
    accepted: ['"45000-45999"', "45000-45999"],
    key: "port_range",
    property: "portRange",
    refused: [
      '"41000"',
      '"41999-41000"',
      '"1000-1999"',
      '"41000-65536"',
      "41000",
    ],
  },
  {
    accepted: ['"managed"', "managed"],
    key: "secret_store",
    property: "secretStore",
    refused: ['"keychain"', '""', "true"],
  },
  {
    accepted: ["1024", 1024],
    key: "turn_attachment_max_bytes",
    property: "turnAttachmentMaxBytes",
    refused: ["0", "524289", "1.5", '"512"'],
  },
  {
    accepted: ["image/png,text/html", "image/png,text/html"],
    key: "turn_attachment_types",
    property: "turnAttachmentTypes",
    refused: ['"image/svg"', '"image/png,application/pdf"', '" , "', '""', "5"],
  },
  {
    accepted: ["35", 35],
    key: "warn_memory_available_percent",
    property: "warnMemoryAvailablePercent",
    refused: ["-1", "100.1", '"20"'],
  },
];

void test("the node table holds the twenty keys, fifteen of them once environment variables", () => {
  assert.deepEqual(
    NODE_KEYS.map(({ key }) => key),
    [
      "auto_resume_limit",
      "compile_cache",
      "default_account_sessions",
      "editor_arguments",
      "editor_command",
      "event_retention",
      "headless_approvals",
      "headroom_enabled",
      "host_authority",
      "max_active_sessions",
      "max_load_per_cpu",
      "min_disk_free_gib",
      "min_disk_free_percent",
      "min_memory_available_percent",
      "panel_origin",
      "port_range",
      "secret_store",
      "turn_attachment_max_bytes",
      "turn_attachment_types",
      "warn_memory_available_percent",
    ],
  );
  assert.deepEqual(
    NODE_KEYS.map(({ property }) => property).toSorted(),
    [
      ...Object.keys(NODE_DEFAULTS),
      "editorArguments",
      "editorCommand",
      "panelOrigin",
      "secretStore",
    ].toSorted(),
  );
});

NODE_KEYS.forEach(({ accepted, key, property, refused: refusedValues }) => {
  void test(`node.${key} decodes its value and refuses a value out of range, naming the key and the line`, () => {
    assert.deepEqual(
      parseMaiaConfig({
        file: FILE,
        text: `[node]\n${key} = ${accepted[0].replace(/^(?!["\d.-]|true$|false$)(.*)$/u, '"$1"')}\n`,
      }).node[property],
      accepted[1],
    );
    refusedValues.forEach((value) => {
      const error = refused(`[node]\n# a comment\n${key} = ${value}\n`);
      assert.equal(error.problems.length, 1, `${key} = ${value}`);
      assert.equal(error.problems[0]?.line, 3);
      assert.match(
        error.message,
        new RegExp(`^${FILE.replaceAll(".", "\\.")}:3: node\\.${key}: `, "u"),
      );
    });
  });
});

void test("a key of the node table that is left out takes its default, and secret_store and panel_origin stay unset", () => {
  assert.deepEqual(
    parseMaiaConfig({ file: FILE, text: "[node]\n" }).node,
    NODE_DEFAULTS,
  );
  assert.deepEqual(
    parseMaiaConfig({ file: FILE, text: "[node]\nmax_active_sessions = 3\n" })
      .node,
    { ...NODE_DEFAULTS, maxActiveSessions: 3 },
  );
});

const size = (value: string) =>
  parseMaiaConfig({
    file: FILE,
    text: `[node]\nmin_disk_free_gib = ${value}\n`,
  }).node.minDiskFreeGib;

void test("the size floor of the disk is a whole number of GiB from 0 to 1024, and 0 is a value of its own", () => {
  assert.deepEqual([size("0"), size("1"), size("1024")], [0, 1, 1024]);
  ["-1", "0.5", "10.5", "1025", "9007199254740993"].forEach((value) => {
    assert.match(
      refused(`[node]\nmin_disk_free_gib = ${value}\n`).message,
      new RegExp(
        `^${FILE.replaceAll(".", "\\.")}:2: node\\.min_disk_free_gib: `,
        "u",
      ),
      value,
    );
  });
});

void test("the port range accepts the bounds and refuses a range over 4096 ports", () => {
  const range = (value: string) =>
    parseMaiaConfig({ file: FILE, text: `[node]\nport_range = "${value}"\n` })
      .node.portRange;
  assert.equal(range("1024-1024"), "1024-1024");
  assert.equal(range("61440-65535"), "61440-65535");
  assert.equal(range("41000-45095"), "41000-45095");
  assert.equal(
    refused('[node]\nport_range = "41000-45096"\n').message,
    `${FILE}:2: node.port_range: Expected a range of at most 4096 ports from 1024 to 65535`,
  );
});

void test("an unknown node key fails, and an environment variable's spelling is not a key", () => {
  assert.equal(
    refused('[node]\nMAIA_PORT_RANGE = "41000-41999"\n').message,
    `${FILE}:2: node.MAIA_PORT_RANGE: unknown setting`,
  );
  assert.equal(
    refused("[node]\nheadroom = true\n").message,
    `${FILE}:2: node.headroom: unknown setting`,
  );
});
