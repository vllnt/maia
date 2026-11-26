import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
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
  inspectCliCoverage,
  inspectFeatureCoverage,
  inspectRegistryParity,
  inspectSnapshotContent,
  inspectTreeFragment,
  joinTreeUsages,
  legacyUsage,
  listTreeSourcePaths,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_SCAN_FILE_BYTES,
  MAXIMUM_SCAN_FILES,
  MAXIMUM_SOURCE_BYTES,
  parseCliInventory,
  parseCliStreamInventory,
  parseContractMethods,
  parseDesktopConfirmationExemptions,
  parseDesktopReviewedMethods,
  parseFeatureOperations,
  parseNodeFeatureHandlers,
  parseProtocolMethods,
  parseRegistryParityArgv,
  parseSdkOperations,
  parseTreeLeaves,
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
  assert.equal(
    report.helpUsageCount,
    report.helpImplementedCount + report.helpCandidateCount,
  );
  assert.equal(
    report.cases.some(
      (entry) => entry.helpUsage === "maia help [<command>...]",
    ),
    true,
  );
});

// The old 107 count missed project.context.{list,record,show} and session.spawn
// in 0183124; session.spawn was later deleted (D-338). Accepted containers add six; confirmed Project metadata adds
// four; advisory port leases add four; gateway Connections add two; Project
// guards add three; worker approvals add three, approval.respond with one
// case per command (approve, deny, answer).
const OPERATIONS_SINCE_107 = [
  "connection.gateway.create",
  "connection.models.list",
  "project.context.list",
  "project.context.record",
  "project.context.show",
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
    4,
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
  assert.equal(turnInterrupt?.helpFamily, "session");
  assert.equal(turnInterrupt?.presentation.cli, "lossless");
  assert.equal(turnInterrupt?.sdkOperation, "interruptTurn");
  assert.equal(turnInterrupt?.kind, "mutation");
  const turnSend = report.cases.find((entry) => entry.method === "turn.send");
  const turnShow = report.cases.find((entry) => entry.method === "turn.show");
  assert.equal(turnSend?.helpAvailability, "source_implemented_candidate");
  assert.equal(turnSend?.helpFamily, "session");
  assert.equal(turnShow?.helpAvailability, "source_implemented_candidate");
  assert.equal(turnShow?.helpFamily, "session");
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
    15,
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
});

const TREE_FRAGMENT_FIXTURE = `export const NODE_TREE: TreeFragment = {
  groups: [["node", "This Node, and remote Nodes."]],
  leaves: [
    ["status", 0, "node.status", "Show readiness.", { run: status }],
    [
      "node install <host> [--yes]",
      1,
      ["node.remote.install.preview", "node.remote.install.confirm"],
      "Install a Node.",
      { kind: "two-phase", run: install },
    ],
    // ["node gone", 1, "node.gone", "Commented out.", { run: gone }],
    ["agent [prompt]", 0, "", "Run the agent.", { kind: "local", run: agent }],
    ["version", 0, "", "Show the version.", { kind: "local", run: version }],
  ],
};
`;

const EXPECTED_FIXTURE_LEAVES = [
  {
    availability: "implemented",
    family: "status",
    operations: ["node.status"],
    usage: "maia status",
  },
  {
    availability: "source_implemented_candidate",
    family: "node",
    operations: ["node.remote.install.preview", "node.remote.install.confirm"],
    usage: "maia node install <host> [--yes]",
  },
  {
    availability: "implemented",
    family: "agent",
    operations: [],
    usage: "maia agent [prompt]",
  },
  {
    availability: "implemented",
    family: "version",
    operations: [],
    usage: "maia version",
  },
];

void test("parses command-tree leaves as a person types them", () => {
  assert.deepEqual(
    parseTreeLeaves(TREE_FRAGMENT_FIXTURE),
    EXPECTED_FIXTURE_LEAVES,
  );
  assert.equal(legacyUsage("help [<command>...]"), "maia help [<command>...]");
});

void test("flags command tree leaf rows the parser would skip", () => {
  const fragment = `export const NODE_TREE: TreeFragment = {
  groups: [],
  leaves: [
    ["status", 0, "node.status", "Show readiness.", { run: status }],
    [
      \`monitor \${suffix}\`,
      0,
      "monitor.bootstrap.create",
      "A template the parser cannot read.",
      { run: monitor },
    ],
  ],
};
`;
  assert.deepEqual(inspectTreeFragment("tree.ts", fragment), [
    "tree.ts: 1 command tree leaf rows could not be parsed",
  ]);
  assert.deepEqual(inspectTreeFragment("tree.ts", TREE_FRAGMENT_FIXTURE), []);
});

void test("reads the reason that ends an inventory row without a command", () => {
  assert.deepEqual(
    parseCliInventory(`const inventoryRows = [
  [0, "node.status", "status"],
  [3, "turn.interrupt", "interruptTurn", "SDK-only: a reason"],
  [
    4,
    "terminal.controller.renew",
    "Unavailable: a reason, with punctuation",
  ],
] as const satisfies readonly InventoryRow[];
`).map((row) => [row.method, row.sdkOperation, row.reason]),
    [
      ["node.status", "status", false],
      ["turn.interrupt", "interruptTurn", "SDK-only: a reason"],
      [
        "terminal.controller.renew",
        false,
        "Unavailable: a reason, with punctuation",
      ],
    ],
  );
});

void test("joins classified inventory rows to their tree usages", () => {
  const inventory = parseCliInventory(`const inventoryRows = [
  [0, "node.status", "status"],
  [1, "node.remote.install.confirm", "confirmRemoteNodeInstall"],
  [3, "turn.interrupt", "interruptTurn", "SDK-only: a reason"],
  [4, "terminal.controller.renew", "Unavailable: a reason"],
] as const satisfies readonly InventoryRow[];
`);
  assert.deepEqual(
    inventory.map((row) => row.classification),
    [
      "callable_foundation",
      "callable_source_candidate_release_disabled",
      "internal_test_only_source_candidate_release_disabled",
      "unavailable_protocol_only",
    ],
  );
  const leaves = parseTreeLeaves(TREE_FRAGMENT_FIXTURE);
  assert.deepEqual(
    joinTreeUsages(inventory, leaves).map((row) => row.usage),
    ["maia status", "maia node install <host> [--yes]", false, false],
  );
});

const readSource = (/** @type {string} */ path) =>
  readFileSync(join(repositoryRoot, path), "utf8");

/** The parsed sources of the C1 check: request methods, inventory, tree leaves. */
const currentCliCoverage = () => ({
  inventory: parseCliInventory(
    readSource("apps/cli/src/testing/node-operation-registry.ts"),
  ),
  leaves: listTreeSourcePaths(repositoryRoot).flatMap((path) =>
    parseTreeLeaves(readSource(path)),
  ),
  protocolMethods: parseProtocolMethods(
    readSource("packages/protocol/src/local-node/node-api/methods.ts"),
  ),
});

/**
 * @typedef {import("./registry-parity.mjs").InventoryRow} InventoryRow
 * @typedef {import("./registry-parity.mjs").TreeLeafRow} TreeLeafRow
 */

/**
 * @param {Readonly<{
 *   inventory: ReadonlyArray<InventoryRow>;
 *   leaves: ReadonlyArray<TreeLeafRow>;
 *   protocolMethods: ReadonlyArray<string>;
 * }>} sources
 */
const coverageFindings = ({ inventory, leaves, protocolMethods }) =>
  inspectCliCoverage(protocolMethods, joinTreeUsages(inventory, leaves));

void test("covers every request method with exactly one of a usage or an exemption", () => {
  const current = currentCliCoverage();
  assert.equal(current.protocolMethods.length > 0, true);
  assert.deepEqual(coverageFindings(current), []);
  const joined = joinTreeUsages(current.inventory, current.leaves);
  const used = new Set(
    joined.filter((row) => row.usage !== false).map((row) => row.method),
  );
  const exempt = new Set(
    joined.filter((row) => row.reason !== false).map((row) => row.method),
  );
  assert.deepEqual(
    current.protocolMethods.filter(
      (method) => used.has(method) === exempt.has(method),
    ),
    [],
  );
});

void test("names a request method that loses its only usage", () => {
  const current = currentCliCoverage();
  const leaves = current.leaves.filter(
    (leaf) => !leaf.operations.includes("hold.list"),
  );
  assert.equal(leaves.length, current.leaves.length - 1);
  assert.deepEqual(coverageFindings({ ...current, leaves }), [
    "CLI parity: hold.list has neither a usage nor an exemption",
  ]);
});

void test("names a request method that loses its exemption", () => {
  const current = currentCliCoverage();
  ["", "  "].forEach((reason) => {
    const inventory = current.inventory.map((row) =>
      row.method === "node.shutdown" ? { ...row, reason } : row,
    );
    assert.deepEqual(coverageFindings({ ...current, inventory }), [
      "CLI parity: node.shutdown has neither a usage nor an exemption",
    ]);
  });
  const inventory = current.inventory.map((row) =>
    row.method === "node.shutdown"
      ? { ...row, reason: /** @type {const} */ (false) }
      : row,
  );
  assert.deepEqual(coverageFindings({ ...current, inventory }), [
    "CLI parity: node.shutdown has neither a usage nor an exemption",
  ]);
});

void test("reports an exemption beside a usage as stale", () => {
  const current = currentCliCoverage();
  const leaves = [
    ...current.leaves,
    {
      availability: /** @type {const} */ ("source_implemented_candidate"),
      family: "node",
      operations: ["node.shutdown"],
      usage: "maia node shutdown",
    },
  ];
  assert.deepEqual(coverageFindings({ ...current, leaves }), [
    "CLI parity: the exemption for node.shutdown is stale, it has a usage",
  ]);
});

void test("reports an exemption on a method the protocol does not list", () => {
  const current = currentCliCoverage();
  const inventory = [
    ...current.inventory,
    {
      classification: "unavailable_protocol_only",
      method: "node.gone",
      reason: "Unavailable: a method that was removed",
      sdkOperation: /** @type {const} */ (false),
      usage: /** @type {const} */ (false),
    },
  ];
  assert.deepEqual(coverageFindings({ ...current, inventory }), [
    "CLI parity: the exemption names unknown method node.gone",
  ]);
});

void test("joins stream inventory rows to their tree usages", () => {
  const leaves = parseTreeLeaves(TREE_FRAGMENT_FIXTURE);
  assert.deepEqual(
    parseCliStreamInventory(
      `const streamInventoryRows = [
  ["node.status", "statusEffect"],
  ["session.gone", "goneEffect"],
] as const satisfies readonly StreamInventoryRow[];
`,
      leaves,
    ),
    [
      {
        operationId: "node.status",
        sdkStream: "statusEffect",
        usage: "maia status",
      },
    ],
  );
});

const currentHelpRows = () =>
  currentReport().report.cases.filter(
    (entry) => entry.helpAvailability !== "omitted",
  );

void test("writes every help usage once, without the global options", () => {
  const helpRows = currentHelpRows();
  assert.equal(
    helpRows.every(
      (entry) =>
        entry.helpUsage !== false &&
        entry.helpUsage.startsWith("maia ") &&
        !/\[--json\]|--profile <name>\]/u.test(entry.helpUsage),
    ),
    true,
  );
  assert.equal(
    helpRows.filter((entry) => entry.helpFamily === "agent").length,
    4,
  );
  assert.deepEqual(
    helpRows
      .filter((entry) =>
        ["doctor", "help", "version"].includes(String(entry.helpFamily)),
      )
      .map((entry) => entry.helpUsage)
      .toSorted(),
    ["maia doctor", "maia help [<command>...]", "maia version"],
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
        cli: false,
        coordinator: false,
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
      cli: false,
      commandId: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      method: "voice.orchestrator.tool.call",
      mobile: false,
      nodeHandler: "voice",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
      sdkClient: "voice-orchestrator",
      sdkOperation: "callVoiceOrchestratorTool",
      voice: true,
    },
  ]);
});

void test("parses an operation with no SDK method as sdk false", () => {
  const source = featureOperationFixture.replace(
    /sdk: \{[^}]*\},/u,
    "sdk: false,",
  );
  const [operation] = parseFeatureOperations(source);
  assert.equal(operation?.sdkClient, false);
  assert.equal(operation?.sdkOperation, false);
  assert.deepEqual(
    parseFeatureOperations(source.replace("sdk: false,", "")),
    [],
  );
});

void test("names a request method with no feature entry and an entry with no method", () => {
  assert.deepEqual(
    inspectFeatureCoverage(["node.status"], ["node.status"]),
    [],
  );
  assert.deepEqual(
    inspectFeatureCoverage(["node.status", "hold.list"], ["node.status"]),
    ["feature registry operations is missing hold.list"],
  );
  assert.deepEqual(
    inspectFeatureCoverage(["node.status"], ["node.status", "node.gone"]),
    ["protocol request methods is missing node.gone"],
  );
});

void test("parses a coordinator tool projection and rejects a missing one", () => {
  const exposed = featureOperationFixture.replace(
    "coordinator: false,",
    'coordinator: {\n          description: "Show one thing: cli: none.",\n          destructive: false,\n          readOnly: true,\n        },',
  );
  assert.equal(parseFeatureOperations(exposed)[0]?.coordinator, true);
  assert.equal(parseFeatureOperations(exposed)[0]?.cli, false);
  assert.deepEqual(
    parseFeatureOperations(
      featureOperationFixture.replace("coordinator: false,", ""),
    ),
    [],
  );
});

void test("parses portfolio operations with a boolean CLI projection", () => {
  const source = featureOperationFixture
    .replace("VOICE_FEATURE_OPERATIONS", "PORTFOLIO_FEATURE_OPERATIONS")
    .replace("cli: false", "cli: true");
  assert.equal(parseFeatureOperations(source)[0]?.cli, true);
  assert.deepEqual(
    parseFeatureOperations(
      source.replace("PORTFOLIO_FEATURE_OPERATIONS", "UNREGISTERED_OPERATIONS"),
    ),
    [],
  );
  assert.deepEqual(
    parseFeatureOperations(
      featureOperationFixture.replace("cli: false", 'cli: "maia old usage"'),
    ),
    [],
  );
});

void test("parses compile-time Node feature handlers", () => {
  assert.deepEqual(
    parseNodeFeatureHandlers(`
export const NODE_FEATURE_HANDLERS: NodeFeatureHandlerTable = {
  approval: (services, request, context) =>
    executeApprovalRequest(services, request, context.invocationCredential),
  voice: executeVoiceControlRequest,
};
    `),
    ["approval", "voice"],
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
export const NODE_FEATURE_HANDLERS: NodeFeatureHandlerTable = {
  projectWorkspace: (services, request) =>
    executeProjectWorkspaceRequest(services.database, request),
  terminalLive: executeLiveTerminalControlRequest,
};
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
    parseNodeFeatureHandlers(
      "// export const NODE_FEATURE_HANDLERS: NodeFeatureHandlerTable = {\n// voice: executeVoiceControlRequest,\n// };",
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

/**
 * Whether the scan of a tree of empty files stops at the file bound.
 * @param {number} files
 */
const stopsAtTheFileBound = (files) => {
  let stopped = false;
  withTemporary((root) => {
    mkdirSync(join(root, "apps"), { recursive: true });
    Array.from({ length: files }, (_, index) => String(index)).forEach(
      (name) => {
        writeFileSync(join(root, "apps", `${name}.md`), "");
      },
    );
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    stopped = findings.includes("registry scan exceeds the file bound");
  });
  return stopped;
};

void test("scans 8000 files and fail-closes at one file more", () => {
  assert.equal(MAXIMUM_SCAN_FILES, 8000);
  assert.equal(stopsAtTheFileBound(MAXIMUM_SCAN_FILES), false);
  assert.equal(stopsAtTheFileBound(MAXIMUM_SCAN_FILES + 1), true);
});

void test("skips the build output of a web app and of the task runner", () => {
  withTemporary((root) => {
    [".next", ".turbo"].forEach((folder) => {
      mkdirSync(join(root, "apps", "web", folder), { recursive: true });
      writeFileSync(
        join(root, "apps", "web", folder, "chunk.js"),
        `${"x".repeat(MAXIMUM_SCAN_FILE_BYTES + 8)}\nHELP_USAGE.length === 42\n`,
      );
    });
    const { findings } = inspectRegistryParity({ root });
    assert.deepEqual(
      findings.filter((finding) => finding.includes("apps/web/")),
      [],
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
