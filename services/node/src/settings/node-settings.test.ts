import { type NodeSettings, parseMaiaConfig } from "@maiaos/agent/config";
import { MAX_PORT_LEASE_PORT, MIN_PORT_LEASE_PORT } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parsePortLeaseRange } from "../port-lease/index.js";

import { CurrentNodeSettings, defaultNodeSettings } from "./node-settings.js";
import { withProcessSettings } from "./settings.js";
import { scriptedProcess } from "./testing/scripted-process.js";

const FILE = "/srv/maia/config.toml";

/** One `[node]` key: its line in the file, with a value that differs from the default. */
type Keyed = readonly [line: string, key: keyof NodeSettings, value: unknown];

const KEYS: readonly Keyed[] = [
  ["auto_resume_limit = 0", "autoResumeLimit", 0],
  ["default_account_sessions = 5", "defaultAccountSessions", 5],
  ['headless_approvals = "off"', "headlessApprovals", "off"],
  ["headroom_enabled = false", "headroomEnabled", false],
  ['host_authority = "enabled"', "hostAuthority", "enabled"],
  ["max_active_sessions = 3", "maxActiveSessions", 3],
  ["max_load_per_cpu = 0.5", "maxLoadPerCpu", 0.5],
  ["min_disk_free_gib = 0", "minDiskFreeGib", 0],
  ["min_disk_free_percent = 15", "minDiskFreePercent", 15],
  ["min_memory_available_percent = 15", "minMemoryAvailablePercent", 15],
  ['port_range = "42000-42099"', "portRange", "42000-42099"],
  ['secret_store = "managed"', "secretStore", "managed"],
  ["turn_attachment_max_bytes = 1024", "turnAttachmentMaxBytes", 1024],
  ['turn_attachment_types = "image/webp"', "turnAttachmentTypes", "image/webp"],
  ["warn_memory_available_percent = 30", "warnMemoryAvailablePercent", 30],
];

/**
 * The environment variables that set `[node]` keys up to 0.1.0-canary.65
 * (CFG-1b). A later build reads none of them.
 */
const REMOVED_VARIABLES: Readonly<Record<string, string>> = {
  ["MAIA_HOST_AUTHORITY"]: "enabled",
  ["MAIA_NODE_AUTO_RESUME_LIMIT"]: "5",
  ["MAIA_NODE_COMPILE_CACHE"]: "0",
  ["MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS"]: "7",
  ["MAIA_NODE_HEADLESS_APPROVALS"]: "off",
  ["MAIA_NODE_HEADROOM_ENABLED"]: "false",
  ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: "bogus",
  ["MAIA_NODE_MAX_LOAD_PER_CPU"]: "0.25",
  ["MAIA_NODE_MIN_DISK_FREE_PERCENT"]: "20",
  ["MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT"]: "20",
  ["MAIA_NODE_TURN_ATTACHMENT_MAX_BYTES"]: "2048",
  ["MAIA_NODE_TURN_ATTACHMENT_TYPES"]: "image/png",
  ["MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT"]: "40",
  ["MAIA_PORT_RANGE"]: "43000-43099",
  ["MAIA_SECRET_STORE"]: "managed",
};

/** Runs `maia-node serve` under a config.toml and reports the settings the command saw. */
const start = async (config = "") => {
  const reported: string[] = [];
  const seen: NodeSettings[] = [];
  const code = await Effect.runPromise(
    withProcessSettings({ informational: false }, (message) => {
      reported.push(message);
    })(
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

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the [node] settings", () => {
  it.each(KEYS)(
    "read %s from config.toml into the settings the command sees",
    async (line, key, value) => {
      expect(await start(`[node]\n${line}\n`)).toEqual({
        code: 0,
        reported: [],
        seen: [{ ...defaultNodeSettings, [key]: value }],
      });
    },
  );

  it("ignore the environment variables that set them before, whatever their value", async () => {
    Object.entries(REMOVED_VARIABLES).forEach(([variable, text]) => {
      vi.stubEnv(variable, text);
    });
    expect(await start()).toEqual({
      code: 0,
      reported: [],
      seen: [defaultNodeSettings],
    });
  });

  it("stop at start on a size that is not a whole number, naming the key and the line", async () => {
    const outcome = await start("[node]\nmin_disk_free_gib = 2.5\n");
    expect(outcome.code).toBe(70);
    expect(outcome.seen).toEqual([]);
    expect(outcome.reported[0]).toMatch(
      new RegExp(`^${FILE}:2: node\\.min_disk_free_gib: `, "u"),
    );
  });

  it("stop at start on an invalid key of the file, naming the key and the line", async () => {
    const outcome = await start('[node]\nport_range = "41000"\n');
    expect(outcome.code).toBe(70);
    expect(outcome.reported[0]).toMatch(
      new RegExp(`^${FILE}:2: node\\.port_range: `, "u"),
    );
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
