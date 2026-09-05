import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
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
  EXPECTED_HELP_CANDIDATE_COUNT,
  EXPECTED_HELP_FAMILY_COUNT,
  EXPECTED_HELP_IMPLEMENTED_COUNT,
  EXPECTED_HELP_USAGE_COUNT,
  EXPECTED_REGISTRY_DIGEST,
  inspectRegistryParity,
  inspectSnapshotContent,
  inspectTerminalFenceSuffixes,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_SCAN_FILE_BYTES,
  MAXIMUM_SOURCE_BYTES,
  parseCliInventory,
  parseContractMethods,
  parseHelpFamilyNames,
  parseHelpUsageRows,
  parseProtocolMethods,
  parseRegistryParityArgv,
  parseSdkOperations,
  parseTerminalFenceSuffix,
  REGISTRY_PARITY_SCHEMA_VERSION,
  serializeRegistryParityReport,
} from "./registry-parity.mjs";

const registryParityCli = join(
  repositoryRoot,
  "scripts/quality/registry-parity.mjs",
);

/** @param {(root: string) => void} run */
const withTemporary = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-registry-parity-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const currentReport = () => inspectRegistryParity({ root: repositoryRoot });

void test("locks the current public inventory from source registries", () => {
  const { findings, report } = currentReport();
  assert.deepEqual(findings, []);
  assert.equal(report.ok, true);
  assert.equal(report.winClaim, false);
  assert.equal(report.schemaVersion, REGISTRY_PARITY_SCHEMA_VERSION);
  assert.equal(report.helpUsageCount, EXPECTED_HELP_USAGE_COUNT);
  assert.equal(report.helpImplementedCount, EXPECTED_HELP_IMPLEMENTED_COUNT);
  assert.equal(report.helpCandidateCount, EXPECTED_HELP_CANDIDATE_COUNT);
  assert.equal(report.helpFamilyCount, EXPECTED_HELP_FAMILY_COUNT);
  assert.equal(report.registryDigest, EXPECTED_REGISTRY_DIGEST);
  assert.equal(report.cases.length, 101);
  ["workspace.membership.attach", "workspace.select"].forEach((method) => {
    const entry = report.cases.find((candidate) => candidate.method === method);
    assert.equal(entry?.presentation.cli, "lossless");
    assert.equal(entry?.recovery, "receipt_replay_and_revision_guard");
  });
});

void test("exposes runtime-discriminated Turn as release-disabled candidates", () => {
  const { report } = currentReport();
  const turnInterrupt = report.cases.find(
    (entry) => entry.method === "turn.interrupt",
  );
  assert.equal(report.turnOmittedFromHelp, false);
  assert.equal(report.turnInterruptPublic, true);
  assert.equal(turnInterrupt?.helpAvailability, "source_implemented_candidate");
  assert.equal(
    turnInterrupt?.classification,
    "callable_source_candidate_release_disabled",
  );
  assert.equal(turnInterrupt?.releaseStatus, "source_implemented_candidate");
  assert.equal(turnInterrupt?.helpFamily, "turn");
  assert.equal(turnInterrupt?.presentation.cli, "lossless");
  assert.equal(turnInterrupt?.sdkOperation, "interruptTurn");
  assert.equal(turnInterrupt?.kind, "mutation");
  const turnSend = report.cases.find((entry) => entry.method === "turn.send");
  const turnShow = report.cases.find((entry) => entry.method === "turn.show");
  assert.equal(turnSend?.helpAvailability, "source_implemented_candidate");
  assert.equal(turnSend?.helpFamily, "turn");
  assert.equal(turnShow?.helpAvailability, "source_implemented_candidate");
  assert.equal(turnShow?.helpFamily, "turn");
  assert.equal(turnSend?.kind, "mutation");
  assert.equal(turnShow?.kind, "read");
  assert.equal(turnInterrupt?.recovery, "outcome_unknown_receipt_replay");
  assert.equal(turnSend?.recovery, "outcome_unknown_receipt_replay");
});

void test("does not treat help implemented as AGENTS Implemented", () => {
  const { report } = currentReport();
  assert.equal(report.helpImplementedIsAgentsImplemented, false);
  assert.equal(
    report.cases
      .filter((entry) => entry.helpAvailability === "implemented")
      .every(
        (entry) =>
          entry.releaseStatus === "help_implemented_not_agents_implemented",
      ),
    true,
  );
  assert.equal(
    report.cases.some((entry) => entry.classification === "help_only"),
    true,
  );
});

void test("marks named CLI compact projectors without compacting the SDK", () => {
  const { report } = currentReport();
  assert.equal(
    report.cases.filter((entry) => entry.presentation.cli === "compact").length,
    14,
  );
  assert.equal(
    report.cases.every(
      (entry) =>
        entry.presentation.sdk === "lossless" ||
        entry.presentation.sdk === "not_exposed",
    ),
    true,
  );
});

void test("classifies mutation and recovery pairs from the static registries", () => {
  const { report } = currentReport();
  const receiptList = report.cases.find(
    (entry) => entry.method === "receipt.list",
  );
  const sessionStart = report.cases.find(
    (entry) => entry.method === "session.start",
  );
  const projectAdd = report.cases.find(
    (entry) => entry.method === "project.register",
  );
  const workspaceAttach = report.cases.find(
    (entry) => entry.method === "workspace.repository.attach",
  );
  const voiceRelay = report.cases.find(
    (entry) => entry.method === "voice.pi.relay",
  );
  assert.equal(receiptList?.presentation.cli, "compact");
  assert.equal(receiptList?.recovery, "cursor_replay");
  assert.equal(sessionStart?.kind, "mutation");
  assert.equal(sessionStart?.recovery, "outcome_unknown_receipt_replay");
  assert.equal(projectAdd?.recovery, "receipt_replay");
  assert.equal(workspaceAttach?.recovery, "receipt_replay_and_revision_guard");
  assert.equal(voiceRelay?.kind, "mutation");
  assert.equal(voiceRelay?.recovery, "outcome_unknown_receipt_replay");
});

void test("parses protocol and help family contracts without executing a node", () => {
  assert.deepEqual(
    parseProtocolMethods(
      'export const LOCAL_NODE_REQUEST_METHODS = [\n  "node.status",\n  "turn.interrupt",\n] as const;\n',
    ),
    ["node.status", "turn.interrupt"],
  );
  assert.deepEqual(
    parseContractMethods(
      'export type Payload =\n  | LocalNodeRequest<"node.status", Status>\n  | LocalNodeRequest<"turn.interrupt", Interrupt>;\n',
    ),
    ["node.status", "turn.interrupt"],
  );
  assert.deepEqual(
    parseHelpFamilyNames(
      'export const HELP_FAMILY_NAMES = [\n  "help",\n  "status",\n] as const;\n',
    ),
    ["help", "status"],
  );
});

void test("parses fenced help rows and classified inventory rows", () => {
  const help = parseHelpUsageRows(
    'const terminalFencedUsage = (prefix: string): string =>\n  `${prefix} --controller-id <id> --derived-fence`;\nconst HELP_USAGE_ROWS = [\n  {\n    availability: "implemented",\n    family: "status",\n    usage: "maia [--json] status",\n  },\n  {\n    availability: "source_implemented_candidate",\n    family: "terminal",\n    usage: terminalFencedUsage(\n      "maia [--json] terminal close <terminal-id>",\n    ),\n  },\n] as const;\n',
  );
  assert.equal(help.length, 2);
  assert.equal(help[0]?.usage, "maia [--json] status");
  assert.equal(
    help[1]?.usage,
    "maia [--json] terminal close <terminal-id> --controller-id <id> --derived-fence",
  );
  const inventory = parseCliInventory(
    'const inventoryRows = [\n  [0, "node.status", "status", "maia [--json] status"],\n  [3, "turn.interrupt", "interruptTurn"],\n  [4, "terminal.controller.renew"],\n] as const satisfies readonly InventoryRow[];\n',
  );
  assert.deepEqual(
    inventory.map((row) => row.classification),
    [
      "callable_foundation",
      "internal_test_only_source_candidate_release_disabled",
      "unavailable_protocol_only",
    ],
  );
});

void test("parses compact tuple help rows", () => {
  const tupleHelp = parseHelpUsageRows(
    'export const HELP_FAMILY_NAMES = ["status", "monitor"] as const;\nconst implemented = "implemented";\nconst candidate = "source_implemented_candidate";\nconst usagePrefix = "maia [--json] ";\nconst option = " [--option <value>]";\nconst HELP_USAGE_ROWS = [\n  [implemented, 0, "status"],\n  [candidate, 1, `monitor${option}`],\n] as const;\n',
  );
  assert.deepEqual(tupleHelp, [
    {
      availability: "implemented",
      family: "status",
      usage: "maia [--json] status",
    },
    {
      availability: "source_implemented_candidate",
      family: "monitor",
      usage: "maia [--json] monitor [--option <value>]",
    },
  ]);
});

void test("parses SDK LocalNodeClient operation names", () => {
  assert.deepEqual(
    parseSdkOperations(
      "export type LocalNodeClient = {\n  readonly status: (\n    options: LocalNodeRequestOptions,\n  ) => Promise<LocalNodeStatusResult>;\n  readonly interruptTurn: (\n    parameters: TurnInterruptParameters,\n    options: LocalNodeRequestOptions,\n  ) => Promise<TurnInterruptResult>;\n};\n",
    ),
    ["status", "interruptTurn"],
  );
});

void test("detects a stale 42-row help snapshot and a live @maia/ identifier", () => {
  const stale = inspectSnapshotContent(
    "apps/cli/src/command-line/help.test.ts",
    'void test("keeps exactly 42 canonical usage rows", () => {\n  assert.equal(HELP_USAGE.length, 42);\n});\n',
  );
  assert.equal(stale.length >= 2, true);
  assert.equal(
    stale.some((finding) => finding.includes("stale 42-row help snapshot")),
    true,
  );
  const live = inspectSnapshotContent(
    "packages/sdk/package.json",
    `${JSON.stringify({ name: "@maia/sdk" })}\n`,
  );
  assert.deepEqual(live, [
    "packages/sdk/package.json: live @maia/ identifier is forbidden",
  ]);
});

void test("does not treat denial prose, @maiaos, or inventory size 42 as drift", () => {
  assert.deepEqual(
    inspectSnapshotContent(
      "services/README.md",
      "There are no `@maia/*` compatibility aliases or shims.\nThere is no `@maia/`\ncompat alias.\n",
    ),
    [],
  );
  assert.deepEqual(
    inspectSnapshotContent(
      "packages/sdk/package.json",
      `${JSON.stringify({ name: "@maiaos/sdk" })}\n`,
    ),
    [],
  );
  assert.deepEqual(
    inspectSnapshotContent(
      "apps/cli/src/command-line/help.test.ts",
      "assert.equal(inventoryByUsage.size, 42);\n",
    ),
    [],
  );
});

void test("fail-closes when required registry sources are missing", () => {
  withTemporary((root) => {
    mkdirSync(join(root, "apps"), { recursive: true });
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.equal(report.winClaim, false);
    assert.equal(
      findings.some((finding) => finding.includes("required registry source")),
      true,
    );
  });
});

void test("minimal agent output stays bounded and never claims a win", () => {
  const { report } = currentReport();
  const encoded = serializeRegistryParityReport(report, false);
  assert.equal(encoded.includes('"winClaim":false'), true);
  assert.equal(encoded.includes('"cases"'), false);
  assert.equal(Buffer.byteLength(encoded, "utf8") <= 64 * 1024, true);
  const inventory = serializeRegistryParityReport(report, true);
  assert.equal(inventory.includes('"cases"'), true);
  assert.equal(Buffer.byteLength(inventory, "utf8") <= 256 * 1024, true);
});

void test("does not write fixture files that look like a live node or help-row addition", () => {
  withTemporary((root) => {
    writeFileSync(join(root, "README.md"), "# fixture\n");
    const { report } = inspectRegistryParity({ root });
    assert.equal(report.winClaim, false);
    assert.equal(report.ok, false);
  });
});

void test("does not treat commented-out protocol methods as live", () => {
  assert.deepEqual(
    parseProtocolMethods(
      'export const LOCAL_NODE_REQUEST_METHODS = [\n  "node.status",\n  // "turn.interrupt",\n  /* "turn.send", */\n  "receipt.list", // "turn.show"\n] as const;\n',
    ),
    ["node.status", "receipt.list"],
  );
});

void test("derives the terminal fence suffix from the help source", () => {
  assert.equal(
    parseTerminalFenceSuffix(
      'const derived = " --derived-fence";\nconst terminalFencedUsage = (prefix: string): string =>\n  `${prefix}${derived}`;\n',
    ),
    " --derived-fence",
  );
  assert.equal(
    parseTerminalFenceSuffix("export const HELP_USAGE = [];\n"),
    false,
  );
  assert.deepEqual(
    parseHelpUsageRows(
      'const HELP_USAGE_ROWS = [\n  {\n    availability: "implemented",\n    family: "terminal",\n    usage: terminalFencedUsage("maia [--json] terminal close <terminal-id>"),\n  },\n] as const;\n',
    ),
    [],
  );
  assert.deepEqual(
    inspectTerminalFenceSuffixes(
      "const terminalFencedUsage = (prefix: string): string => `${prefix} --alpha`;\n",
      "const terminalFencedUsage = (prefix: string): string => `${prefix} --beta`;\n",
    ),
    ["terminal fence suffix drifted between help and inventory"],
  );
});

void test("fail-closes extra, unknown, and oversized argv", () => {
  assert.deepEqual(parseRegistryParityArgv([]), { includeCases: false });
  assert.deepEqual(parseRegistryParityArgv(["--inventory"]), {
    includeCases: true,
  });
  assert.equal(parseRegistryParityArgv(["--help"]), false);
  assert.equal(parseRegistryParityArgv(["--inventory", "--extra"]), false);
  assert.equal(
    parseRegistryParityArgv([`--${"x".repeat(MAXIMUM_FLAG_BYTES)}`]),
    false,
  );
  const extra = spawnSync(
    process.execPath,
    [registryParityCli, "--inventory", "--extra"],
    { encoding: "utf8" },
  );
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /Usage: registry-parity\.mjs \[--inventory\]/u);
});

void test("fail-closes when a required registry source is a symlink", () => {
  withTemporary((root) => {
    const directory = join(root, "packages/protocol/src/local-node");
    mkdirSync(directory, { recursive: true });
    const target = join(root, "methods-target.ts");
    writeFileSync(
      target,
      "export const LOCAL_NODE_REQUEST_METHODS = [] as const;\n",
    );
    symlinkSync(target, join(directory, "methods.ts"));
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.equal(report.winClaim, false);
    assert.equal(
      findings.some((finding) =>
        finding.includes("packages/protocol/src/local-node/methods.ts"),
      ),
      true,
    );
  });
});

void test("fail-closes when a required registry source exceeds the byte bound", () => {
  withTemporary((root) => {
    const directory = join(root, "packages/protocol/src/local-node");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "methods.ts"),
      `${"x".repeat(MAXIMUM_SOURCE_BYTES + 1)}\n`,
    );
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.equal(report.winClaim, false);
    assert.equal(
      findings.some((finding) =>
        finding.includes("required registry source is missing or oversized"),
      ),
      true,
    );
  });
});

void test("fail-closes when a scanned file exceeds the per-file bound", () => {
  withTemporary((root) => {
    mkdirSync(join(root, "apps"), { recursive: true });
    writeFileSync(
      join(root, "apps", "hidden-drift.md"),
      `${"x".repeat(MAXIMUM_SCAN_FILE_BYTES + 8)}\nHELP_USAGE.length === 42\n@maia/sdk\n`,
    );
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.equal(report.winClaim, false);
    assert.equal(
      findings.some(
        (finding) =>
          finding.includes("apps/hidden-drift.md") &&
          finding.includes("exceeds the per-file bound"),
      ),
      true,
    );
  });
});

void test("inspects oversized area READMEs instead of skipping them", () => {
  withTemporary((root) => {
    mkdirSync(join(root, "apps"), { recursive: true });
    writeFileSync(
      join(root, "apps", "README.md"),
      `${"x".repeat(MAXIMUM_SCAN_FILE_BYTES + 8)}\nHELP_USAGE.length === 42\n@maia/sdk\n`,
    );
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.equal(
      findings.some((finding) =>
        finding.includes("stale 42-row help snapshot"),
      ),
      true,
    );
    assert.equal(
      findings.some(
        (finding) =>
          finding.includes("apps/README.md") &&
          finding.includes("exceeds the per-file bound"),
      ),
      false,
    );
  });
});
