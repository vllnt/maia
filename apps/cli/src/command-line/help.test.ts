import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { CliIo } from "../index.js";
import { runTestCli } from "../testing/cli.js";
import {
  CLI_NODE_OPERATION_INVENTORY,
  CLI_NODE_OPERATION_USAGE,
  CLI_NODE_STREAM_INVENTORY,
} from "../testing/node-operation-registry.js";

import {
  AGENT_HELP_USAGE,
  createHelpFamily,
  createHelpIndex,
  createHelpRegistryDigest,
  createHelpResult,
  HELP_FAMILY_NAMES,
  HELP_USAGE,
  helpUsageAvailability,
  LOGIN_HELP_USAGE,
  MCP_HELP_USAGE,
  parseHelpFamily,
  RECOVERY_HELP_USAGE,
} from "./help.js";
import { CliArgumentError } from "./input/index.js";

const CLI_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.mjs", import.meta.url),
);
const PROCESS_MAX_BUFFER_BYTES = 65_536;
const PROCESS_TIMEOUT_MS = 5000;
// S11: the import family grows the index to 2,751 bytes; S14's node family
// to 2,868; setup to 2,991; S4b's approvals family to 3,134.
const HELP_INDEX_BUDGET_BYTES = 3200;
const HELP_FAMILY_BUDGET_BYTES = 2048;
// S5: `--base`, `session diff` and `session archive` grow the session page
// to 3,494 bytes after S18 added `--role`.
// S11: session adopt, adopt-confirm and history grow the session page to
// 3,999 bytes; S12b `session attach` grows it to 4,161. S44's task options,
// `session list --all`, `--state`, `--attention` and `session start --wait`
// grow it to 4,337.
const HELP_SESSION_FAMILY_BUDGET_BYTES = 4352;
const HELP_EXECUTION_FAMILY_BUDGET_BYTES = 4096;
// S19: the Run ledger's six usages grow the run page from 2,540 to 3,662 bytes.
const HELP_RUN_FAMILY_BUDGET_BYTES = 3712;
const HELP_TERMINAL_FAMILY_BUDGET_BYTES = 3584;
const HELP_ERROR_BUDGET_BYTES = 768;
const STABLE_REGISTRY_DIGEST =
  "sha256:ac6c8a744e1e93741abe513394f9d6e2b7e40e18d5d48542699b40e0f1fcc09f";
const ABSENT_HELP_FRAGMENTS = [
  "observer",
  "controller renew",
  "restart",
  "delete",
  "--agent",
  "--fields",
] as const;

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr(text) {
      stderr.push(text);
    },
    stdout(text) {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const encodedSuccess = (result: unknown): string =>
  `${JSON.stringify({ ok: true, result })}\n`;

const familyBudget = (family: string): number => {
  if (family === "execution") return HELP_EXECUTION_FAMILY_BUDGET_BYTES;
  if (family === "run") return HELP_RUN_FAMILY_BUDGET_BYTES;
  if (family === "session") return HELP_SESSION_FAMILY_BUDGET_BYTES;
  if (family === "terminal") return HELP_TERMINAL_FAMILY_BUDGET_BYTES;
  return HELP_FAMILY_BUDGET_BYTES;
};

void test("keeps the canonical usage rows in HELP_USAGE order", () => {
  assert.equal(HELP_USAGE.length, 165);
  assert.deepEqual(HELP_USAGE, [
    ...AGENT_HELP_USAGE,
    ...CLI_NODE_OPERATION_USAGE,
    "maia [--json] version",
    ...RECOVERY_HELP_USAGE,
    ...MCP_HELP_USAGE,
    ...LOGIN_HELP_USAGE,
  ]);
  assert.equal(new Set(HELP_USAGE).size, HELP_USAGE.length);
});

void test("classifies every usage from the executable node-operation registry", () => {
  const inventoryByUsage = new Map(
    CLI_NODE_OPERATION_INVENTORY.flatMap((entry) =>
      "usage" in entry
        ? [
            [entry.usage, entry.classification] as const,
            ...entry.additionalUsages.map(
              (usage, index) =>
                [
                  usage,
                  entry.additionalUsageClassifications[index] ??
                    entry.classification,
                ] as const,
            ),
          ]
        : [],
    ),
  );
  const streamByUsage = new Map<string, string>(
    CLI_NODE_STREAM_INVENTORY.map(
      (entry) => [entry.usage, entry.classification] as const,
    ),
  );

  assert.equal(inventoryByUsage.size + streamByUsage.size, 155);
  assert.deepEqual(
    HELP_USAGE.map((usage) => helpUsageAvailability(usage)),
    HELP_USAGE.map((usage) => {
      if (
        usage === "maia [--json] version" ||
        (AGENT_HELP_USAGE as readonly string[]).includes(usage) ||
        (RECOVERY_HELP_USAGE as readonly string[]).includes(usage)
      ) {
        return "implemented";
      }
      if ((MCP_HELP_USAGE as readonly string[]).includes(usage))
        return "source_implemented_candidate";
      if ((LOGIN_HELP_USAGE as readonly string[]).includes(usage))
        return "source_implemented_candidate";
      const classification =
        inventoryByUsage.get(usage) ?? streamByUsage.get(usage);
      assert.ok(
        classification === "callable_foundation" ||
          classification === "callable_source_candidate_release_disabled",
      );
      return classification === "callable_foundation"
        ? "implemented"
        : "source_implemented_candidate";
    }),
  );
});

void test("omits observer, controller renew, and other unavailable surfaces", () => {
  const catalog = `${HELP_USAGE.join("\n")}\n${JSON.stringify(createHelpIndex("0.0.0"))}`;
  assert.deepEqual(
    ABSENT_HELP_FRAGMENTS.filter((fragment) =>
      fragment === "--agent"
        ? /--agent(?=[\s\]"\\]|$)/u.test(catalog)
        : catalog.includes(fragment),
    ),
    [],
  );
  assert.equal(
    CLI_NODE_OPERATION_INVENTORY.some(
      (entry) =>
        ("usage" in entry && entry.usage.includes("turn ")) ||
        entry.method.startsWith("turn."),
    ),
    true,
  );
});

void test("keeps the registry digest stable for the canonical usage order", () => {
  assert.equal(createHelpRegistryDigest(), STABLE_REGISTRY_DIGEST);
  assert.equal(createHelpRegistryDigest(HELP_USAGE), STABLE_REGISTRY_DIGEST);
  assert.notEqual(
    createHelpRegistryDigest([...HELP_USAGE].toReversed()),
    STABLE_REGISTRY_DIGEST,
  );
});

void test("projects a classified JSON index without a usage dump", () => {
  const result = createHelpIndex("0.0.0");
  const encoded = encodedSuccess(result);
  assert.equal(Object.hasOwn(result, "usage"), false);
  assert.equal(result.registryDigest, STABLE_REGISTRY_DIGEST);
  assert.deepEqual(
    result.commands.map((command) => command.name),
    [...HELP_FAMILY_NAMES],
  );
  assert.equal(
    result.commands.reduce(
      (total, command) =>
        total + command.implementedUsageCount + command.candidateUsageCount,
      0,
    ),
    165,
  );
  assert.equal(
    result.commands.find((command) => command.name === "agent")
      ?.implementedUsageCount,
    4,
  );
  assert.equal(
    result.commands.find((command) => command.name === "session")
      ?.implementedUsageCount,
    5,
  );
  assert.equal(
    result.commands.find((command) => command.name === "session")
      ?.candidateUsageCount,
    18,
  );
  assert.equal(
    result.commands.find((command) => command.name === "turn")
      ?.candidateUsageCount,
    4,
  );
  assert.equal(
    result.commands.find((command) => command.name === "port")
      ?.candidateUsageCount,
    4,
  );
  assert.equal(
    Buffer.byteLength(encoded, "utf8") <= HELP_INDEX_BUDGET_BYTES,
    true,
  );
});

void test("pages every allowlisted family and unions back to all usages", () => {
  const pages = HELP_FAMILY_NAMES.map((family) => {
    const result = createHelpFamily("0.0.0", family);
    assert.equal(result.family, family);
    assert.equal(
      Buffer.byteLength(encodedSuccess(result), "utf8") <= familyBudget(family),
      true,
    );
    return result;
  });
  const union = pages.flatMap((result) => result.usage.map((row) => row.usage));
  const helpPage = pages.find((result) => result.family === "help");
  const sessionPage = pages.find((result) => result.family === "session");
  const turnPage = pages.find((result) => result.family === "turn");
  assert.deepEqual(helpPage?.usage, []);
  assert.equal(
    sessionPage?.usage.find((row) => row.usage.includes("session start"))
      ?.availability,
    "source_implemented_candidate",
  );
  assert.equal(
    sessionPage?.usage.find((row) => row.usage.includes("session show"))
      ?.availability,
    "implemented",
  );
  assert.deepEqual(
    turnPage?.usage.map((row) => row.availability),
    [
      "source_implemented_candidate",
      "source_implemented_candidate",
      "source_implemented_candidate",
      "source_implemented_candidate",
    ],
  );
  assert.equal(union.length, HELP_USAGE.length);
  assert.deepEqual(union.toSorted(), [...HELP_USAGE].toSorted());
});

void test("accepts zero or one allowlisted family and rejects everything else", () => {
  assert.equal(parseHelpFamily([]), undefined);
  assert.equal(parseHelpFamily(["status"]), "status");
  assert.equal(parseHelpFamily(["turn"]), "turn");
  assert.throws(
    () => parseHelpFamily(["status", "project"]),
    (error: unknown) =>
      error instanceof CliArgumentError &&
      error.message === "Help accepts at most one command family.",
  );
  assert.throws(
    () => parseHelpFamily(["x".repeat(128)]),
    (error: unknown) =>
      error instanceof CliArgumentError &&
      !error.message.includes("x".repeat(16)),
  );
});

void test("runCli JSON help is the classified index and family pages", async () => {
  const indexCapture = createIo();
  const familyCapture = createIo();
  const unknownCapture = createIo();
  const extraCapture = createIo();

  assert.equal(
    await runTestCli(["help", "--json"], "0.0.0", indexCapture.io),
    0,
  );
  assert.deepEqual(JSON.parse(indexCapture.stdout.join("")), {
    ok: true,
    result: createHelpIndex("0.0.0"),
  });
  assert.equal(
    "usage" in JSON.parse(indexCapture.stdout.join("")).result,
    false,
  );
  assert.equal(
    Buffer.byteLength(indexCapture.stdout.join(""), "utf8") <=
      HELP_INDEX_BUDGET_BYTES,
    true,
  );

  assert.equal(
    await runTestCli(["help", "session", "--json"], "0.0.0", familyCapture.io),
    0,
  );
  assert.deepEqual(JSON.parse(familyCapture.stdout.join("")), {
    ok: true,
    result: createHelpFamily("0.0.0", "session"),
  });

  assert.equal(
    await runTestCli(["help", "turn", "--json"], "0.0.0", unknownCapture.io),
    0,
  );
  assert.deepEqual(JSON.parse(unknownCapture.stdout.join("")), {
    ok: true,
    result: createHelpFamily("0.0.0", "turn"),
  });
  assert.equal(
    Buffer.byteLength(unknownCapture.stdout.join(""), "utf8") <=
      HELP_ERROR_BUDGET_BYTES,
    true,
  );

  assert.equal(
    await runTestCli(
      ["help", "status", "project", "--json"],
      "0.0.0",
      extraCapture.io,
    ),
    64,
  );
  assert.equal(
    JSON.parse(extraCapture.stderr.join("")).error.message,
    "Help accepts at most one command family.",
  );
});

void test("keeps human help exhaustive and prints family usage without dumping the index", async () => {
  const indexCapture = createIo();
  const familyCapture = createIo();

  assert.equal(await runTestCli(["help"], "0.0.0", indexCapture.io), 0);
  const humanIndex = indexCapture.stdout.join("");
  assert.deepEqual(
    HELP_USAGE.filter((usage) => !humanIndex.includes(usage)),
    [],
  );
  assert.match(humanIndex, /Show command index/u);

  assert.equal(
    await runTestCli(["help", "status"], "0.0.0", familyCapture.io),
    0,
  );
  assert.match(
    familyCapture.stdout.join(""),
    /maia \[--json\] \[--profile <name>\] status/u,
  );
  assert.doesNotMatch(familyCapture.stdout.join(""), /session create/u);
});

void test("createHelpResult selects index or family from tokens", () => {
  assert.deepEqual(createHelpResult("1.2.3", []), createHelpIndex("1.2.3"));
  assert.deepEqual(
    createHelpResult("1.2.3", ["project"]),
    createHelpFamily("1.2.3", "project"),
  );
});

void test("built CLI help index and family union stay exhaustive", () => {
  const index = spawnSync(process.execPath, [CLI_BIN_PATH, "help", "--json"], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_BUFFER_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });
  assert.equal(index.error, undefined);
  assert.equal(index.status, 0);
  assert.equal(index.stderr, "");
  const indexOutput = JSON.parse(index.stdout) as {
    readonly result: {
      readonly commands: readonly { readonly name: string }[];
      readonly registryDigest: string;
      readonly usage?: unknown;
    };
  };
  assert.equal(indexOutput.result.usage, undefined);
  assert.equal(indexOutput.result.registryDigest, STABLE_REGISTRY_DIGEST);
  assert.equal(
    Buffer.byteLength(index.stdout, "utf8") <= HELP_INDEX_BUDGET_BYTES,
    true,
  );

  const union = HELP_FAMILY_NAMES.flatMap((family) => {
    const page = spawnSync(
      process.execPath,
      [CLI_BIN_PATH, "help", family, "--json"],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(page.error, undefined);
    assert.equal(page.status, 0);
    const parsed = JSON.parse(page.stdout) as {
      readonly result: {
        readonly usage: readonly { readonly usage: string }[];
      };
    };
    assert.equal(
      Buffer.byteLength(page.stdout, "utf8") <= familyBudget(family),
      true,
    );
    return parsed.result.usage.map((row) => row.usage);
  });
  assert.equal(union.length, HELP_USAGE.length);
  assert.deepEqual(union.toSorted(), [...HELP_USAGE].toSorted());
});

void test("help registry availability matches the executable operation inventory", () => {
  assert.deepEqual(HELP_USAGE, [
    ...AGENT_HELP_USAGE,
    ...CLI_NODE_OPERATION_USAGE,
    "maia [--json] version",
    ...RECOVERY_HELP_USAGE,
    ...MCP_HELP_USAGE,
    ...LOGIN_HELP_USAGE,
  ]);
  const rows = CLI_NODE_OPERATION_INVENTORY.flatMap((entry) =>
    "usage" in entry
      ? [
          { classification: entry.classification, usage: entry.usage },
          ...entry.additionalUsages.map((usage, index) => ({
            classification:
              entry.additionalUsageClassifications[index] ??
              entry.classification,
            usage,
          })),
        ]
      : [],
  );
  const callable = [...rows, ...CLI_NODE_STREAM_INVENTORY];
  assert.deepEqual(
    callable.map((entry) => helpUsageAvailability(entry.usage)),
    callable.map((entry) =>
      entry.classification === "callable_foundation"
        ? "implemented"
        : "source_implemented_candidate",
    ),
  );
  assert.equal(helpUsageAvailability("maia [--json] version"), "implemented");
});
