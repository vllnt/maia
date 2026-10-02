import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  extractSkillCommands,
  findPlannedExecutables,
  hps0FixtureRoot,
  inspectDestinationCatalog,
  inspectRegistryLock,
  inspectSkillBundle,
  isPlainObject,
  parseRegistryInventory,
  parseSkillFrontmatter,
} from "./hps0-skill-bundle-contract.mjs";

const fixtureRoot = hps0FixtureRoot(repositoryRoot);
const registrySource = readFileSync(
  join(repositoryRoot, "apps/cli/src/testing/node-operation-registry.ts"),
  "utf8",
);
const inventory = parseRegistryInventory(registrySource);

/**
 * @param {string} relativePath
 * @returns {Record<string, unknown>}
 */
const readJson = (relativePath) => {
  const value = /** @type {unknown} */ (
    JSON.parse(readFileSync(join(fixtureRoot, relativePath), "utf8"))
  );
  if (!isPlainObject(value)) {
    throw new TypeError("fixture JSON must be an object");
  }
  return value;
};

/** @param {(root: string) => void} run */
const withTemporary = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-hps0-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("golden maia-cli and maia-orchestration bundles satisfy HPS0", () => {
  ["maia-cli", "maia-orchestration"].forEach((bundle) => {
    const result = inspectSkillBundle(join(fixtureRoot, bundle), inventory);
    assert.deepEqual(result.findings, [], bundle);
  });
});

void test("the shipped Claude Code plugin Skill claims only registered commands", () => {
  const result = inspectSkillBundle(
    join(repositoryRoot, "plugins/maia/skills/maia-orchestration"),
    inventory,
  );
  assert.deepEqual(result.findings, []);
});

const WORKER_SKILL = "plugins/maia/worker-skills/maia-worker";

void test("the maia-worker Skill claims only registered commands", () => {
  const result = inspectSkillBundle(
    join(repositoryRoot, WORKER_SKILL),
    inventory,
  );
  assert.deepEqual(result.findings, []);
});

/** @param {string} line */
const usageWords = (line) =>
  line
    .replace(/^maia \[--json\] \[--profile <name>\] /u, "")
    .split(/\s+/u)
    .filter((token) => /^[a-z][a-z0-9-]*$/u.test(token));

void test("every maia-worker command and option exists in the CLI usage", () => {
  const markdown = readFileSync(
    join(repositoryRoot, WORKER_SKILL, "SKILL.md"),
    "utf8",
  );
  const usages = [...registrySource.matchAll(/"(maia \[--json\][^"]+)"/gu)].map(
    (match) => match[1] ?? "",
  );
  const commands = [...markdown.matchAll(/`maia --json ([^`]+)`/gu)].map(
    (match) => (match[1] ?? "").replaceAll(/\s+/gu, " "),
  );
  assert.ok(commands.length >= 7);
  commands.forEach((command) => {
    const words = usageWords(command);
    const usage = usages.find((line) => {
      const declared = usageWords(line);
      return words.every((word, index) => declared[index] === word);
    });
    assert.ok(usage, `no CLI usage for: maia ${command}`);
    const options = command.match(/--[a-z][a-z-]*/gu) ?? [];
    options.forEach((option) => {
      assert.ok(
        usage.includes(option),
        `${option} is not an option of: ${usage}`,
      );
    });
  });
  assert.ok(Buffer.byteLength(markdown) <= 1536, "maia-worker exceeds 1.5 KiB");
});

/** @param {string} relativePath @returns {unknown} */
const readRepositoryJson = (relativePath) =>
  JSON.parse(readFileSync(join(repositoryRoot, relativePath), "utf8"));

/**
 * Claude Code and Codex (0.160 and later) both install the plugin from this
 * marketplace: Codex reads `.claude-plugin/marketplace.json` and the plugin's
 * `.mcp.json` in the `mcpServers` form, so one package serves both brains.
 */
const MARKETPLACE = {
  metadata: {
    description:
      "Maia plugins that let Claude Code and Codex coordinate Maia Node Sessions.",
  },
  name: "maiaos",
  owner: { name: "Maia" },
  plugins: [
    {
      description:
        "Coordinate Maia Node Sessions (Codex CLI and Claude Code workers) from Claude Code or Codex through the maia MCP tools and CLI.",
      name: "maia",
      source: "./plugins/maia",
    },
  ],
};

void test("the maia plugin installs in Claude Code and Codex with the maia mcp server", () => {
  assert.deepEqual(
    readRepositoryJson(".claude-plugin/marketplace.json"),
    MARKETPLACE,
  );
  const manifest = readRepositoryJson(
    "plugins/maia/.claude-plugin/plugin.json",
  );
  assert.ok(isPlainObject(manifest));
  assert.equal(manifest.name, "maia");
  assert.deepEqual(readRepositoryJson("plugins/maia/.mcp.json"), {
    mcpServers: { maia: { args: ["mcp"], command: "maia" } },
  });
  assert.ok(
    existsSync(
      join(repositoryRoot, "plugins/maia/skills/maia-orchestration/SKILL.md"),
    ),
  );
});

void test("SKILL.md frontmatter allows only name and description", () => {
  const cli = readFileSync(join(fixtureRoot, "maia-cli/SKILL.md"), "utf8");
  const parsed = parseSkillFrontmatter(cli);
  assert.deepEqual(parsed.findings, []);
  assert.equal(parsed.fields?.name, "maia-cli");
  assert.match(parsed.fields?.description ?? "", /public Maia CLI/u);
  const extra = parseSkillFrontmatter(
    "---\nname: maia-cli\ndescription: enough text\nschemaVersion: maia.skill/v1\n---\n",
  );
  assert.match(extra.findings.join("\n"), /only name and description/u);
});

void test("command claims are honest against the node-operation registry", () => {
  assert.ok(inventory.implemented.has("status"));
  assert.equal(inventory.implemented.has("runtime probe codex"), false);
  assert.ok(inventory.candidates.has("run create"));
  assert.ok(inventory.candidates.has("context show"));
  assert.equal(inventory.implemented.has("run create"), false);
  ["maia-cli", "maia-orchestration"].forEach((bundle) => {
    const lock = inspectRegistryLock(readJson(`${bundle}/registry-lock.json`));
    assert.deepEqual(lock.findings, [], bundle);
  });
});

// S11: the import family grows the index to 2,751 bytes.
// S14: the node family grows the index to 2,868 bytes.
// Setup: the setup family grows the index to 2,991 bytes.
// S4b: the approvals family grows the index to 3,134 bytes.
const HELP_INDEX_BUDGET_BYTES = 3200;
const HELP_FAMILY_BUDGET_BYTES = 2048;
const HELP_EXECUTION_FAMILY_BUDGET_BYTES = 4096;
// S19: the Run ledger's six usages grow the run page to 3,662 bytes.
const HELP_RUN_FAMILY_BUDGET_BYTES = 3712;
// S18 `--role` and S5 coding Sessions grow the session page to 3,494 bytes.
// S11: session adopt, adopt-confirm and history grow the session page to
// 3,999 bytes; S12b `session attach` grows it to 4,161.
// S44's task options, `session list --all`, `--state`, `--attention` and
// `session start --wait` grow the session page to 4,338 bytes.
const HELP_SESSION_FAMILY_BUDGET_BYTES = 4352;
const HELP_TERMINAL_FAMILY_BUDGET_BYTES = 3584;
const CANONICAL_HELP_USAGE_COUNT = 165;
const HELP_FAMILY_NAMES = [
  "context",
  "execution",
  "help",
  "project",
  "receipt",
  "run",
  "session",
  "status",
  "terminal",
  "version",
  "workspace",
  "monitor",
  "turn",
  "agent",
  "provider",
  "recovery",
  "container",
  "interaction",
  "presentation",
  "connection",
  "integration",
  "mcp",
  "login",
  "port",
  "hold",
  "import",
  "node",
  "setup",
  "approvals",
];
const ABSENT_HELP_FRAGMENTS = [
  "observer",
  "controller renew",
  "restart",
  "delete",
  "--agent",
  "--fields",
];

/** @typedef {{ availability?: string; usage?: string }} HelpUsageRow */

/** @param {string} family */
const helpFamilyBudget = (family) => {
  if (family === "execution") return HELP_EXECUTION_FAMILY_BUDGET_BYTES;
  if (family === "run") return HELP_RUN_FAMILY_BUDGET_BYTES;
  if (family === "session") return HELP_SESSION_FAMILY_BUDGET_BYTES;
  if (family === "terminal") return HELP_TERMINAL_FAMILY_BUDGET_BYTES;
  return HELP_FAMILY_BUDGET_BYTES;
};

/** @param {unknown} availability */
const isClosedHelpAvailability = (availability) =>
  availability === "implemented" ||
  availability === "source_implemented_candidate";

/**
 * @param {string} cli
 * @param {ReadonlyArray<string>} tokens
 */
const spawnMaiaHelpJson = (cli, tokens) => {
  const spawned = spawnSync(process.execPath, [cli, ...tokens], {
    encoding: "utf8",
    timeout: 15_000,
  });
  const label = tokens[1] ?? "index";
  assert.equal(spawned.status, 0, label);
  assert.equal(spawned.stderr, "", label);
  const parsed = /** @type {{ result?: unknown }} */ (
    JSON.parse(spawned.stdout)
  );
  assert.equal(isPlainObject(parsed.result), true, label);
  return {
    bytes: Buffer.byteLength(spawned.stdout, "utf8"),
    json: spawned.stdout,
    result: /** @type {Record<string, unknown>} */ (parsed.result),
  };
};

/**
 * @param {string} cli
 * @param {string} family
 */
const readFamilyUsageRows = (cli, family) => {
  const page = spawnMaiaHelpJson(cli, ["help", family, "--json"]);
  assert.ok(page.bytes <= helpFamilyBudget(family), family);
  assert.equal(page.result.family, family, family);
  assert.equal(page.json.includes("skill"), false, family);
  /** @type {HelpUsageRow[]} */
  const rows = [];
  const incoming = Array.isArray(page.result.usage) ? page.result.usage : [];
  incoming.forEach((row) => {
    assert.equal(isPlainObject(row), true, family);
    const usageRow = /** @type {HelpUsageRow} */ (row);
    assert.equal(isClosedHelpAvailability(usageRow.availability), true, family);
    assert.equal(typeof usageRow.usage, "string", family);
    rows.push(usageRow);
  });
  return rows;
};

/**
 * @param {string} cli
 * @param {string} family
 * @param {ReadonlyArray<string>} claims
 */
const assertClaimsOnFamilyPage = (cli, family, claims) => {
  const rows = readFamilyUsageRows(cli, family);
  claims.forEach((claim) => {
    assert.ok(
      rows.some((row) => String(row.usage).includes(` ${claim}`)),
      claim,
    );
  });
  return rows;
};

/** @param {{ bytes: number; json: string; result: Record<string, unknown> }} index */
const assertClassifiedHelpIndex = (index) => {
  assert.equal(index.result.usage, undefined);
  assert.ok(index.bytes <= HELP_INDEX_BUDGET_BYTES);
  assert.match(String(index.result.registryDigest), /^sha256:[0-9a-f]{64}$/u);
  const commands = Array.isArray(index.result.commands)
    ? index.result.commands
    : [];
  assert.deepEqual(
    commands.map((command) =>
      isPlainObject(command) ? command.name : undefined,
    ),
    HELP_FAMILY_NAMES,
  );
  assert.equal(index.json.includes("skill"), false);
};

/** @param {string} cli */
const assertFamilyPageUnion = (cli) => {
  const union = HELP_FAMILY_NAMES.flatMap((family) =>
    readFamilyUsageRows(cli, family).map((row) => String(row.usage)),
  );
  assert.equal(union.length, CANONICAL_HELP_USAGE_COUNT);
  assert.equal(new Set(union).size, CANONICAL_HELP_USAGE_COUNT);
  ABSENT_HELP_FRAGMENTS.forEach((fragment) => {
    assert.equal(
      union.some((usage) =>
        fragment === "--agent"
          ? /--agent(?=[\s\]"\\]|$)/u.test(usage)
          : usage.includes(fragment),
      ),
      false,
      fragment,
    );
  });
};

/** @param {string} cli */
const assertGoldenClaimsOnFamilyPages = (cli) => {
  const cliClaims = /** @type {Record<string, unknown>} */ (
    readJson("maia-cli/registry-lock.json").commandClaims
  );
  /** @type {string[]} */ (cliClaims.implemented).forEach((claim) => {
    assertClaimsOnFamilyPage(cli, claim.split(" ")[0] ?? "", [claim]);
  });
  const runClaims = /** @type {string[]} */ (
    /** @type {Record<string, unknown>} */ (
      readJson("maia-orchestration/registry-lock.json").commandClaims
    ).sourceCandidatesReleaseDisabled
  );
  const runRows = assertClaimsOnFamilyPage(cli, "run", runClaims);
  assert.ok(runRows.length > 0);
  assert.equal(
    runRows.every((row) => row.availability === "source_implemented_candidate"),
    true,
  );
};

void test("built classified help index and family pages cover claimed verbs when the CLI exists", () => {
  const cli = join(repositoryRoot, "apps/cli/dist/bin/maia.mjs");
  if (!existsSync(cli)) return;
  assertClassifiedHelpIndex(spawnMaiaHelpJson(cli, ["help", "--json"]));
  assertFamilyPageUnion(cli);
  assertGoldenClaimsOnFamilyPages(cli);
});

void test("core SKILL.md does not teach planned verbs and only uses claimed commands", () => {
  ["maia-cli", "maia-orchestration"].forEach((bundle) => {
    const markdown = readFileSync(
      join(fixtureRoot, bundle, "SKILL.md"),
      "utf8",
    );
    assert.deepEqual(findPlannedExecutables(markdown), []);
    assert.ok(extractSkillCommands(markdown).length > 0);
    assert.ok(Buffer.byteLength(markdown, "utf8") <= 64 * 1024);
    const lines = markdown.split(/\r?\n/u).length;
    assert.ok(lines < 500);
  });
});

void test("destination catalog disables device scope and hard-codes no host path", () => {
  const result = inspectDestinationCatalog(
    readJson("destinations/catalog.json"),
  );
  assert.deepEqual(result.findings, []);
  const catalog = readJson("destinations/catalog.json");
  const destinations = /** @type {Record<string, unknown>[]} */ (
    catalog.destinations
  );
  assert.ok(destinations.length <= 16);
  destinations.forEach((destination) => {
    assert.equal(destination.followSymlinks, false);
    assert.equal(destination.writes, "none_in_hps0");
    if (destination.scope === "device") {
      assert.equal(destination.enabled, false);
    }
  });
});

void test("negative extra-key lock, planned-as-implemented Skill, and enabled device fail closed", () => {
  const extra = inspectRegistryLock(readJson("negative/extra-key.json"));
  assert.match(extra.findings.join("\n"), /extra or missing keys/u);
  const planned = readFileSync(
    join(fixtureRoot, "negative/claims-planned-as-implemented.md"),
    "utf8",
  );
  assert.ok(findPlannedExecutables(planned).length >= 2);
  const device = inspectDestinationCatalog(
    readJson("negative/device-enabled.json"),
  );
  assert.match(device.findings.join("\n"), /device scope is enabled/u);
});

void test("symlink leaf and empty scripts/capabilities are fail-closed", () => {
  const escaped = inspectSkillBundle(
    join(fixtureRoot, "negative/symlink-escape"),
    inventory,
  );
  assert.match(escaped.findings.join("\n"), /symlink leaf/u);
  const emptyScripts = inspectRegistryLock({
    ...readJson("maia-cli/registry-lock.json"),
    scripts: ["install.sh"],
  });
  assert.match(emptyScripts.findings.join("\n"), /scripts must be empty/u);
  const emptyCaps = inspectRegistryLock({
    ...readJson("maia-cli/registry-lock.json"),
    requestedCapabilities: ["fs.write"],
  });
  assert.match(
    emptyCaps.findings.join("\n"),
    /requestedCapabilities must be empty/u,
  );
});

void test("SKILL.md over 64 KiB fails closed", () => {
  withTemporary((root) => {
    const oversized = "x".repeat(64 * 1024 + 1);
    writeFileSync(
      join(root, "SKILL.md"),
      `---\nname: maia-cli\ndescription: enough text here\n---\n${oversized}`,
    );
    writeFileSync(
      join(root, "registry-lock.json"),
      JSON.stringify(readJson("maia-cli/registry-lock.json")),
    );
    const result = inspectSkillBundle(root, inventory);
    assert.match(result.findings.join("\n"), /64 KiB bound/u);
  });
});

void test("bundle over 32 files fails closed", () => {
  withTemporary((root) => {
    mkdirSync(join(root, "pad"), { recursive: true });
    writeFileSync(
      join(root, "SKILL.md"),
      "---\nname: maia-cli\ndescription: enough text here\n---\nUse `maia --json status`.\n",
    );
    writeFileSync(
      join(root, "registry-lock.json"),
      JSON.stringify(readJson("maia-cli/registry-lock.json")),
    );
    Array.from({ length: 33 }, (_, index) => {
      writeFileSync(join(root, "pad", `file-${String(index)}.txt`), "n");
    });
    const result = inspectSkillBundle(root, inventory);
    assert.match(result.findings.join("\n"), /32-file bound/u);
  });
});

void test("product Skill path and host writes stay absent", () => {
  assert.equal(
    existsSync(join(repositoryRoot, "plugins/maia-core-skills")),
    false,
  );
  assert.equal(existsSync(join(fixtureRoot, "maia-cli/scripts")), false);
  assert.equal(existsSync(join(fixtureRoot, "maia-cli/README.md")), false);
  assert.equal(
    existsSync(join(fixtureRoot, "maia-cli/agents/openai.yaml")),
    false,
  );
});

void test("temp symlink escape is rejected without following the target", () => {
  withTemporary((root) => {
    writeFileSync(
      join(root, "SKILL.md"),
      "---\nname: maia-cli\ndescription: enough text here\n---\nUse `maia --json status`.\n",
    );
    writeFileSync(
      join(root, "registry-lock.json"),
      JSON.stringify(readJson("maia-cli/registry-lock.json")),
    );
    symlinkSync(join(repositoryRoot, "AGENTS.md"), join(root, "outside"));
    const result = inspectSkillBundle(root, inventory);
    assert.match(result.findings.join("\n"), /symlink leaf/u);
  });
});
