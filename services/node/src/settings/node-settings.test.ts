import {
  DEPRECATED_VARIABLES,
  DEPRECATED_VARIABLES_CANARY_LINE,
  type NodeSettings,
  parseMaiaConfig,
} from "@maiaos/agent/config";
import { MAX_PORT_LEASE_PORT, MIN_PORT_LEASE_PORT } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parsePortLeaseRange } from "../port-lease/index.js";

import {
  aliasHonored,
  CurrentNodeSettings,
  defaultNodeSettings,
  resolveNodeSettings,
} from "./node-settings.js";
import { withProcessSettings } from "./settings.js";
import { scriptedProcess } from "./testing/scripted-process.js";

const FILE = "/srv/maia/config.toml";
const canary = (sequence: number) =>
  `${DEPRECATED_VARIABLES_CANARY_LINE}-canary.${String(sequence)}`;
const recorded = (variable: string) =>
  DEPRECATED_VARIABLES.find((entry) => entry.variable === variable)
    ?.lastCanary ?? 0;
const lastCanaries = DEPRECATED_VARIABLES.map(({ lastCanary }) => lastCanary);
// Every alias reads on this build, and none reads on the one after the newest.
const LAST_HONORED = canary(Math.min(...lastCanaries));
const FIRST_IGNORED = canary(Math.max(...lastCanaries) + 1);

/**
 * One moved key: how the file spells it, a value of the file that differs from
 * the default, the variable that was its alias, a text of that variable that
 * differs from the file's value, and the texts the alias must refuse.
 */
type Moved = {
  readonly alias: readonly [text: string, value: unknown];
  readonly file: readonly [line: string, value: unknown];
  readonly key: keyof NodeSettings;
  readonly refused: readonly string[];
  readonly variable: string;
};

const MOVED: readonly Moved[] = [
  {
    alias: ["5", 5],
    file: ["auto_resume_limit = 0", 0],
    key: "autoResumeLimit",
    refused: ["-1", "101", "2.5", "many"],
    variable: "MAIA_NODE_AUTO_RESUME_LIMIT",
  },
  {
    alias: ["7", 7],
    file: ["default_account_sessions = 5", 5],
    key: "defaultAccountSessions",
    refused: ["0", "65", "2.5", "x"],
    variable: "MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS",
  },
  {
    alias: ["on", "on"],
    file: ['headless_approvals = "off"', "off"],
    key: "headlessApprovals",
    refused: [],
    variable: "MAIA_NODE_HEADLESS_APPROVALS",
  },
  {
    alias: ["true", true],
    file: ["headroom_enabled = false", false],
    key: "headroomEnabled",
    refused: ["bad", "2"],
    variable: "MAIA_NODE_HEADROOM_ENABLED",
  },
  {
    alias: ["disabled", "disabled"],
    file: ['host_authority = "enabled"', "enabled"],
    key: "hostAuthority",
    refused: [],
    variable: "MAIA_HOST_AUTHORITY",
  },
  {
    alias: ["9", 9],
    file: ["max_active_sessions = 3", 3],
    key: "maxActiveSessions",
    refused: ["0", "65", "2.5", "x"],
    variable: "MAIA_NODE_MAX_ACTIVE_SESSIONS",
  },
  {
    alias: ["0.75", 0.75],
    file: ["max_load_per_cpu = 0.5", 0.5],
    key: "maxLoadPerCpu",
    refused: ["-1", "1000.5", "NaN", "Infinity", "x"],
    variable: "MAIA_NODE_MAX_LOAD_PER_CPU",
  },
  {
    alias: ["25", 25],
    file: ["min_disk_free_percent = 15", 15],
    key: "minDiskFreePercent",
    refused: ["-1", "100.5", "x"],
    variable: "MAIA_NODE_MIN_DISK_FREE_PERCENT",
  },
  {
    alias: ["25", 25],
    file: ["min_memory_available_percent = 15", 15],
    key: "minMemoryAvailablePercent",
    refused: ["-1", "101", "x"],
    variable: "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
  },
  {
    alias: ["43000-43099", "43000-43099"],
    file: ['port_range = "42000-42099"', "42000-42099"],
    key: "portRange",
    refused: ["43000", "43099-43000", "80-90", "43000-65536"],
    variable: "MAIA_PORT_RANGE",
  },
  {
    alias: ["local", "local"],
    file: ['secret_store = "managed"', "managed"],
    key: "secretStore",
    refused: ["keychain"],
    variable: "MAIA_SECRET_STORE",
  },
  {
    alias: ["2048", 2048],
    file: ["turn_attachment_max_bytes = 1024", 1024],
    key: "turnAttachmentMaxBytes",
    refused: ["0", "524289", "1.5", "x"],
    variable: "MAIA_NODE_TURN_ATTACHMENT_MAX_BYTES",
  },
  {
    alias: ["image/png,image/gif", "image/png,image/gif"],
    file: ['turn_attachment_types = "image/webp"', "image/webp"],
    key: "turnAttachmentTypes",
    refused: ["image/svg+xml", "image/png,application/pdf", " , "],
    variable: "MAIA_NODE_TURN_ATTACHMENT_TYPES",
  },
  {
    alias: ["35", 35],
    file: ["warn_memory_available_percent = 30", 30],
    key: "warnMemoryAvailablePercent",
    refused: ["-1", "100.5", "x"],
    variable: "MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT",
  },
];

const fileKey = (key: string) =>
  key.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

const withFile = (moved: Moved): NodeSettings => ({
  ...defaultNodeSettings,
  [moved.key]: moved.file[1],
});

const resolve = (
  version: string,
  environment: Readonly<Record<string, string>>,
  file: NodeSettings = defaultNodeSettings,
) => Effect.runPromise(resolveNodeSettings({ environment, file, version }));

/** Runs `maia-node serve` under a config.toml and reports the settings the command saw. */
const start = async (version: string, config = "") => {
  const reported: string[] = [];
  const seen: NodeSettings[] = [];
  const code = await Effect.runPromise(
    withProcessSettings(
      ["serve"],
      (message) => {
        reported.push(message);
      },
      version,
    )(
      Effect.gen(function* () {
        seen.push(yield* CurrentNodeSettings);
        return 0;
      }),
    ).pipe(
      Effect.provide(
        scriptedProcess({
          environment: { ["MAIA_HOME"]: "/srv/maia" },
          files: { [FILE]: config },
        }),
      ),
    ),
  );
  return { code, reported, seen };
};

/** The real environment has none of the deprecated variables in these tests, whatever the shell sets. */
const cleanEnvironment = () => {
  DEPRECATED_VARIABLES.forEach(({ variable }) => {
    // A map with no entry gives the `undefined` that unsets a variable.
    vi.stubEnv(variable, new Map<string, string>().get(variable));
  });
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the deprecated variables", () => {
  it("are the fourteen the Node reads, each with one test case below", () => {
    expect(MOVED.map(({ variable }) => variable).toSorted()).toEqual(
      DEPRECATED_VARIABLES.map(({ variable }) => variable).toSorted(),
    );
    expect(MOVED.map(({ key }) => key).toSorted()).toEqual(
      DEPRECATED_VARIABLES.map(({ key }) => key).toSorted(),
    );
    expect(DEPRECATED_VARIABLES).toHaveLength(14);
  });

  it("each record a last canary, a whole number after the first", () => {
    DEPRECATED_VARIABLES.forEach(({ lastCanary, variable }) => {
      expect(Number.isSafeInteger(lastCanary), variable).toBe(true);
      expect(lastCanary, variable).toBeGreaterThan(1);
    });
  });
});

const honored = (version: string) => aliasHonored(version, 5);

describe("an alias that records the last canary 5", () => {
  it("is read by a source build and by the canaries of the line up to and including 5", () => {
    expect([honored("0.0.0"), honored(canary(1)), honored(canary(5))]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("is ignored by every other version", () => {
    expect([
      honored(canary(6)),
      honored(canary(7)),
      honored(canary(500)),
      honored("0.1.0"),
      honored("0.2.0-canary.1"),
      honored("0.1.0-nightly.20261101.1"),
      honored("0.1.0-canary.01"),
      honored("0.1.0-canary.5x"),
      honored(""),
    ]).toEqual([false, false, false, false, false, false, false, false, false]);
  });
});

describe.each(MOVED)("$variable and node.$key", (moved) => {
  const { alias, file, key, refused, variable } = moved;
  const name = `node.${fileKey(key)}`;
  // A build reads each alias up to its own last canary and ignores it after.
  const lastHonored = canary(recorded(variable));
  const firstIgnored = canary(recorded(variable) + 1);

  it(`reads ${name} from config.toml into the settings the command sees`, async () => {
    cleanEnvironment();
    const outcome = await start(firstIgnored, `[node]\n${file[0]}\n`);
    expect(outcome).toEqual({
      code: 0,
      reported: [],
      seen: [{ ...defaultNodeSettings, [key]: file[1] }],
    });
  });

  it("is honored with exactly one warning, and wins over the file", async () => {
    const resolved = await resolve(
      lastHonored,
      { [variable]: alias[0] },
      withFile(moved),
    );
    expect(resolved.settings).toEqual({
      ...defaultNodeSettings,
      [key]: alias[1],
    });
    expect(resolved.warnings).toHaveLength(1);
    expect(resolved.warnings[0]).toContain(variable);
    expect(resolved.warnings[0]).toContain(name);
  });

  it("reaches the command and the report of a Node started on its last canary", async () => {
    cleanEnvironment();
    vi.stubEnv(variable, alias[0]);
    const outcome = await start(lastHonored, `[node]\n${file[0]}\n`);
    expect(outcome.code).toBe(0);
    expect(outcome.seen).toEqual([{ ...defaultNodeSettings, [key]: alias[1] }]);
    expect(outcome.reported).toHaveLength(1);
    expect(outcome.reported[0]).toMatch(
      new RegExp(`^${variable} is deprecated`, "u"),
    );
    expect(outcome.reported[0]?.endsWith("\n")).toBe(true);
  });

  it("warns nothing when it is not set, and keeps the file's value", async () => {
    const resolved = await resolve(lastHonored, {}, withFile(moved));
    expect(resolved).toEqual({ settings: withFile(moved), warnings: [] });
  });

  it("is ignored from the canary after its last, with no warning, whatever its value", async () => {
    const ignored = await Promise.all(
      [alias[0], ...refused].map((text) =>
        resolve(firstIgnored, { [variable]: text }, withFile(moved)),
      ),
    );
    ignored.forEach((resolved) => {
      expect(resolved).toEqual({ settings: withFile(moved), warnings: [] });
    });
  });

  it("is ignored by the Node started on the canary after its last", async () => {
    cleanEnvironment();
    vi.stubEnv(variable, alias[0]);
    const outcome = await start(firstIgnored, `[node]\n${file[0]}\n`);
    expect(outcome).toEqual({
      code: 0,
      reported: [],
      seen: [withFile(moved)],
    });
  });

  it.each(refused)(
    "refuses the value %j, naming the variable and never the value",
    async (text) => {
      const failure = await Effect.runPromise(
        Effect.flip(
          resolveNodeSettings({
            environment: { [variable]: text },
            file: defaultNodeSettings,
            version: lastHonored,
          }),
        ),
      );
      expect(failure.code).toBe("configuration_invalid");
      expect(failure.message.startsWith(variable)).toBe(true);
      if (text.length > 4) expect(failure.message).not.toContain(text);
    },
  );
});

describe("node.min_disk_free_gib, a key the settings file alone sets", () => {
  it("reads the key from config.toml, and no variable changes it", async () => {
    cleanEnvironment();
    vi.stubEnv("MAIA_NODE_MIN_DISK_FREE_GIB", "25");
    const outcome = await start(
      LAST_HONORED,
      "[node]\nmin_disk_free_gib = 0\n",
    );
    expect(outcome).toEqual({
      code: 0,
      reported: [],
      seen: [{ ...defaultNodeSettings, minDiskFreeGib: 0 }],
    });
  });

  it("stops at start on a size that is not a whole number, naming the key and the line", async () => {
    cleanEnvironment();
    const outcome = await start(
      LAST_HONORED,
      "[node]\nmin_disk_free_gib = 2.5\n",
    );
    expect(outcome.code).toBe(70);
    expect(outcome.seen).toEqual([]);
    expect(outcome.reported[0]).toMatch(
      new RegExp(`^${FILE}:2: node\\.min_disk_free_gib: `, "u"),
    );
  });
});

describe("a Node started with a value its alias refuses", () => {
  it("stops at start with exit code 70, naming the variable", async () => {
    cleanEnvironment();
    vi.stubEnv("MAIA_NODE_MAX_ACTIVE_SESSIONS", "99");
    const outcome = await start(LAST_HONORED);
    expect(outcome.code).toBe(70);
    expect(outcome.seen).toEqual([]);
    expect(outcome.reported).toHaveLength(1);
    expect(outcome.reported[0]).toMatch(/^MAIA_NODE_MAX_ACTIVE_SESSIONS: /u);
    expect(outcome.reported[0]).not.toContain("99");
  });

  it("stops at start on an invalid key of the file, naming the key and the line", async () => {
    cleanEnvironment();
    const outcome = await start(
      FIRST_IGNORED,
      '[node]\nport_range = "41000"\n',
    );
    expect(outcome.code).toBe(70);
    expect(outcome.reported[0]).toMatch(
      new RegExp(`^${FILE}:2: node\\.port_range: `, "u"),
    );
  });
});

describe("several deprecated variables at once", () => {
  it("warn once each, in the order of the table, and each one wins", async () => {
    const resolved = await resolve(LAST_HONORED, {
      ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: "9",
      ["MAIA_PORT_RANGE"]: "43000-43099",
      ["MAIA_SECRET_STORE"]: "managed",
    });
    expect(resolved.settings).toEqual({
      ...defaultNodeSettings,
      maxActiveSessions: 9,
      portRange: "43000-43099",
      secretStore: "managed",
    });
    expect(resolved.warnings.map((warning) => warning.split(" ")[0])).toEqual([
      "MAIA_NODE_MAX_ACTIVE_SESSIONS",
      "MAIA_PORT_RANGE",
      "MAIA_SECRET_STORE",
    ]);
  });

  it("are not read from a variable that is set to nothing, except the two switches", async () => {
    const resolved = await resolve(LAST_HONORED, {
      ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: "",
      ["MAIA_PORT_RANGE"]: "",
      ["MAIA_SECRET_STORE"]: "",
    });
    expect(resolved).toEqual({ settings: defaultNodeSettings, warnings: [] });
  });
});

const switches = async (variable: string, texts: readonly string[]) =>
  Promise.all(
    texts.map(async (text) => {
      const { settings } = await resolve(LAST_HONORED, { [variable]: text });
      return settings;
    }),
  );

describe("the two switches fail closed", () => {
  it("turn headless approvals on only for the exact word on", async () => {
    const settings = await switches("MAIA_NODE_HEADLESS_APPROVALS", [
      "on",
      "",
      " on",
      "ON",
      "off",
      "maybe",
      "true",
      "0",
    ]);
    expect(settings.map(({ headlessApprovals }) => headlessApprovals)).toEqual([
      "on",
      "off",
      "off",
      "off",
      "off",
      "off",
      "off",
      "off",
    ]);
    const unset = await resolve(LAST_HONORED, {});
    expect(unset.settings.headlessApprovals).toBe("on");
  });

  it("turn host authority on only for the exact word enabled", async () => {
    const settings = await switches("MAIA_HOST_AUTHORITY", [
      "enabled",
      "",
      "true",
      "ENABLED",
      "on",
      "disabled",
    ]);
    expect(settings.map(({ hostAuthority }) => hostAuthority)).toEqual([
      "enabled",
      "disabled",
      "disabled",
      "disabled",
      "disabled",
      "disabled",
    ]);
  });
});

const range = (value: string) => {
  try {
    return parseMaiaConfig({
      file: FILE,
      text: `[node]\nport_range = "${value}"\n`,
    }).node.portRange;
  } catch {
    return;
  }
};

describe("node.port_range", () => {
  it("accepts the ranges the port lease policy accepts, and refuses the others", () => {
    const first = MIN_PORT_LEASE_PORT;
    const last = MAX_PORT_LEASE_PORT;
    const candidates = [
      `${String(first)}-${String(first)}`,
      `${String(first - 1)}-${String(first + 10)}`,
      `${String(first)}-${String(first + 4094)}`,
      `${String(first)}-${String(first + 4095)}`,
      `${String(first)}-${String(first + 4096)}`,
      `${String(last - 4095)}-${String(last)}`,
      `${String(last - 10)}-${String(last + 1)}`,
      `${String(first + 10)}-${String(first + 5)}`,
      "41000-41999",
      "41000",
      "abc-def",
      "041000-41999",
    ];
    expect(
      candidates.map((candidate) => [
        candidate,
        range(candidate) !== undefined,
      ]),
    ).toEqual(
      candidates.map((candidate) => [
        candidate,
        parsePortLeaseRange(candidate) !== undefined,
      ]),
    );
  });
});
