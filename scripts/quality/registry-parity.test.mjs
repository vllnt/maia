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
  parseDesktopConfirmationExemptions,
  parseDesktopReviewedMethods,
  parseFeatureOperations,
  parseHelpFamilyNames,
  parseHelpUsageRows,
  parseNodeFeatureHandlers,
  parseProtocolMethods,
  parseRegistryParityArgv,
  parseSdkFeatureBindings,
  parseSdkOperations,
  parseTerminalFenceSuffix,
  parseVoiceToolBindings,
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
  assert.equal(report.cases.length, 186);
});

// The old 107 count missed project.context.{list,record,show} and session.spawn
// in 0183124. Accepted containers add six; confirmed Project metadata adds
// four; advisory port leases add four; gateway Connections add two; Project
// guards add three; worker approvals add three, approval.respond with one
// case per command (approve, deny, answer).
const OPERATIONS_SINCE_107 = [
  "connection.gateway.create",
  "connection.models.list",
  "project.context.list",
  "project.context.record",
  "project.context.show",
  "session.spawn",
  "container.create.confirm",
  "container.create.preview",
  "container.list",
  "container.rename.confirm",
  "container.rename.preview",
  "container.show",
  "project.create.confirm",
  "project.create.preview",
  "project.rename.confirm",
  "project.rename.preview",
  "port.lease.acquire",
  "port.lease.list",
  "port.lease.release",
  "port.lease.renew",
  "project.guard.confirm",
  "project.guard.preview",
  "project.guard.show",
  "approval.list",
  "approval.show",
];

void test("accounts for every operation added since the stale 107 count", () => {
  const { report } = currentReport();
  assert.equal(
    report.cases.filter((entry) => entry.method === "approval.respond").length,
    3,
  );
  OPERATIONS_SINCE_107.forEach((method) => {
    assert.equal(
      report.cases.filter((entry) => entry.method === method).length,
      1,
    );
  });
});

void test("preserves workspace and voice inventory policies", () => {
  const { report } = currentReport();
  ["workspace.membership.attach", "workspace.select"].forEach((method) => {
    const entry = report.cases.find((candidate) => candidate.method === method);
    assert.equal(entry?.presentation.cli, "lossless");
    assert.equal(entry?.recovery, "receipt_replay_and_revision_guard");
  });
  [
    ["voice.managed-turn.confirm", "confirmVoiceManagedTurn"],
    ["voice.managed-turn.preview", "previewVoiceManagedTurn"],
    ["voice.orchestrator.context.show", "showVoiceOrchestratorContext"],
    ["voice.orchestrator.tool.call", "callVoiceOrchestratorTool"],
  ].forEach(([method, sdkOperation]) => {
    const entry = report.cases.find((candidate) => candidate.method === method);
    assert.equal(
      entry?.classification,
      "internal_test_only_source_candidate_release_disabled",
    );
    assert.equal(entry?.presentation.cli, "not_in_cli");
    assert.equal(entry?.sdkOperation, sdkOperation);
  });
});

void test("includes both human grant SDK bindings as release-disabled candidates", () => {
  const { findings, report } = currentReport();
  [
    ["session.agent-permission.confirm", "confirmAgentPermission"],
    ["session.agent-permission.preview", "previewAgentPermission"],
  ].forEach(([method, sdkOperation]) => {
    const entry = report.cases.find((candidate) => candidate.method === method);
    assert.equal(entry?.sdkOperation, sdkOperation);
    assert.equal(
      entry?.classification,
      "callable_source_candidate_release_disabled",
    );
    assert.equal(
      findings.some((finding) =>
        finding.includes(
          `SDK LocalNodeClient is missing ${sdkOperation ?? ""}`,
        ),
      ),
      false,
    );
  });
});

void test("includes composed presentation and interaction SDK operations", () => {
  const { findings, report } = currentReport();
  [
    ["presentation.session-list.show", "showSessionList"],
    ["presentation.project-list.show", "showProjectList"],
    ["interaction.list", "listInteractions"],
    ["interaction.respond", "respondToInteraction"],
  ].forEach(([method, sdkOperation]) => {
    assert.ok(method);
    assert.ok(sdkOperation);
    const entry = report.cases.find((candidate) => candidate.method === method);
    assert.equal(entry?.sdkOperation, sdkOperation);
    assert.equal(
      findings.some((finding) =>
        finding.includes(`SDK LocalNodeClient is missing ${sdkOperation}`),
      ),
      false,
    );
  });
});

void test("requires the composed presentation and interaction SDK sources", () => {
  withTemporary((root) => {
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    [
      "packages/sdk/src/interaction/interaction.ts",
      "packages/sdk/src/presentation/client.ts",
    ].forEach((path) => {
      assert.ok(
        findings.includes(
          `${path}: required registry source is missing or oversized`,
        ),
      );
    });
  });
});

void test("requires the dedicated human grant SDK source", () => {
  withTemporary((root) => {
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.ok(
      findings.includes(
        "packages/sdk/src/agent-permission/agent-permission.ts: required registry source is missing or oversized",
      ),
    );
  });
});

void test("exposes only registered voice tool actions", () => {
  assert.deepEqual(currentReport().report.voiceToolActions, ["ask", "status"]);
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

const TUPLE_HELP_PREFIX_FIXTURE =
  'export const HELP_FAMILY_NAMES = ["status", "monitor", "agent", "version", "recovery"] as const;\nconst implemented = "implemented";\nconst candidate = "source_implemented_candidate";\nconst usagePrefix = "maia [--json] [--profile <name>] ";\nconst dependencyFreeUsagePrefix = "maia [--json] ";\nconst option = " [--option <value>]";\nconst HELP_USAGE_ROWS = [\n  [implemented, 0, "status"],\n  [candidate, 1, `monitor${option}`],\n  [implemented, 2, "agent [prompt]"],\n  [implemented, 3, "version"],\n  [implemented, 4, "recovery"],\n] as const;\n';

void test("parses tuple help rows with their deliberate surface prefixes", () => {
  const tupleHelp = parseHelpUsageRows(TUPLE_HELP_PREFIX_FIXTURE);
  assert.deepEqual(tupleHelp, [
    {
      availability: "implemented",
      family: "status",
      usage: "maia [--json] [--profile <name>] status",
    },
    {
      availability: "source_implemented_candidate",
      family: "monitor",
      usage: "maia [--json] [--profile <name>] monitor [--option <value>]",
    },
    {
      availability: "implemented",
      family: "agent",
      usage: "maia agent [prompt]",
    },
    {
      availability: "implemented",
      family: "version",
      usage: "maia [--json] version",
    },
    {
      availability: "implemented",
      family: "recovery",
      usage: "maia [--json] recovery",
    },
  ]);
});

const currentHelpRows = () =>
  currentReport().report.cases.filter(
    (entry) => entry.helpAvailability !== "omitted",
  );

void test("keeps Agent and dependency-free help free of runtime profiles", () => {
  const helpRows = currentHelpRows();
  const agentRows = helpRows.filter((entry) => entry.helpFamily === "agent");
  const dependencyFreeRows = helpRows.filter((entry) =>
    ["recovery", "version"].includes(String(entry.helpFamily)),
  );
  assert.equal(agentRows.length, 4);
  assert.equal(
    agentRows.every(
      (entry) =>
        entry.helpUsage !== false &&
        entry.helpUsage.startsWith("maia agent") &&
        !entry.helpUsage.includes("--profile <name>"),
    ),
    true,
  );
  assert.deepEqual(
    dependencyFreeRows.map((entry) => entry.helpUsage).toSorted(),
    ["maia [--json] recovery", "maia [--json] version"],
  );
});

void test("advertises the runtime profile on every Node-backed help row", () => {
  const helpRows = currentHelpRows();
  const nodeRows = helpRows.filter(
    (entry) =>
      !["agent", "help", "recovery", "version"].includes(
        String(entry.helpFamily),
      ),
  );
  assert.equal(
    nodeRows.every(
      (entry) =>
        entry.helpUsage !== false &&
        entry.helpUsage.startsWith("maia [--json] [--profile <name>] "),
    ),
    true,
  );
  assert.equal(
    helpRows.some((entry) => entry.helpFamily === "help"),
    false,
  );
});

void test("parses SDK LocalNodeClient operation names", () => {
  assert.deepEqual(
    parseSdkOperations(
      "export type LocalNodeClient = {\n  readonly status: (\n    options: LocalNodeRequestOptions,\n  ) => Promise<LocalNodeStatusResult>;\n  readonly interruptTurn: (\n    parameters: TurnInterruptParameters,\n    options: LocalNodeRequestOptions,\n  ) => Promise<TurnInterruptResult>;\n};\n",
    ),
    ["status", "interruptTurn"],
  );
});

void test("parses versioned voice tool action bindings", () => {
  assert.deepEqual(
    parseVoiceToolBindings(`
      export const voiceOrchestratorOperationBindings = [
        ["ask", "voice.orchestrator.tool.call", "callVoiceOrchestratorTool", false],
        ["status", "voice.orchestrator.tool.call", "callVoiceOrchestratorTool", false],
      ] as const;
    `),
    [
      {
        action: "ask",
        method: "voice.orchestrator.tool.call",
        releaseQualified: false,
        sdkOperation: "callVoiceOrchestratorTool",
      },
      {
        action: "status",
        method: "voice.orchestrator.tool.call",
        releaseQualified: false,
        sdkOperation: "callVoiceOrchestratorTool",
      },
    ],
  );
});

const featureOperationFixture = `
  export const VOICE_FEATURE_OPERATIONS = [
    {
      method: "voice.orchestrator.tool.call",
      nodeHandler: "voice",
      policy: { releaseQualified: false, risk: "reversible" },
      projections: {
        agent: false,
        cli: false,
        desktop: "reviewed-renderer-local-node",
        mobile: false,
        voice: { bindings: ACTIONS, tool: "maia" },
      },
      sdk: {
        client: "voice-orchestrator",
        operation: "callVoiceOrchestratorTool",
      },
    },
  ] as const satisfies readonly MaiaFeatureOperationDescriptor[];
`;

void test("parses compile-time feature operations", () => {
  assert.deepEqual(parseFeatureOperations(featureOperationFixture), [
    {
      agent: false,
      cli: false,
      desktop: "reviewed-renderer-local-node",
      method: "voice.orchestrator.tool.call",
      mobile: false,
      nodeHandler: "voice",
      releaseQualified: false,
      risk: "reversible",
      sdkClient: "voice-orchestrator",
      sdkOperation: "callVoiceOrchestratorTool",
      voice: true,
    },
  ]);
});

void test("parses portfolio operations with exact existing CLI usage", () => {
  const usage =
    "maia [--json] [--profile <name>] container list [--limit <1..100>] [--after <cursor>]";
  const source = featureOperationFixture
    .replace("VOICE_FEATURE_OPERATIONS", "PORTFOLIO_FEATURE_OPERATIONS")
    .replace("cli: false", `cli: "${usage}"`);
  assert.equal(parseFeatureOperations(source)[0]?.cli, usage);
  assert.deepEqual(
    parseFeatureOperations(
      source.replace("PORTFOLIO_FEATURE_OPERATIONS", "UNREGISTERED_OPERATIONS"),
    ),
    [],
  );
});

void test("parses compile-time SDK and Node feature bindings", () => {
  assert.deepEqual(
    parseSdkFeatureBindings(`
      export const SDK_FEATURE_BINDINGS = [{
        client: "voice-orchestrator",
        method: "voice.orchestrator.tool.call",
        operation: "callVoiceOrchestratorTool",
      }] as const satisfies readonly RegisteredFeatureSdkBinding[];
    `),
    [
      {
        client: "voice-orchestrator",
        method: "voice.orchestrator.tool.call",
        operation: "callVoiceOrchestratorTool",
      },
    ],
  );
  assert.deepEqual(
    parseNodeFeatureHandlers(`
      export const NODE_FEATURE_HANDLERS = {
        voice: executeVoiceRequest,
      } as const satisfies Record<MaiaFeatureNodeHandler, unknown>;
    `),
    ["voice"],
  );
});

void test("parses every catalog feature operation constant and its risk", () => {
  const source = featureOperationFixture
    .replace("VOICE_FEATURE_OPERATIONS", "PROJECT_WORKSPACE_FEATURE_OPERATIONS")
    .replace('nodeHandler: "voice"', 'nodeHandler: "projectWorkspace"');
  assert.equal(
    parseFeatureOperations(source)[0]?.nodeHandler,
    "projectWorkspace",
  );
  assert.deepEqual(
    parseFeatureOperations(
      source.replace('risk: "reversible"', 'risk: "safe"'),
    ),
    [],
  );
  assert.deepEqual(
    parseNodeFeatureHandlers(`
      export const NODE_FEATURE_HANDLERS = {
        projectWorkspace: projectWorkspaceOperations,
        terminalLive: liveTerminalOperations,
      } as const satisfies Record<MaiaFeatureNodeHandler, unknown>;
    `),
    ["projectWorkspace", "terminalLive"],
  );
});

void test("parses the Desktop reviewed method table with its risk classes", () => {
  assert.deepEqual(
    parseDesktopReviewedMethods(`
      const DESKTOP_NODE_METHODS: [(&str, DesktopRisk); 3] = [
          ("session.list", DesktopRisk::Read),
          ("session.stop", DesktopRisk::Reversible),
          ("turn.send", DesktopRisk::Consequential),
          ("terminal.session.close", DesktopRisk::Destructive),
          ("turn.wait", DesktopRisk::Unknown),
      ];
    `),
    [
      { method: "session.list", risk: "read" },
      { method: "session.stop", risk: "reversible" },
      { method: "turn.send", risk: "consequential" },
      { method: "terminal.session.close", risk: "destructive" },
    ],
  );
});

void test("parses the Desktop native confirmation exemption table", () => {
  assert.deepEqual(
    parseDesktopConfirmationExemptions(
      'const NATIVE_CONFIRMATION_EXEMPT_METHODS: [&str; 2] = ["terminal.input.write", "turn.send"];',
    ),
    ["terminal.input.write", "turn.send"],
  );
  assert.equal(
    parseDesktopConfirmationExemptions(
      '/* const NATIVE_CONFIRMATION_EXEMPT_METHODS: [&str; 1] = ["turn.send"]; */',
    ),
    false,
  );
});

void test("ignores commented-out cross-surface feature wiring", () => {
  assert.deepEqual(
    parseVoiceToolBindings(
      '/* ["ask", "voice.orchestrator.tool.call", "callVoiceOrchestratorTool", false] */',
    ),
    [],
  );
  assert.deepEqual(
    parseFeatureOperations(`/* ${featureOperationFixture} */`),
    [],
  );
  assert.deepEqual(
    parseSdkFeatureBindings(
      '/* export const SDK_FEATURE_BINDINGS = [{ client: "voice-orchestrator", method: "voice.orchestrator.tool.call", operation: "callVoiceOrchestratorTool" }] as const satisfies readonly RegisteredFeatureSdkBinding[]; */',
    ),
    [],
  );
  assert.deepEqual(
    parseNodeFeatureHandlers(
      "// export const NODE_FEATURE_HANDLERS = { voice: executeVoiceRequest } as const satisfies Record<MaiaFeatureNodeHandler, unknown>;",
    ),
    [],
  );
  assert.deepEqual(
    parseDesktopReviewedMethods(
      '/* const DESKTOP_NODE_METHODS: [(&str, DesktopRisk); 1] = [("turn.send", DesktopRisk::Read)]; */',
    ),
    [],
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
    const directory = join(root, "packages/protocol/src/local-node/node-api");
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
        finding.includes(
          "packages/protocol/src/local-node/node-api/methods.ts",
        ),
      ),
      true,
    );
  });
});

void test("fail-closes when a required registry source exceeds the byte bound", () => {
  withTemporary((root) => {
    const directory = join(root, "packages/protocol/src/local-node/node-api");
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
