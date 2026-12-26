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

import { repositoryRoot } from "../../dev/environment.mjs";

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
import { listTreeSourcePaths } from "./registry-parity.mjs";

const fixtureRoot = hps0FixtureRoot(repositoryRoot);
const registrySource = listTreeSourcePaths(repositoryRoot)
  .map((path) => readFileSync(join(repositoryRoot, path), "utf8"))
  .join("\n");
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

void test("every maia-worker MCP tool belongs to the worker role", () => {
  const markdown = readFileSync(
    join(repositoryRoot, WORKER_SKILL, "SKILL.md"),
    "utf8",
  );
  const roleSource = readFileSync(
    join(repositoryRoot, "packages/protocol/src/session-guard/contract.ts"),
    "utf8",
  );
  const worker =
    /const workerOperations = \[([\s\S]*?)\] as const/u.exec(roleSource)?.[1] ??
    "";
  const allowed = [...worker.matchAll(/"([a-z.]+)"/gu)].map((match) =>
    match[1]?.replaceAll(".", "_"),
  );
  const tools = [...markdown.matchAll(/^- `([a-z_]+)`/gmu)].map(
    (match) => match[1],
  );
  assert.deepEqual(tools.toSorted(), allowed.toSorted());
  assert.deepEqual(extractSkillCommands(markdown), []);
  assert.ok(Buffer.byteLength(markdown) <= 4096, "maia-worker exceeds 4 KiB");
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

/**
 * Every Node command that names a Skill: the sync between Nodes. HPS0 writes no
 * Skill to a host folder (destinations/catalog.json), so another command, an
 * install for example, fails here until this contract allows it.
 */
const SKILL_COMMANDS = [
  "skills sync apply",
  "skills sync rollback",
  "skills sync show",
];

void test("command claims are honest against the node-operation registry", () => {
  assert.ok(inventory.implemented.has("status"));
  assert.deepEqual(
    [...inventory.implemented, ...inventory.candidates]
      .filter((route) => route.includes("skill"))
      .toSorted(),
    SKILL_COMMANDS,
  );
  assert.equal(inventory.implemented.has("runtime probe codex"), false);
  assert.ok(inventory.candidates.has("run create"));
  assert.ok(inventory.candidates.has("context show"));
  assert.equal(inventory.implemented.has("run create"), false);
  ["maia-cli", "maia-orchestration"].forEach((bundle) => {
    const lock = inspectRegistryLock(readJson(`${bundle}/registry-lock.json`));
    assert.deepEqual(lock.findings, [], bundle);
  });
});

const ABSENT_HELP_FRAGMENTS = [
  "observer",
  "controller renew",
  "restart",
  "delete",
  "--fields",
];
const HELP_PROCESS_MAX_BUFFER_BYTES = 256 * 1024;

/** @typedef {{ availability?: string; usage?: string }} HelpUsageRow */
/** @typedef {{ availability?: string; children?: HelpNode[]; forms?: HelpUsageRow[]; usage?: string }} HelpNode */

/** @param {unknown} availability */
const isClosedHelpAvailability = (availability) =>
  availability === "implemented" ||
  availability === "source_implemented_candidate";

/**
 * Every usage the built CLI's `maia help --json` tree describes.
 * @param {string} cli
 * @returns {{ registryDigest: unknown; rows: HelpUsageRow[] }}
 */
const readBuiltTree = (cli) => {
  const spawned = spawnSync(process.execPath, [cli, "help", "--json"], {
    encoding: "utf8",
    maxBuffer: HELP_PROCESS_MAX_BUFFER_BYTES,
    timeout: 15_000,
  });
  assert.equal(spawned.status, 0);
  assert.equal(spawned.stderr, "");
  const parsed =
    /** @type {{ result?: { commands?: HelpNode[]; registryDigest?: unknown } }} */ (
      JSON.parse(spawned.stdout)
    );
  /** @param {HelpNode} node @returns {HelpUsageRow[]} */
  const visit = (node) => [
    ...(node.usage === undefined ? [] : [node]),
    ...(node.forms ?? []),
    ...(node.children ?? []).flatMap(visit),
  ];
  const rows = (parsed.result?.commands ?? []).flatMap(visit);
  rows.forEach((row) => {
    assert.equal(isClosedHelpAvailability(row.availability), true);
    assert.equal(typeof row.usage, "string");
  });
  return { registryDigest: parsed.result?.registryDigest, rows };
};

/**
 * @param {ReadonlyArray<HelpUsageRow>} rows
 * @param {ReadonlyArray<string>} claims
 */
const assertClaimsInTree = (rows, claims) => {
  claims.forEach((claim) => {
    assert.ok(
      rows.some((row) => String(row.usage).startsWith(`maia ${claim}`)),
      claim,
    );
  });
};

/** @param {{ registryDigest: unknown; rows: HelpUsageRow[] }} tree */
const assertTreeOmitsAbsentSurfaces = (tree) => {
  assert.match(String(tree.registryDigest), /^sha256:[0-9a-f]{64}$/u);
  const usages = tree.rows.map((row) => String(row.usage));
  const skillCommands = ["agent skill digest", ...SKILL_COMMANDS];
  assert.equal(new Set(usages).size, usages.length);
  assert.deepEqual(
    usages
      .filter((usage) => usage.includes("skill"))
      .map(
        (usage) =>
          skillCommands.find((command) =>
            usage.startsWith(`maia ${command} `),
          ) ?? usage,
      )
      .toSorted(),
    skillCommands,
  );
  ABSENT_HELP_FRAGMENTS.forEach((fragment) => {
    assert.equal(
      usages.some((usage) => usage.includes(fragment)),
      false,
      fragment,
    );
  });
};

void test("the built help tree covers claimed verbs when the CLI exists", (context) => {
  const cli = join(repositoryRoot, "apps/cli/dist/bin/maia.mjs");
  if (!existsSync(cli)) {
    // The Metrics job of CI builds the CLI and runs this file again.
    context.skip("apps/cli/dist/bin/maia.mjs is not built");
    return;
  }
  const tree = readBuiltTree(cli);
  assertTreeOmitsAbsentSurfaces(tree);
  const cliClaims = /** @type {Record<string, unknown>} */ (
    readJson("maia-cli/registry-lock.json").commandClaims
  );
  assertClaimsInTree(
    tree.rows,
    /** @type {string[]} */ (cliClaims.implemented),
  );
  const runClaims = /** @type {string[]} */ (
    /** @type {Record<string, unknown>} */ (
      readJson("maia-orchestration/registry-lock.json").commandClaims
    ).sourceCandidatesReleaseDisabled
  );
  assertClaimsInTree(tree.rows, runClaims);
  const runRows = tree.rows.filter((row) =>
    runClaims.some((claim) => String(row.usage).startsWith(`maia ${claim}`)),
  );
  assert.ok(runRows.length > 0);
  assert.equal(
    runRows.every((row) => row.availability === "source_implemented_candidate"),
    true,
  );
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
