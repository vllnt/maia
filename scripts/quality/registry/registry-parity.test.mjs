import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  cpSync,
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
  discoverSdkOperations,
  FEATURE_SOURCE_PATHS,
  inspectAgentToolGapKinds,
  inspectAgentToolGaps,
  inspectCliCoverage,
  inspectFeatureCoverage,
  inspectGapKindPolicies,
  inspectOperationRegistration,
  inspectRegistryParity,
  inspectResumeClaim,
  inspectSnapshotContent,
  inspectSurfaceGaps,
  inspectTreeFragment,
  joinTreeUsages,
  legacyUsage,
  listOperationSourcePaths,
  listSdkSourcePaths,
  listTreeSourcePaths,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_SCAN_FILE_BYTES,
  MAXIMUM_SCAN_FILES,
  MAXIMUM_SOURCE_BYTES,
  parseAgentToolGaps,
  parseCliInventory,
  parseCliStreamInventory,
  parseContractMethods,
  parseDesktopConfirmationExemptions,
  parseDesktopReviewedMethods,
  parseFeatureOperations,
  parseGapKindPolicies,
  parseNodeFeatureHandlers,
  parseProtocolMethods,
  parseRegistryParityArgv,
  parseSdkClientRoots,
  parseSdkOperations,
  parseSurfaceGapReasons,
  parseSurfaceGaps,
  parseTreeLeaves,
  parseVoiceToolBindings,
  parseWebPlacements,
  readWebPlacements,
  REGISTRY_PARITY_SCHEMA_VERSION,
  registryParityDiagnostics,
  serializeRegistryParityReport,
  WEB_PLACEMENTS_ABSENT_NOTICE,
  WEB_PLACEMENTS_SOURCE,
} from "./registry-parity.mjs";

const registryParityCli = join(
  repositoryRoot,
  "scripts/quality/registry/registry-parity.mjs",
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

void test("requires the SDK sources and the SDK's feature bindings", () => {
  withTemporary((root) => {
    const { findings, report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    [
      "packages/sdk/src: required registry source is missing",
      "packages/sdk/src/feature-bindings/feature-bindings.ts: required registry source is missing or oversized",
    ].forEach((finding) => {
      assert.ok(findings.includes(finding), finding);
    });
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
    16,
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
    parseContractMethods(
      'export type FeaturePayload =\n  | {\n      readonly method: "mcp.servers.list";\n      readonly parameters: List;\n    };\n',
    ),
    ["mcp.servers.list"],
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

void test("reads an inventory row without a command", () => {
  assert.deepEqual(
    parseCliInventory(`const inventoryRows = [
  [0, "node.status", "status"],
  [3, "turn.interrupt", "interruptTurn"],
  [
    4,
    "terminal.controller.renew",
  ],
] as const satisfies readonly InventoryRow[];
`).map((row) => [row.method, row.sdkOperation]),
    [
      ["node.status", "status"],
      ["turn.interrupt", "interruptTurn"],
      ["terminal.controller.renew", false],
    ],
  );
});

void test("joins classified inventory rows to their tree usages", () => {
  const inventory = parseCliInventory(`const inventoryRows = [
  [0, "node.status", "status"],
  [1, "node.remote.install.confirm", "confirmRemoteNodeInstall"],
  [3, "turn.interrupt", "interruptTurn"],
  [4, "terminal.controller.renew"],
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

const currentFeatureOperations = () =>
  [
    ...FEATURE_SOURCE_PATHS,
    ...listOperationSourcePaths(repositoryRoot),
  ].flatMap((path) => parseFeatureOperations(readSource(path)));

/** The current SDK modules, as `discoverSdkOperations` reads them. */
const currentSdkFiles = () =>
  listSdkSourcePaths(repositoryRoot).map(
    (path) => /** @type {const} */ ([path, readSource(path)]),
  );

const SURFACE_GAPS_SOURCE =
  "packages/protocol/src/feature/testing/surface-gaps.ts";

const currentSurfaceGaps = () =>
  parseSurfaceGaps(readSource(SURFACE_GAPS_SOURCE));

/** The parsed sources of the C1 check: request methods, inventory, tree leaves, descriptors, named gaps. */
const currentCliCoverage = () => ({
  featureOperations: currentFeatureOperations(),
  inventory: parseCliInventory(
    readSource("apps/cli/src/testing/node-operation-registry.ts"),
  ),
  leaves: listTreeSourcePaths(repositoryRoot).flatMap((path) =>
    parseTreeLeaves(readSource(path)),
  ),
  protocolMethods: parseProtocolMethods(
    readSource("packages/protocol/src/local-node/node-api/methods.ts"),
  ),
  surfaceGaps: currentSurfaceGaps(),
});

/**
 * @typedef {import("./registry-parity.mjs").FeatureOperation} FeatureOperation
 * @typedef {import("./registry-parity.mjs").SurfaceGap} SurfaceGap
 * @typedef {import("./registry-parity.mjs").GapKindPolicy} GapKindPolicy
 * @typedef {import("./registry-parity.mjs").InventoryRow} InventoryRow
 * @typedef {import("./registry-parity.mjs").TreeLeafRow} TreeLeafRow
 */

/**
 * @param {Readonly<{
 *   featureOperations: ReadonlyArray<FeatureOperation>;
 *   inventory: ReadonlyArray<InventoryRow>;
 *   leaves: ReadonlyArray<TreeLeafRow>;
 *   protocolMethods: ReadonlyArray<string>;
 *   surfaceGaps: ReadonlyArray<SurfaceGap>;
 * }>} sources
 */
const coverageFindings = ({
  featureOperations,
  inventory,
  leaves,
  protocolMethods,
  surfaceGaps,
}) =>
  inspectCliCoverage(protocolMethods, joinTreeUsages(inventory, leaves), {
    featureOperations,
    surfaceGaps,
  });

void test("covers every request method with exactly one of a usage or an exemption", () => {
  const current = currentCliCoverage();
  assert.equal(current.protocolMethods.length > 0, true);
  assert.deepEqual(coverageFindings(current), []);
  const joined = joinTreeUsages(current.inventory, current.leaves);
  const used = new Set(
    joined.filter((row) => row.usage !== false).map((row) => row.method),
  );
  const named = new Set(current.surfaceGaps.map((gap) => gap.method));
  const exempt = new Set(
    current.featureOperations
      .filter((operation) => !operation.cli && named.has(operation.method))
      .map((operation) => operation.method),
  );
  assert.equal(exempt.size > 0, true);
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
  const surfaceGaps = current.surfaceGaps.filter(
    (gap) => gap.method !== "node.shutdown",
  );
  assert.equal(surfaceGaps.length, current.surfaceGaps.length - 1);
  assert.deepEqual(coverageFindings({ ...current, surfaceGaps }), [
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
    5,
  );
  assert.deepEqual(
    helpRows
      .filter((entry) =>
        ["doctor", "help", "version"].includes(String(entry.helpFamily)),
      )
      .map((entry) => entry.helpUsage)
      .toSorted(),
    [
      "maia doctor [--smoke --project <id> --harness <executor-id> [--timeout <duration>]]",
      "maia help [<command>...]",
      "maia version",
    ],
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
        agent: { access: "human-only", reason: "A person speaks." },
        cli: false,
        coordinator: false,
        desktop: "reviewed-renderer-local-node",
        mobile: false,
        paired: false,
        session: { group: "core", readOnly: true },
        voice: { bindings: ACTIONS, tool: "maia" },
      },
      sdk: {
        client: "voice-orchestrator",
        operation: "callVoiceOrchestratorTool",
      },
    },
  ] as const satisfies readonly MaiaFeatureOperationDescriptor[];
`;

void test("reads a one-file-per-operation descriptor as its list entry", () => {
  const entry = /\{\s*method:[\s\S]*\n {4}\},/u.exec(featureOperationFixture);
  assert.ok(entry);
  const file = `
    import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";
    /** A doc that names the \`method\` it describes. */
    export const VOICE_ORCHESTRATOR_TOOL_CALL_OPERATION = ${entry[0].slice(0, -1)} as const satisfies MaiaFeatureOperationDescriptor;
  `;
  assert.deepEqual(
    parseFeatureOperations(file),
    parseFeatureOperations(featureOperationFixture),
  );
  assert.deepEqual(
    parseFeatureOperations(file.replace("as const satisfies", "satisfies")),
    [],
  );
});

void test("lists each operation file under a protocol scope's operations folder", () => {
  withTemporary((root) => {
    const scope = join(root, "packages/protocol/src/scope");
    mkdirSync(join(scope, "operations/item"), { recursive: true });
    mkdirSync(join(scope, "operations/item/testing"), { recursive: true });
    [
      "feature.ts",
      "operations/item/create.ts",
      "operations/item/create.test.ts",
      "operations/item/create.spec.ts",
      "operations/item/index.ts",
      "operations/item/show.ts",
      "operations/item/testing/fixture.ts",
    ].forEach((path) => {
      writeFileSync(join(scope, path), "export {};\n");
    });
    assert.deepEqual(listOperationSourcePaths(root), [
      "packages/protocol/src/scope/operations/item/create.ts",
      "packages/protocol/src/scope/operations/item/show.ts",
    ]);
  });
  assert.ok(
    listOperationSourcePaths(repositoryRoot).includes(
      "packages/protocol/src/board/operations/task/create.ts",
    ),
  );
});

/** A slice file of a command tree fragment holding `rows`. @param {string} rows */
const treeSlice = (rows) =>
  `export const NODE_LEAVES: TreeFragment["leaves"] = [\n${rows}];\n`;

void test("reads the slice files of a command tree fragment in name order", () => {
  withTemporary((root) => {
    const tree = join(root, "apps/cli/src/feature/tree");
    mkdirSync(join(tree, "tree/testing"), { recursive: true });
    [
      "tree.ts",
      "tree/b.ts",
      "tree/a.ts",
      "tree/a.test.ts",
      "tree/index.ts",
      "tree/testing/fixture.ts",
    ].forEach((path) => {
      writeFileSync(join(tree, path), "export {};\n");
    });
    assert.deepEqual(listTreeSourcePaths(root), [
      "apps/cli/src/feature/tree/tree.ts",
      "apps/cli/src/feature/tree/tree/a.ts",
      "apps/cli/src/feature/tree/tree/b.ts",
      "apps/cli/src/command-tree/tree/local.ts",
    ]);
  });
  const row = `  ["status", 0, "node.status", "Show readiness.", { run: status }],\n`;
  const skipped = `  [\n    \`monitor \${suffix}\`,\n    0,\n    "monitor.bootstrap.create",\n    "A template the parser cannot read.",\n    { run: monitor },\n  ],\n`;
  assert.deepEqual(inspectTreeFragment("slice.ts", treeSlice(row + skipped)), [
    "slice.ts: 1 command tree leaf rows could not be parsed",
  ]);
  assert.deepEqual(inspectTreeFragment("slice.ts", treeSlice(row)), []);
});

/** An operation file holding the fixture's descriptor under `name`. @param {string} name */
const operationFile = (name) => {
  const entry = /\{\s*method:[\s\S]*\n {4}\},/u.exec(featureOperationFixture);
  assert.ok(entry);
  return `import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";
export const ${name} = ${entry[0].slice(0, -1)} as const satisfies MaiaFeatureOperationDescriptor;
`;
};

/** A scope feature whose list holds `names`. @param {ReadonlyArray<string>} names */
const scopeFeature = (names) =>
  `export const SCOPE_FEATURE_OPERATIONS = [\n${names.map((name) => `  ${name},\n`).join("")}] as const satisfies readonly MaiaFeatureOperationDescriptor[];\n`;

const SCOPE_FEATURE = "packages/protocol/src/scope/feature.ts";
const SCOPE_OPERATION = "packages/protocol/src/scope/operations/item/create.ts";

void test("reads digit-bearing operation and exposure names", () => {
  const plain = parseFeatureOperations(operationFile("ITEM_CREATE_OPERATION"));
  assert.equal(plain.length, 1);
  assert.deepEqual(
    parseFeatureOperations(operationFile("A2A_ITEM_V2_CREATE_OPERATION")),
    plain,
  );
  const inline = operationFile("A2A_ITEM_CREATE_OPERATION");
  const exposure = /\bagent: (\{[^}]*\}),/u.exec(inline)?.[1];
  assert.ok(exposure);
  assert.deepEqual(
    parseFeatureOperations(
      `const A2A_EXPOSURE = ${exposure} as const;\n${inline.replace(
        `agent: ${exposure},`,
        "agent: A2A_EXPOSURE,",
      )}`,
    ),
    plain,
  );
});

void test("reads a digit-bearing feature operations list", () => {
  assert.deepEqual(
    parseFeatureOperations(
      featureOperationFixture.replace(
        /export const [A-Z_]*_FEATURE_OPERATIONS/u,
        "export const A2A_FEATURE_OPERATIONS",
      ),
    ),
    parseFeatureOperations(featureOperationFixture),
  );
});

void test("passes an operation file its scope feature lists, digits included", () => {
  [
    "ITEM_CREATE_OPERATION",
    "A2A_ITEM_CREATE_OPERATION",
    "V2_ITEM_CREATE_OPERATION",
  ].forEach((name) => {
    assert.deepEqual(
      inspectOperationRegistration(
        [[SCOPE_OPERATION, operationFile(name)]],
        new Map([[SCOPE_FEATURE, scopeFeature(["OTHER_OPERATION", name])]]),
      ),
      [],
    );
  });
});

/** @param {string} source @param {string} feature */
const inspectScopeOperation = (source, feature) =>
  inspectOperationRegistration(
    [[SCOPE_OPERATION, source]],
    new Map([[SCOPE_FEATURE, feature]]),
  );

void test("fails an operation file its scope feature does not list", () => {
  const inspect = inspectScopeOperation;
  const file = operationFile("A2A_ITEM_CREATE_OPERATION");
  assert.deepEqual(inspect(file, scopeFeature(["A2A_ITEM_SHOW_OPERATION"])), [
    `${SCOPE_OPERATION}: A2A_ITEM_CREATE_OPERATION is not registered in ${SCOPE_FEATURE}`,
  ]);
  assert.deepEqual(
    inspect(
      file,
      `${scopeFeature([])}// A2A_ITEM_CREATE_OPERATION\nexport { A2A_ITEM_CREATE_OPERATION };\n`,
    ),
    [
      `${SCOPE_OPERATION}: A2A_ITEM_CREATE_OPERATION is not registered in ${SCOPE_FEATURE}`,
    ],
  );
});

void test("fails an operation file without one parsable descriptor in a feature scope", () => {
  const inspect = inspectScopeOperation;
  const file = operationFile("A2A_ITEM_CREATE_OPERATION");
  assert.deepEqual(inspect("export const helper = 1;\n", scopeFeature([])), [
    `${SCOPE_OPERATION}: operation file exports no *_OPERATION descriptor`,
  ]);
  assert.deepEqual(
    inspect(`${file}export const SECOND_OPERATION = {};\n`, scopeFeature([])),
    [`${SCOPE_OPERATION}: operation file exports more than one descriptor`],
  );
  assert.deepEqual(
    inspect(
      file.replace("as const satisfies", "satisfies"),
      scopeFeature(["A2A_ITEM_CREATE_OPERATION"]),
    ),
    [`${SCOPE_OPERATION}: A2A_ITEM_CREATE_OPERATION could not be parsed`],
  );
  assert.deepEqual(
    inspectOperationRegistration([[SCOPE_OPERATION, file]], new Map()),
    [`${SCOPE_OPERATION}: ${SCOPE_FEATURE} is not a feature source`],
  );
});

void test("registers every current operation file in its scope feature", () => {
  const operationFiles = listOperationSourcePaths(repositoryRoot).map(
    (path) => /** @type {const} */ ([path, readSource(path)]),
  );
  assert.ok(operationFiles.length > 0);
  assert.deepEqual(
    inspectOperationRegistration(
      operationFiles,
      new Map(FEATURE_SOURCE_PATHS.map((path) => [path, readSource(path)])),
    ),
    [],
  );
});

const SDK_BINDINGS = `type FeatureSdkClient<TClient> = TClient extends "local-node"
  ? LocalNodeClient
  : TClient extends "voice-orchestrator"
    ? VoiceClient
    : unknown;
`;

/**
 * An SDK module declaring `head` with one `member` operation.
 * @param {string} path @param {string} head @param {string} member
 * @returns {readonly [string, string]}
 */
const sdkClientFile = (path, head, member) => [
  path,
  `export type ${head} {\n  readonly ${member}: () => void;\n};\n`,
];

const SDK_CLIENT_FILES = [
  sdkClientFile(
    "packages/sdk/src/client/local-node-client.ts",
    "LocalNodeClient = BoardClient &\n  ConnectionClient &",
    "showStatus",
  ),
  sdkClientFile(
    "packages/sdk/src/board/board.ts",
    "BoardClient =",
    "createTask",
  ),
  sdkClientFile(
    "packages/sdk/src/connection/connection.ts",
    "ConnectionClient = HarnessClient &",
    "login",
  ),
  sdkClientFile(
    "packages/sdk/src/connection/harness.ts",
    "HarnessClient =",
    "installHarness",
  ),
  sdkClientFile("packages/sdk/src/voice/voice.ts", "VoiceClient =", "callTool"),
  sdkClientFile(
    "packages/sdk/src/unbound/unbound.ts",
    "UnboundClient =",
    "notBound",
  ),
];

void test("discovers SDK operations by walking each bound client type", () => {
  assert.deepEqual(parseSdkClientRoots(SDK_BINDINGS), [
    "LocalNodeClient",
    "VoiceClient",
  ]);
  const discovered = discoverSdkOperations(SDK_BINDINGS, SDK_CLIENT_FILES);
  assert.deepEqual(discovered.findings, []);
  assert.deepEqual(discovered.operations.toSorted(), [
    "callTool",
    "createTask",
    "installHarness",
    "login",
    "showStatus",
  ]);
});

void test("fails SDK discovery it cannot complete", () => {
  const root = /** @type {const} */ ([
    "packages/sdk/src/client/local-node-client.ts",
    'export type LocalNodeClient = MissingClient & Pick<OtherClient, "a"> & {\n  readonly showStatus: () => void;\n};\n',
  ]);
  const voice = /** @type {const} */ ([
    "packages/sdk/src/voice/voice.ts",
    "export type VoiceClient = {\n  readonly callTool: () => void;\n};\n",
  ]);
  const discovered = discoverSdkOperations(SDK_BINDINGS, [root, voice, voice]);
  assert.deepEqual(discovered.findings, [
    "SDK client type MissingClient must be declared once under packages/sdk/src, found 0",
    `${root[0]}: LocalNodeClient intersects Pick<OtherClient, "a">, which is not a client type the parity check can read`,
    "SDK client type VoiceClient must be declared once under packages/sdk/src, found 2",
  ]);
  assert.deepEqual(discoverSdkOperations("", [root]).findings.slice(0, 1), [
    "SDK client roots could not be parsed",
  ]);
});

void test("discovers the current SDK clients from the SDK's feature bindings", () => {
  const discovered = discoverSdkOperations(
    readSource("packages/sdk/src/feature-bindings/feature-bindings.ts"),
    currentSdkFiles(),
  );
  assert.deepEqual(discovered.findings, []);
  assert.equal(
    new Set(discovered.operations).size,
    discovered.operations.length,
  );
  [
    "callVoiceOrchestratorTool",
    "confirmHarnessInstall",
    "createBoardTask",
    "call",
  ].forEach((operation) => {
    assert.ok(discovered.operations.includes(operation), operation);
  });
});

/** The registry sources the check reads, copied so a test may break one. */
const PARITY_FIXTURE_PATHS = [
  "AGENTS.md",
  "README.md",
  "package.json",
  "apps/cli/src",
  "apps/desktop/src-tauri/src/node/node_methods.rs",
  "apps/web/src/surface/placements.generated.json",
  "packages/protocol/src",
  "packages/sdk/src",
  "scripts/dev/environment.mjs",
  "scripts/lib/testing/git-fixture-environment.mjs",
  "scripts/lib/process.mjs",
  "scripts/quality/registry/registry-parity.mjs",
  "services/node/src/application/handlers/feature-handlers.ts",
];

/**
 * Runs the copied check's CLI, whose root is the copy.
 * @param {string} root
 */
const runCopiedParity = (root) => {
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts/quality/registry/registry-parity.mjs")],
    { encoding: "utf8" },
  );
  const report =
    /** @type {{ ok: boolean; findings: ReadonlyArray<string>; warnings: ReadonlyArray<string> }} */ (
      JSON.parse(result.stdout)
    );
  return { report, status: result.status };
};

/** @param {(root: string) => void} run */
const withParityCopy = (run) => {
  withTemporary((root) => {
    PARITY_FIXTURE_PATHS.forEach((path) => {
      cpSync(join(repositoryRoot, path), join(root, path), {
        recursive: true,
      });
    });
    const copied = runCopiedParity(root);
    assert.equal(copied.status, 0);
    assert.equal(copied.report.ok, true);
    assert.deepEqual(copied.report.warnings, currentReport().report.warnings);
    run(root);
  });
};

/** @param {string} root @param {string} path @param {(source: string) => string} change */
const rewrite = (root, path, change) => {
  const before = readFileSync(join(root, path), "utf8");
  const after = change(before);
  assert.notEqual(after, before);
  writeFileSync(join(root, path), after);
};

void test("exits 1 when an operation file is missing from its feature list", () => {
  withParityCopy((root) => {
    rewrite(root, "packages/protocol/src/board/feature.ts", (source) =>
      source.replace(
        /(_FEATURE_OPERATIONS = \[[\s\S]*?)\n {2}BOARD_TASK_PLAN_OPERATION,/u,
        "$1",
      ),
    );
    const finding =
      "packages/protocol/src/board/operations/task/plan.ts: BOARD_TASK_PLAN_OPERATION is not registered in packages/protocol/src/board/feature.ts";
    const { report } = inspectRegistryParity({ root });
    assert.equal(report.ok, false);
    assert.ok(report.findings.includes(finding));
    const copied = runCopiedParity(root);
    assert.equal(copied.status, 1);
    assert.equal(copied.report.ok, false);
    assert.ok(copied.report.findings.includes(finding));
  });
});

void test("exits 1 when an SDK client leaves the bound client type", () => {
  withParityCopy((root) => {
    rewrite(root, "packages/sdk/src/client/local-node-client.ts", (source) =>
      source.replace(/^ {2}BoardClient &\n/mu, ""),
    );
    const copied = runCopiedParity(root);
    assert.equal(copied.status, 1);
    assert.equal(copied.report.ok, false);
    assert.ok(
      copied.report.findings.includes(
        "SDK LocalNodeClient is missing createBoardTask",
      ),
    );
  });
});

void test("exits 1 when a bound SDK client's source is gone", () => {
  withParityCopy((root) => {
    [
      "packages/sdk/src/agent-permission/agent-permission.ts",
      "packages/sdk/src/interaction/interaction.ts",
      "packages/sdk/src/presentation/client.ts",
    ].forEach((path) => {
      rmSync(join(root, path));
    });
    const copied = runCopiedParity(root);
    assert.equal(copied.status, 1);
    assert.equal(copied.report.ok, false);
    [
      "AgentPermissionClient",
      "InteractionClient",
      "PresentationClient",
    ].forEach((name) => {
      const finding = `SDK client type ${name} must be declared once under packages/sdk/src, found 0`;
      assert.ok(copied.report.findings.includes(finding), finding);
    });
  });
});

void test("parses compile-time feature operations", () => {
  assert.deepEqual(parseFeatureOperations(featureOperationFixture), [
    {
      agentAccess: "human-only",
      cli: false,
      commandId: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      loopbackOnly: false,
      method: "voice.orchestrator.tool.call",
      mobile: false,
      nodeHandler: "voice",
      paired: false,
      personConfirms: false,
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
      sdkClient: "voice-orchestrator",
      sdkOperation: "callVoiceOrchestratorTool",
      sessionTool: true,
      voice: true,
    },
  ]);
});

void test("parses a projection with no agent exposure or Session tool, and a Session tool a person confirms", () => {
  const [bare] = parseFeatureOperations(
    featureOperationFixture
      .replace(/agent: \{[^}]*\},/u, "")
      .replace(/session: \{[^}]*\},/u, ""),
  );
  assert.equal(bare?.agentAccess, "unsupported");
  assert.equal(bare?.sessionTool, false);
  const [proposed] = parseFeatureOperations(
    featureOperationFixture.replace(
      "session: {",
      'session: { confirmedBy: "person",',
    ),
  );
  assert.equal(proposed?.personConfirms, true);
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

void test("parses the paired and loopback-only fields of a projection", () => {
  const [operation] = parseFeatureOperations(
    featureOperationFixture.replace(
      "mobile: false,",
      "loopbackOnly: true,\n        mobile: false,",
    ),
  );
  assert.equal(operation?.loopbackOnly, true);
  assert.equal(operation?.paired, false);
  assert.deepEqual(
    parseFeatureOperations(
      featureOperationFixture.replace("paired: false,", ""),
    ),
    [],
  );
});

const GAP_REASONS = [
  "access-setup",
  "desktop-app",
  "node-internal",
  "pending-ask",
  "release-disabled",
  "secret-entry",
];

/**
 * The findings for `hold.list` with these surfaces and these rows of the table.
 * @param {Partial<Pick<FeatureOperation, "cli" | "paired">>} fields
 * @param {ReadonlyArray<Pick<SurfaceGap, "ask" | "reason">>} [rows]
 */
const surfaceGapFindings = (fields, rows = []) =>
  inspectSurfaceGaps(
    [{ cli: true, method: "hold.list", paired: true, ...fields }],
    rows.map((row) => ({ ...row, method: "hold.list" })),
    GAP_REASONS,
  );

void test("reads the fixed list of surface gap reasons from the type that owns it", () => {
  assert.deepEqual(
    parseSurfaceGapReasons(readSource(SURFACE_GAPS_SOURCE)),
    GAP_REASONS,
  );
  assert.deepEqual(
    parseSurfaceGapReasons('// type MaiaSurfaceGapKind = "pending-ask";\n'),
    [],
  );
});

void test("parses the rows of the surface gaps table", () => {
  const source = [
    "export const MAIA_SURFACE_GAPS = [",
    '  ["hold.list", "pending-ask", "SP-R7"],',
    '  // ["hold.show", "node-internal"],',
    "  [",
    '    "node.shutdown",',
    '    "desktop-app",',
    "  ],",
    "] as const satisfies readonly MaiaSurfaceGapRow[];",
    'const other = [["hold.clear", "node-internal"]];',
  ].join("\n");
  assert.deepEqual(parseSurfaceGaps(source), [
    { ask: "SP-R7", method: "hold.list", reason: "pending-ask" },
    { ask: false, method: "node.shutdown", reason: "desktop-app" },
  ]);
  assert.deepEqual(parseSurfaceGaps("export const OTHER = [];"), []);
  assert.equal(currentSurfaceGaps().length > 0, true);
});

void test("B3: names an operation that misses a surface without a reason", () => {
  assert.deepEqual(surfaceGapFindings({}), []);
  assert.deepEqual(surfaceGapFindings({ cli: false }), [
    "Surface parity: hold.list has no CLI command and names no reason: add a row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts) with a reason (access-setup, desktop-app, node-internal, pending-ask, release-disabled, secret-entry), or give it the surface",
  ]);
  assert.deepEqual(surfaceGapFindings({ paired: false }), [
    "Surface parity: hold.list is not callable by a paired browser and names no reason: add a row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts) with a reason (access-setup, desktop-app, node-internal, pending-ask, release-disabled, secret-entry), or give it the surface",
  ]);
  assert.match(
    surfaceGapFindings({ cli: false, paired: false })[0] ?? "",
    /hold\.list has no CLI command and is not callable by a paired browser and names no reason/u,
  );
});

void test("B3: accepts a listed reason, with or without its ask", () => {
  assert.deepEqual(
    surfaceGapFindings({ cli: false }, [
      { ask: false, reason: "node-internal" },
    ]),
    [],
  );
  assert.deepEqual(
    surfaceGapFindings({ paired: false }, [
      { ask: "SP-R12", reason: "pending-ask" },
    ]),
    [],
  );
});

void test("B3: names a reason outside the list, a malformed ask and a pending reason with no ask", () => {
  assert.deepEqual(
    surfaceGapFindings({ cli: false }, [{ ask: false, reason: "later" }]),
    [
      'Surface parity: hold.list names the reason "later", which is not in the list: use one of access-setup, desktop-app, node-internal, pending-ask, release-disabled, secret-entry in its row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)',
    ],
  );
  assert.deepEqual(
    surfaceGapFindings({ cli: false }, [
      { ask: "SP-12", reason: "secret-entry" },
    ]),
    [
      'Surface parity: hold.list names the ask "SP-12": write it as SP-R<n> in its row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)',
    ],
  );
  assert.deepEqual(
    surfaceGapFindings({ cli: false }, [{ ask: false, reason: "pending-ask" }]),
    [
      'Surface parity: hold.list is pending an ask and names none: add "SP-R<n>" as the third value of its row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)',
    ],
  );
});

void test("B3: names a row left for an operation that has both surfaces", () => {
  assert.deepEqual(
    surfaceGapFindings({}, [{ ask: "SP-R1", reason: "pending-ask" }]),
    [
      "Surface parity: hold.list has a CLI command and is callable by a paired browser: remove its stale row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)",
    ],
  );
});

void test("B3: names an operation with more than one row and a row for no registered operation", () => {
  const row = { ask: /** @type {const} */ (false), reason: "node-internal" };
  assert.deepEqual(surfaceGapFindings({ cli: false }, [row, row]), [
    "Surface parity: hold.list has 2 rows: keep one row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)",
  ]);
  assert.deepEqual(
    inspectSurfaceGaps([], [{ ...row, method: "hold.gone" }], GAP_REASONS),
    [
      "Surface parity: hold.gone is not a registered operation: remove its stale row of MAIA_SURFACE_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)",
    ],
  );
});

void test("B3: every current operation that misses a surface names a listed reason", () => {
  const operations = currentFeatureOperations();
  const method =
    operations.find((operation) => !operation.cli || !operation.paired)
      ?.method ?? "";
  assert.notEqual(method, "");
  const gaps = currentSurfaceGaps();
  assert.deepEqual(inspectSurfaceGaps(operations, gaps, GAP_REASONS), []);
  const [finding, ...rest] = inspectSurfaceGaps(
    operations,
    gaps.filter((gap) => gap.method !== method),
    GAP_REASONS,
  );
  assert.deepEqual(rest, []);
  assert.equal(
    finding?.startsWith(`Surface parity: ${method} `) === true &&
      finding.includes(" names no reason: add a row of MAIA_SURFACE_GAPS"),
    true,
  );
});

/**
 * The B4 findings for `hold.list` with these fields and these rows.
 * @param {Partial<Pick<FeatureOperation, "agentAccess" | "cli" | "desktop" | "sessionTool">>} fields
 * @param {ReadonlyArray<string>} [kinds] one row per kind
 */
const agentGapFindings = (fields, kinds = []) =>
  inspectAgentToolGaps(
    [
      {
        agentAccess: "unsupported",
        cli: true,
        desktop: false,
        method: "hold.list",
        sessionTool: false,
        ...fields,
      },
    ],
    kinds.map((kind) => ({ kind, method: "hold.list" })),
  );

const AGENT_GAPS_ROW =
  "row of MAIA_AGENT_TOOL_GAPS (packages/protocol/src/feature/testing/surface-gaps.ts)";

void test("parses the agent tool gaps table", () => {
  const source = [
    'type MaiaAgentToolGapKind = "pending" | "person-surface";',
    "export const MAIA_AGENT_TOOL_GAPS = [",
    '  ["hold.list", "pending"],',
    '  // ["hold.show", "pending"],',
    '  ["voice.pi.relay.preview", "person-surface"],',
    "] as const satisfies readonly MaiaAgentToolGapRow[];",
  ].join("\n");
  assert.deepEqual(parseAgentToolGaps(source), [
    { kind: "pending", method: "hold.list" },
    { kind: "person-surface", method: "voice.pi.relay.preview" },
  ]);
});

void test("B4: names a person's operation that has no agent tool and no named exception", () => {
  assert.deepEqual(agentGapFindings({}), [
    `Agent tool parity: hold.list is a person's operation with no Session tool and no named exception: give it a Session tool in its descriptor, mark its agent exposure human-only with the reason, or add a ${AGENT_GAPS_ROW} with its kind`,
  ]);
  assert.deepEqual(
    agentGapFindings({ cli: false, desktop: "reviewed" }).length,
    1,
  );
  assert.deepEqual(agentGapFindings({ agentAccess: "eligible" }).length, 1);
});

void test("B4: accepts a Session tool, a human-only exposure, a named row, or no person surface", () => {
  assert.deepEqual(agentGapFindings({ sessionTool: true }), []);
  assert.deepEqual(agentGapFindings({ agentAccess: "human-only" }), []);
  assert.deepEqual(agentGapFindings({}, ["pending"]), []);
  assert.deepEqual(agentGapFindings({ cli: false }), []);
});

void test("B4: names a stale or repeated row", () => {
  assert.deepEqual(agentGapFindings({ sessionTool: true }, ["pending"]), [
    `Agent tool parity: hold.list needs no row: remove its stale ${AGENT_GAPS_ROW}`,
  ]);
  assert.deepEqual(
    agentGapFindings({ agentAccess: "human-only" }, ["pending"]),
    [
      `Agent tool parity: hold.list needs no row: remove its stale ${AGENT_GAPS_ROW}`,
    ],
  );
  assert.deepEqual(agentGapFindings({}, ["pending", "pending"]), [
    `Agent tool parity: hold.list has 2 rows: keep one ${AGENT_GAPS_ROW}`,
  ]);
});

void test("B4: every current person's operation has a Session tool or a named exception, and Sessions read their routines", () => {
  const operations = currentFeatureOperations();
  const gaps = parseAgentToolGaps(readSource(SURFACE_GAPS_SOURCE));
  assert.deepEqual(inspectAgentToolGaps(operations, gaps), []);
  assert.deepEqual(
    operations
      .filter(({ method }) => method.startsWith("routine."))
      .filter(({ sessionTool }) => sessionTool)
      .map(({ method }) => method),
    ["routine.list", "routine.show", "routine.runs"],
  );
  // Agent proposes, person confirms: covered by a Session tool, not a row.
  assert.deepEqual(
    operations
      .filter(({ personConfirms }) => personConfirms)
      .map(({ method }) => method),
    [
      "session.fork.preview",
      "session.switch.preview",
      "session.git.ship.preview",
      "pr.merge.preview",
    ],
  );
});

/** A placements file whose `live` map holds these operations. @param {ReadonlyArray<string>} live */
const placementsFixture = (live) =>
  JSON.stringify({
    live: Object.fromEntries(live.map((id) => [id, ["shell/place.tsx"]])),
    named: {},
    proposed: {},
  });

/** @param {ReadonlyArray<string>} live */
const inspectWithPlacements = (live) =>
  inspectRegistryParity({
    placements: parseWebPlacements(placementsFixture(live)),
  });

void test("the inventory holds one surface row per registry operation", () => {
  const { report } = inspectRegistryParity({ placements: "absent" });
  assert.deepEqual(
    report.operations.map((row) => row.operationId),
    currentFeatureOperations().map((operation) => operation.method),
  );
  assert.deepEqual(
    report.operations.find((row) => row.operationId === "node.shutdown"),
    {
      ask: false,
      cliUsages: [],
      loopbackOnly: false,
      operationId: "node.shutdown",
      paired: false,
      reason: "desktop-app",
      sdkMethod: "shutdown",
    },
  );
  const status = report.operations.find(
    (row) => row.operationId === "node.status",
  );
  assert.equal(status?.cliUsages.includes("maia status"), true);
  assert.deepEqual(
    [status?.paired, status?.reason, status?.ask],
    [true, false, false],
  );
});

void test("only the inventory output carries the surface rows", () => {
  const { report } = inspectRegistryParity({ placements: "absent" });
  assert.equal(
    report.operations.some((row) => row.sdkMethod === "call"),
    true,
  );
  assert.equal(
    report.operations.some((row) => row.loopbackOnly && row.ask !== false),
    true,
  );
  assert.equal(
    serializeRegistryParityReport(report, true).includes('"operations"'),
    true,
  );
  assert.equal(
    serializeRegistryParityReport(report, false).includes('"operations"'),
    false,
  );
});

void test("B1: fails naming a web-called operation that has no CLI usage", () => {
  const { findings, report } = inspectWithPlacements([
    "node.shutdown",
    "node.status",
    "session.attach",
    "session.gone",
  ]);
  assert.deepEqual(findings, [
    "Surface parity: the web calls node.shutdown, which has no CLI command: add a leaf naming it to the command tree (apps/cli/src/<feature>/tree/tree.ts), or move the web to an operation that has one",
    "Surface parity: the web calls session.gone, which has no CLI command: add a leaf naming it to the command tree (apps/cli/src/<feature>/tree/tree.ts), or move the web to an operation that has one",
  ]);
  assert.equal(report.ok, false);
  assert.deepEqual(report.notices, []);
});

void test("B1: passes when every web-called operation has a CLI usage", () => {
  const { findings, report } = inspectWithPlacements([
    "node.status",
    "session.attach",
  ]);
  assert.deepEqual(findings, []);
  assert.equal(report.ok, true);
  assert.deepEqual(registryParityDiagnostics(report), []);
});

void test("B2: warns about a web-called operation on the generic SDK call and still passes", () => {
  const generic =
    currentReport().report.operations.find(
      (row) => row.sdkMethod === "call" && row.cliUsages.length > 0,
    )?.operationId ?? "";
  assert.notEqual(generic, "");
  const { findings, report } = inspectWithPlacements([generic, "node.status"]);
  const warning = `Surface parity: the web reaches ${generic} through the generic SDK call: add a typed SDK method and bind it as sdk.operation in its descriptor`;
  assert.deepEqual(findings, []);
  assert.equal(report.ok, true);
  assert.deepEqual(report.warnings, [warning]);
  assert.deepEqual(registryParityDiagnostics(report), [`warning: ${warning}`]);
  assert.equal(
    serializeRegistryParityReport(report, false).includes('"warnings":["'),
    true,
  );
});

void test("says that B1 and B2 were skipped when the web placements file is absent", () => {
  withTemporary((root) => {
    assert.equal(readWebPlacements(root), "absent");
    const { findings, report } = inspectRegistryParity({
      placements: readWebPlacements(root),
    });
    assert.deepEqual(findings, []);
    assert.equal(report.ok, true);
    assert.deepEqual(report.notices, [WEB_PLACEMENTS_ABSENT_NOTICE]);
    assert.deepEqual(registryParityDiagnostics(report), [
      `notice: Surface parity: B1 (a CLI command for every operation the web calls) and B2 (a typed SDK method for each) were skipped because ${WEB_PLACEMENTS_SOURCE} is absent`,
    ]);
  });
});

/** @param {string} root @param {string} content */
const writePlacements = (root, content) => {
  const directory = join(root, "apps/web/src/surface");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "placements.generated.json"), content);
};

void test("reads the operations the web calls from its placements file", () => {
  withTemporary((root) => {
    writePlacements(root, placementsFixture(["session.list", "node.status"]));
    assert.deepEqual(readWebPlacements(root), {
      live: ["node.status", "session.list"],
    });
  });
});

void test("fail-closes on a web placements file it cannot read", () => {
  withTemporary((root) => {
    [
      "{",
      "[]",
      '{"live":{}}',
      '{"live":{"a.b":"c"},"named":{},"proposed":{}}',
    ].forEach((content) => {
      writePlacements(root, content);
      assert.equal(readWebPlacements(root), "invalid");
    });
    const { findings, report } = inspectRegistryParity({
      placements: readWebPlacements(root),
    });
    assert.deepEqual(findings, [
      `${WEB_PLACEMENTS_SOURCE}: could not be read as { live, named, proposed }, each a map of operation id to files; regenerate it with the web app's map script`,
    ]);
    assert.equal(report.ok, false);
    const file = join(root, WEB_PLACEMENTS_SOURCE);
    rmSync(file);
    symlinkSync(join(root, "elsewhere.json"), file);
    assert.equal(readWebPlacements(root), "invalid");
  });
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

const claimed =
  "const result = yield* resumeSession({\n  ...input,\n  ...(parent === undefined ? {} : { parent }),\n});\n";
const raw =
  'reach("session.resume", { ...input, parent: { children, sessionId } });\n';

void test("a client source that sends a resume with a parent claim outside the SDK resume path is a finding", () => {
  const refusedIn = [
    ["apps/cli/src/session/commands.ts", claimed],
    ["apps/cli/src/mcp/routing.ts", raw],
    ["packages/client-core/src/cockpit/cockpit.ts", claimed],
    // The web and client UI sources, and a script, are client sources too.
    ["apps/web/src/session/resume.tsx", claimed],
    ["apps/client/src/session/resume.js", claimed],
    ["scripts/dev/resume.mjs", raw],
  ].map(([path = "", content = ""]) => {
    const findings = inspectResumeClaim(path, content);
    assert.deepEqual(inspectSnapshotContent(path, content), findings);
    return findings.filter((finding) => finding.includes("resumeSupervised"))
      .length;
  });
  assert.deepEqual(refusedIn, [1, 1, 1, 1, 1, 1]);
});

const byHand =
  'const body = JSON.stringify({ payload: { method: "session.resume", parameters }, kind: "request" });\n';
const forged =
  "client.resumeSession({ ...input, parent: mine as SupervisedResumeClaim }, options);\n";

void test("a resume request built by hand (a raw fetch body) and a cast that forges the claim are findings: the signature of resumeSession reaches neither", () => {
  assert.deepEqual(
    [
      ["apps/web/src/session/resume.ts", byHand],
      ["packages/client-core/src/cockpit/cockpit.ts", forged],
      [
        "apps/web/src/session/resume.ts",
        "const claim = mine as SupervisedResumeClaim;\n",
      ],
    ].map(([path = "", content = ""]) =>
      inspectResumeClaim(path, content).map((finding) =>
        finding.slice(path.length + 2, finding.indexOf(";")),
      ),
    ),
    [
      [
        "a session.resume request is built by hand outside packages/sdk/src/client/",
      ],
      [
        "session.resume is sent with a parent claim outside packages/sdk/src/session-supervision/",
        "a value is cast to SupervisedResumeClaim outside packages/sdk/src/session-supervision/",
      ],
      [
        "a value is cast to SupervisedResumeClaim outside packages/sdk/src/session-supervision/",
      ],
    ],
  );
});

void test("the SDK resume path, a Node's own sources and a resume with no claim are no finding", () => {
  const allowed = [
    // The SDK client builds the request, the supervised path makes the claim, and a Node's answer names its method.
    ["packages/sdk/src/client/effect.ts", byHand],
    ["packages/sdk/src/session-supervision/effect.ts", forged],
    [
      "apps/cli/src/session/spawn/testing/supervised-fleet.ts",
      'return { method: "session.resume", session };\n',
    ],
    ["services/node/src/routine/runner/launcher.ts", byHand],
    ["packages/sdk/src/session-supervision/effect.ts", claimed],
    ["apps/cli/src/session/commands.test.ts", claimed],
    ["apps/cli/src/session/commands.ts", "resumeSession(parameters, options);"],
    [
      "apps/cli/src/mcp/routing.ts",
      'reach("session.resume", resumed);\nconst parent = read(input);\n',
    ],
    [
      "apps/cli/src/session/commands.ts",
      "// resumeSession({ parent })\nconst { resumeSession } = dependencies;\n",
    ],
  ].flatMap(([path = "", content = ""]) => inspectResumeClaim(path, content));
  assert.deepEqual(allowed, []);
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
  assert.equal(Buffer.byteLength(inventory, "utf8") <= 512 * 1024, true);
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

void test("scans an extension's folder like the other workspace containers", () => {
  withTemporary((root) => {
    mkdirSync(join(root, "extensions/maia/board/views"), { recursive: true });
    writeFileSync(
      join(root, "extensions/maia/board/views/board.json"),
      `${"x".repeat(MAXIMUM_SCAN_FILE_BYTES + 8)}\n`,
    );
    const { findings } = inspectRegistryParity({ root });
    assert.equal(
      findings.some(
        (finding) =>
          finding.includes("extensions/maia/board/views/board.json") &&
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

void test("scans 12000 files and fail-closes at one file more", () => {
  assert.equal(MAXIMUM_SCAN_FILES, 12_000);
  assert.equal(stopsAtTheFileBound(MAXIMUM_SCAN_FILES), false);
  assert.equal(stopsAtTheFileBound(MAXIMUM_SCAN_FILES + 1), true);
});

void test("skips the build output of a web app, its dev server, its static export and the task runner", () => {
  withTemporary((root) => {
    [".next", ".next-dev", ".turbo", "out"].forEach((folder) => {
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

void test("skips the iOS shell's generated native projects, not its module", () => {
  withTemporary((root) => {
    ["ios/Pods", "android", "modules/maia-shell/ios"].forEach((folder) => {
      mkdirSync(join(root, "apps", "client", folder), { recursive: true });
      writeFileSync(
        join(root, "apps", "client", folder, "generated.yml"),
        `${"x".repeat(MAXIMUM_SCAN_FILE_BYTES + 8)}\n`,
      );
    });
    const { findings } = inspectRegistryParity({ root });
    assert.deepEqual(
      findings.filter((finding) => finding.includes("apps/client/")),
      [
        "apps/client/modules/maia-shell/ios/generated.yml: scanned file exceeds the per-file bound",
      ],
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

const GAPS_FILE = "packages/protocol/src/feature/testing/surface-gaps.ts";
const SURFACE_KINDS = "MAIA_SURFACE_GAP_KINDS";

/**
 * The G1 findings for one kind of the surface gap table on this UTC day.
 * @param {Partial<GapKindPolicy>} fields
 * @param {string} [today]
 */
const kindFindings = (fields, today = "2026-12-12") =>
  inspectGapKindPolicies(
    [
      {
        decision: false,
        kind: "pending-ask",
        owner: "Node maintainers",
        review: "2027-01-11",
        ...fields,
      },
    ],
    SURFACE_KINDS,
    today,
  );

/** A kind table with a quoted, a commented, an unquoted and a wrapped kind, and another table. */
const KIND_TABLE_SOURCE = [
  "export const MAIA_SURFACE_GAP_KINDS = {",
  '  "access-setup": { decision: "D-230, D-340", owner: "Node maintainers" },',
  '  // "later": { owner: "nobody", review: "2099-01-01" },',
  '  pending: { owner: "Node maintainers", review: "2027-01-11" },',
  '  "release-disabled": {',
  '    owner: "release maintainers",',
  '    review: "2027-01-11",',
  "  },",
  "} as const satisfies MaiaGapKindPolicies;",
  'const OTHER = { "node-internal": { owner: "x" } };',
].join("\n");

void test("G1: parses the owner and the decision or review day of each gap kind", () => {
  const source = KIND_TABLE_SOURCE;
  assert.deepEqual(parseGapKindPolicies(source, SURFACE_KINDS), [
    {
      decision: "D-230, D-340",
      kind: "access-setup",
      owner: "Node maintainers",
      review: false,
    },
    {
      decision: false,
      kind: "pending",
      owner: "Node maintainers",
      review: "2027-01-11",
    },
    {
      decision: false,
      kind: "release-disabled",
      owner: "release maintainers",
      review: "2027-01-11",
    },
  ]);
  assert.deepEqual(
    parseGapKindPolicies(source, "MAIA_AGENT_TOOL_GAP_KINDS"),
    [],
  );
});

void test("G1: every current gap kind names an owner and its decision or review day", () => {
  const source = readSource(GAPS_FILE);
  const surface = parseGapKindPolicies(source, SURFACE_KINDS);
  const agent = parseGapKindPolicies(source, "MAIA_AGENT_TOOL_GAP_KINDS");
  assert.deepEqual(
    surface.map((policy) => policy.kind),
    parseSurfaceGapReasons(source),
  );
  assert.deepEqual(
    agent.map((policy) => policy.kind),
    ["access-setup", "pending", "person-surface"],
  );
  assert.deepEqual(
    [...surface, ...agent]
      .filter((policy) => policy.review !== false)
      .map((policy) => policy.kind),
    ["pending-ask", "release-disabled", "pending"],
  );
  // Each kind on its own review day, so renewing a day keeps this test.
  [
    /** @type {const} */ ([SURFACE_KINDS, surface]),
    /** @type {const} */ (["MAIA_AGENT_TOOL_GAP_KINDS", agent]),
  ].forEach(([table, policies]) => {
    policies.forEach((policy) => {
      const today = policy.review === false ? "2026-12-12" : policy.review;
      assert.deepEqual(inspectGapKindPolicies([policy], table, today), []);
    });
  });
});

void test("G1: a temporary kind passes through its review day and fails the day after", () => {
  assert.deepEqual(kindFindings({}, "2027-01-11"), []);
  assert.deepEqual(kindFindings({}, "2027-01-12"), [
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" was due for review on 2027-01-11 (today is 2027-01-12 UTC): its owner, Node maintainers, closes its rows or sets the next review day, at most 90 days ahead, in ${GAPS_FILE}`,
  ]);
});

void test("G1: a review day lies at most 90 days ahead", () => {
  assert.deepEqual(kindFindings({ review: "2027-03-12" }), []);
  assert.deepEqual(kindFindings({ review: "2027-03-13" }), [
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" names the review day 2027-03-13, more than 90 days after today (2026-12-12 UTC): set one at most 90 days ahead in ${GAPS_FILE}`,
  ]);
});

void test("G1: names a malformed or missing review day of a temporary kind", () => {
  ["2027-02-30", "2027-1-11", "2027-01-11T00:00:00Z", ""].forEach((review) => {
    assert.deepEqual(kindFindings({ review }), [
      `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" names the review day "${review}", which is not a real UTC day: write it as YYYY-MM-DD in ${GAPS_FILE}`,
    ]);
  });
  ["pending", "release-disabled"].forEach((kind) => {
    assert.deepEqual(kindFindings({ kind, review: false }), [
      `Gap review: MAIA_SURFACE_GAP_KINDS kind "${kind}" is temporary and names no review day: give it review: "YYYY-MM-DD" (UTC, at most 90 days ahead) in ${GAPS_FILE}`,
    ]);
  });
  assert.deepEqual(kindFindings({ decision: "D-354", review: false }), [
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" is temporary and names a decision: remove it; a decision keeps only a structural boundary in ${GAPS_FILE}`,
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" is temporary and names no review day: give it review: "YYYY-MM-DD" (UTC, at most 90 days ahead) in ${GAPS_FILE}`,
  ]);
});

void test("G1: fails closed on a malformed injected day", () => {
  assert.deepEqual(kindFindings({}, "2026-13-01"), [
    'Gap review: today "2026-13-01" is not a real UTC day',
  ]);
});

void test("G1: names a missing or personal owner", () => {
  [
    "",
    "  ",
    "user@example.com",
    "Maintainers",
    "user@example.com maintainers",
    "@handle maintainers",
    "123 maintainers",
    "Node  maintainers",
  ].forEach((owner) => {
    assert.deepEqual(kindFindings({ owner }), [
      `Gap review: MAIA_SURFACE_GAP_KINDS kind "pending-ask" names the owner "${owner}": name the maintainers role that owns it, such as "Node maintainers", in ${GAPS_FILE}`,
    ]);
  });
  assert.deepEqual(kindFindings({ owner: "release maintainers" }), []);
});

void test("G1: a structural kind names its decision and no review day", () => {
  /** @type {Pick<GapKindPolicy, "kind" | "review">} */
  const structural = { kind: "node-internal", review: false };
  assert.deepEqual(kindFindings({ ...structural, decision: "D-031" }), []);
  assert.deepEqual(
    kindFindings({ ...structural, decision: "D-230, D-340" }),
    [],
  );
  assert.deepEqual(kindFindings({ ...structural, decision: false }), [
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "node-internal" is a structural boundary and names no decision: give it decision: "D-<n>" in ${GAPS_FILE}`,
  ]);
  assert.deepEqual(kindFindings({ ...structural, decision: "D354" }), [
    `Gap review: MAIA_SURFACE_GAP_KINDS kind "node-internal" names the decision "D354": write it as "D-<n>" or "D-<n>, D-<n>" in ${GAPS_FILE}`,
  ]);
  assert.deepEqual(
    kindFindings({ ...structural, decision: "D-031", review: "2027-01-11" }),
    [
      `Gap review: MAIA_SURFACE_GAP_KINDS kind "node-internal" is a structural boundary and names a review day: remove it; the boundary stays while its decision stands, in ${GAPS_FILE}`,
    ],
  );
});

/** Sets every review day of the copied gap kinds to one fixed day. @param {string} root @param {string} day */
const fixReviewDays = (root, day) => {
  const path = join(root, GAPS_FILE);
  writeFileSync(
    path,
    readFileSync(path, "utf8").replaceAll(
      /(review: )"\d{4}-\d{2}-\d{2}"/gu,
      `$1"${day}"`,
    ),
  );
};

/** The table and kind of each G1 finding on this day. @param {string} root @param {string} today */
const overdueKinds = (root, today) =>
  inspectRegistryParity({ placements: "absent", root, today }).findings.map(
    (finding) =>
      /^Gap review: (\w+) kind "([a-z-]+)"/u
        .exec(finding)
        ?.slice(1, 3)
        .join(" "),
  );

void test("G1: the check and its CLI fail a temporary kind the day after its review", () => {
  withParityCopy((root) => {
    fixReviewDays(root, "2027-01-11");
    assert.deepEqual(overdueKinds(root, "2027-01-11"), []);
    assert.deepEqual(overdueKinds(root, "2027-01-12"), [
      "MAIA_AGENT_TOOL_GAP_KINDS pending",
      "MAIA_SURFACE_GAP_KINDS pending-ask",
      "MAIA_SURFACE_GAP_KINDS release-disabled",
    ]);
    fixReviewDays(root, "2026-01-01");
    const copied = runCopiedParity(root);
    assert.equal(copied.status, 1);
    assert.equal(copied.report.ok, false);
    assert.equal(
      copied.report.findings.filter((finding) =>
        finding.startsWith(
          'Gap review: MAIA_SURFACE_GAP_KINDS kind "release-disabled" was due for review on 2026-01-01',
        ),
      ).length,
      1,
    );
  });
});

void test("G1: fails a kind that is neither temporary nor structural, and table text no entry reads", () => {
  const source = [
    "export const MAIA_AGENT_TOOL_GAP_KINDS = {",
    '  deferred: { decision: "D-354", owner: "Node maintainers" },',
    '  "phase_2": { owner: "Node maintainers", review: "2027-01-11" },',
    "  pending: PENDING_POLICY,",
    "} as const satisfies MaiaGapKindPolicies;",
  ].join("\n");
  const policies = parseGapKindPolicies(source, "MAIA_AGENT_TOOL_GAP_KINDS");
  assert.deepEqual(
    policies.map((policy) => policy.kind),
    ["deferred", "phase_2", "pending:PENDING_POLICY"],
  );
  const neither =
    "is neither temporary (pending, pending-ask, release-disabled) nor structural (access-setup, desktop-app, node-internal, person-surface, secret-entry): use one of them, or add the kind to one of the two lists in scripts/quality/registry/registry-parity.mjs and in";
  assert.deepEqual(
    inspectGapKindPolicies(policies, "MAIA_AGENT_TOOL_GAP_KINDS", "2026-12-12"),
    [
      `Gap review: MAIA_AGENT_TOOL_GAP_KINDS kind "deferred" ${neither} ${GAPS_FILE}`,
      `Gap review: MAIA_AGENT_TOOL_GAP_KINDS kind "phase_2" ${neither} ${GAPS_FILE}`,
      `Gap review: MAIA_AGENT_TOOL_GAP_KINDS kind "pending:PENDING_POLICY" names the owner "": name the maintainers role that owns it, such as "Node maintainers", in ${GAPS_FILE}`,
      `Gap review: MAIA_AGENT_TOOL_GAP_KINDS kind "pending:PENDING_POLICY" ${neither} ${GAPS_FILE}`,
    ],
  );
});

void test("G1: an agent tool gap row names a kind of its kind table", () => {
  const kinds = parseGapKindPolicies(
    readSource(GAPS_FILE),
    "MAIA_AGENT_TOOL_GAP_KINDS",
  );
  assert.deepEqual(
    inspectAgentToolGapKinds([{ kind: "pending", method: "hold.list" }], kinds),
    [],
  );
  assert.deepEqual(
    inspectAgentToolGapKinds([{ kind: "phase-2", method: "hold.list" }], kinds),
    [
      `Agent tool parity: hold.list names the kind "phase-2", which is not in MAIA_AGENT_TOOL_GAP_KINDS: use one of access-setup, pending, person-surface in its ${AGENT_GAPS_ROW}`,
    ],
  );
});
