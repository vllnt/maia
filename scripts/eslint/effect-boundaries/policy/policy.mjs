/**
 * The single owner of the Effect boundary rules' documentation anchors and
 * their allow-list of boundary adapters (R0b EF2).
 */

/**
 * A thin adapter that lifts a native, framework or vendor API into Effect.
 * `allows` names the exact `rule/messageId` capabilities it may use; every
 * other rule still applies to it.
 * @typedef {Readonly<{
 *   adapter: string;
 *   allows: ReadonlyArray<string>;
 *   files: ReadonlyArray<string>;
 *   reason: string;
 * }>} BoundaryAdapter
 */

const asyncAwait = Object.freeze([
  "promise-orchestration/asyncFunction",
  "promise-orchestration/await",
]);

/**
 * Exact files, each with the capabilities it uses today; the audit
 * fails on an allowance a file no longer needs. Expo platform adapters need
 * none yet. Mixed files (an adapter callback beside ordinary logic) stay in
 * the baseline until the adapter part moves into its own thin module.
 * @type {ReadonlyArray<BoundaryAdapter>}
 */
const boundaryAdapters = [
  {
    adapter: "Event journal",
    allows: ["event-journal-reads/eventJournalTable"],
    files: [
      "services/node/src/events/append.ts",
      "services/node/src/events/list.ts",
      "services/node/src/events/retention/limits.ts",
      "services/node/src/events/retention/prune.ts",
      "services/node/src/events/read.ts",
      "services/node/src/storage/journal/observation-commits.ts",
    ],
    reason:
      "The events module owns every read and write of the journal tables; the observation-commit trigger watches the same table for appends.",
  },
  {
    adapter: "Event journal count after a restore",
    allows: ["event-journal-reads/eventJournalTable"],
    files: ["services/node/src/remote/host/written-query.ts"],
    reason:
      "The restore script counts the journal rows a rolled-back release wrote, in a database whose unit is stopped. It runs on the host's pinned runtime, outside any Node process, so the events module cannot serve it; the query only reads.",
  },
  {
    adapter: "SQLite transaction",
    allows: ["immediate-transaction/immediateTransaction"],
    files: ["services/node/src/storage/transaction/transaction.ts"],
    reason:
      "The one helper that begins, commits and rolls back a synchronous node:sqlite write transaction.",
  },
  {
    adapter: "Store SQLite adapter",
    allows: ["sqlite-type-import/typeImport"],
    files: [
      "services/node/src/storage/transaction/before-commit.ts",
      "services/node/src/storage/transaction/transaction.ts",
    ],
    reason:
      "The store's SQLite adapter: the one Node module that imports node:sqlite, today its types alone. Every other importer sits in the lint-policy baseline, which never grows; a test pins these two files.",
  },
  {
    adapter: "Private-group write rule",
    allows: ["write-mask/inlineMask"],
    files: [
      "services/node/src/runtime/process/resource/launch/private-group.ts",
    ],
    reason:
      "ownershipProblem() is the one rule for who may write a path: the user, root, and the user's private group (umask 002). Every other inline group or other write mask sits in the lint-policy baseline, which never grows.",
  },
  {
    adapter: "SDK Promise facade",
    allows: asyncAwait,
    files: ["packages/sdk/src/voice/orchestrator.ts"],
    reason:
      "The public SDK API and its MaiaTransport contract return Promises and take AbortSignal, and must not expose Effect types (packages/sdk/AGENTS.md).",
  },
  {
    adapter: "SDK Promise facade",
    allows: ["raw-globals/fetch"],
    files: ["packages/sdk/src/node/http/fetch.ts"],
    reason:
      "The public NodeApiTransportOptions.fetch option takes a WHATWG fetch and defaults to the platform's own; this module only reads that default, and the Effect transport lifts each call.",
  },
  {
    adapter: "SDK public errors",
    allows: ["error-classes/errorClass"],
    files: [
      "packages/sdk/src/request/client-error/client-error.ts",
      "packages/sdk/src/voice/orchestrator.ts",
    ],
    reason:
      "MaiaClientError and VoiceOrchestratorClientError reject public Promises; a tagged error would put Effect types in the public declarations.",
  },
  {
    adapter: "Pi adapters",
    allows: asyncAwait,
    files: [
      "packages/agent/src/extensions/process/extension.ts",
      "packages/agent/src/extensions/question/extension.ts",
      "packages/agent/src/runtime/runtime.ts",
    ],
    reason:
      "Pi's session factories, tool execute callbacks and event handlers take or return Promises; these files hold nothing else. The managed worker and the agent runner mix Pi calls with Maia-owned lifecycle and dispatch, so they stay in the baseline.",
  },
  {
    adapter: "Pi adapters",
    allows: ["restricted-imports/fileSystem"],
    files: ["packages/agent/src/extensions/question/worktree-guard.ts"],
    reason:
      "Pi's tool_call handler must answer before Pi runs the tool, and a path stays inside the worktree only once its links resolve; the agent package has no Effect platform layer for FileSystem, so this guard reads real paths with node:fs and does nothing else.",
  },
  {
    adapter: "Secure filesystem",
    allows: ["restricted-imports/secureFileSystem"],
    files: [
      "apps/cli/src/team-workspace/terminal.ts",
      "packages/agent/src/extensions/goal/extension.ts",
      "packages/agent/src/extensions/tasks/extension.ts",
      "packages/agent/src/resources/resources.ts",
      "packages/sdk/src/node/discovery/credential.ts",
      "packages/sdk/src/node/discovery/descriptor.ts",
      "packages/sdk/src/node/discovery/private-files.ts",
      "services/node/src/configuration/filesystem.ts",
      "services/node/src/connection/gateway/key-read.ts",
      "services/node/src/connection/gateway/key-write.ts",
      "services/node/src/connection/system/vendor-cli/config-file.ts",
      "services/node/src/events/cursor/key.ts",
      "services/node/src/execution/file-reader/file-reader.ts",
      "services/node/src/execution/worktree-git-adapter/worktree-git-adapter.ts",
      "services/node/src/harness/codex/probe/probe.ts",
      "services/node/src/harness/installed/resolver.ts",
      "services/node/src/harness/pi-managed/session-launch.ts",
      "services/node/src/harness/pi-rpc/contract/artifact.ts",
      "services/node/src/harness/pi-rpc/runtime-probe/probe.ts",
      "services/node/src/harness/pi-rpc/session-open.ts",
      "services/node/src/integration-authorization/claude-code-executable.ts",
      "services/node/src/project-workspace/repository/inspector.ts",
      "services/node/src/provider/pool-store.ts",
      "services/node/src/release/disk/free-space.ts",
      "services/node/src/runtime/instance-lock/connection-descriptor.ts",
      "services/node/src/runtime/instance-lock/instance-lock.ts",
      "services/node/src/runtime/instance-lock/local-credential.ts",
      "services/node/src/runtime/instance-lock/profile-paths.ts",
      "services/node/src/runtime/process/resource/launch/artifacts/managed-pi-artifact.ts",
      "services/node/src/runtime/process/resource/launch/artifacts/skills-package-inspect.ts",
      "services/node/src/runtime/process/resource/launch/authority/authority.ts",
      "services/node/src/runtime/process/resource/launch/darwin-vouch-policy.ts",
      "services/node/src/runtime/process/resource/native-host/artifact/artifact.ts",
      "services/node/src/runtime/process/resource/native-host/unix/posix-bootstrap.ts",
      "services/node/src/secret-store/credentials/credential-files.ts",
      "services/node/src/secret-store/credentials/marker.ts",
      "services/node/src/session/admission/host.ts",
      "services/node/src/session/worktree/files/bounded-read.ts",
      "services/node/src/session/worktree/files/files.ts",
      "services/node/src/session/worktree/files/handle.ts",
      "services/node/src/storage/database/file/files.ts",
      "services/node/src/team-workspace/authority.ts",
      "services/node/src/telemetry/rotating-file-writer.ts",
    ],
    reason:
      "Each imports a node:fs primitive Effect's FileSystem lacks: a no-follow open and its raw descriptors (the CLI's controlling terminal streams), lstat, bigint descriptor identity, a directory handle or the executable access check. Its plain operations still count against it.",
  },
  {
    adapter: "Synchronous procfs read",
    allows: ["restricted-imports/fileSystem"],
    files: ["services/node/src/monotonic-clock/read-text-now.ts"],
    reason:
      "The suspend-aware clock ends each sample with a read after which no fiber waits. Effect's FileSystem completes through the event loop, where a suspend can fall between the kernel's capture and the reading's use.",
  },
  {
    adapter: "Worker folder resolver",
    allows: [
      "restricted-imports/fileSystem",
      "restricted-imports/secureFileSystem",
    ],
    files: ["services/node/src/harness/worker-folders/worker-folders.ts"],
    reason:
      "Claude's file-tool guard decides inside a synchronous hook, and Effect's FileSystem has no native real path, no bigint device and inode, and no per-name link walk. Codex's folder trust and the worker sandboxes compare the spelling the file system stores, which only fs.realpath.native returns; this file only reads link targets and file identities with node:fs and lifts its checks into Effect.",
  },
  {
    adapter: "Agent context file read",
    allows: [
      "restricted-imports/fileSystem",
      "restricted-imports/secureFileSystem",
    ],
    files: ["packages/agent/src/resources/agents-files.ts"],
    reason:
      "The standalone agent resolves its resource plan with no platform layer: the package depends on no Effect platform package. This file lifts the real-path check and the no-follow, bounded read of each AGENTS.md from one open file into Effect at once.",
  },
  {
    adapter: "Node API HTTP server",
    allows: ["restricted-imports/http"],
    files: [
      "services/node/src/admin-monitor/service/listener.ts",
      "services/node/src/runtime/node-api/server.ts",
    ],
    reason:
      "The hardened loopback servers (header deadlines, bounded writes) stay on node:http until an Effect HttpServer matches them (EF1 audit).",
  },
  {
    adapter: "Pinned webhook connector",
    allows: ["restricted-imports/http"],
    files: ["services/node/src/webhooks/transport/connector.ts"],
    reason:
      "Effect's FetchHttpClient takes a fetch but offers no fixed-address lookup, so one connector on node:http and node:https connects to the validated address while the name stays the Host and TLS server name (D-203).",
  },
  {
    adapter: "Model proxy listener and pinned upstream",
    allows: ["restricted-imports/http"],
    files: ["services/node/src/model-proxy/node-http.ts"],
    reason:
      "The model proxy streams each SSE chunk to its loopback client as it arrives and connects to the upstream address it resolved and checked, with the name kept as the Host and TLS server name; Effect's FetchHttpClient offers no fixed-address lookup, and the Node has no Effect HttpServer implementation. Its policy stays in proxy.ts.",
  },
  {
    adapter: "Process proxy setting",
    allows: ["restricted-imports/http"],
    files: ["services/node/src/settings/network.ts"],
    reason:
      "The platform fetch behind every Effect HttpClient of the Node reads its proxy from one process-wide setting, and node:http holds the only API that sets it at run time (setGlobalProxyFromEnv); nothing here serves or sends HTTP.",
  },
  {
    adapter: "Session browser network gate",
    allows: ["restricted-imports/http"],
    files: ["services/node/src/browser/network/proxy.ts"],
    reason:
      "The browser's loopback forward proxy answers HTTP CONNECT and splices the raw socket to the address the gate checked, which Effect's HttpServer cannot serve; the gate's policy stays in gate.ts (BROWSER-1).",
  },
  {
    adapter: "Native process host",
    allows: ["restricted-imports/childProcess"],
    files: [
      "services/node/src/runtime/process/resource/native-host/unix/posix-bootstrap.ts",
      "services/node/src/runtime/process/resource/native-host/windows-bootstrap.ts",
      "services/node/src/runtime/process/resource/tree/owned-tree.ts",
    ],
    reason:
      "The Node's own process host spawns and supervises the native helper and process trees with descriptor-level control.",
  },
].map((entry) =>
  Object.freeze({
    ...entry,
    allows: Object.freeze([...entry.allows]),
    files: Object.freeze([...entry.files]),
  }),
);

export const effectBoundariesPolicy = Object.freeze({
  anchors: Object.freeze({
    adapters: "boundary-adapters",
    ambientReads: "ambient-reads",
    baseline: "baseline",
    console: "logging-and-output",
    errors: "typed-errors",
    globals: "timers-and-fetch",
    harness: "harness-literals",
    imports: "restricted-imports",
    journal: "event-journal",
    loops: "long-lived-loops",
    moduleState: "module-state",
    promises: "promise-orchestration",
    sqliteImports: "sqlite-imports",
    sqlRows: "sql-row-assertion",
    transactions: "immediate-transactions",
    writeMasks: "write-masks",
  }),
  boundaryAdapters: Object.freeze(boundaryAdapters),
  document: "docs/contributing/effect.mdx",
});

/**
 * @typedef {"adapters" | "ambientReads" | "baseline" | "console" | "errors"
 *   | "globals" | "harness" | "imports" | "journal" | "loops" | "moduleState" | "promises" | "sqlRows" | "sqliteImports" | "transactions" | "writeMasks"} EffectAnchor
 */

/** @param {EffectAnchor} anchor */
export const effectLink = (anchor) =>
  `${effectBoundariesPolicy.document}#${effectBoundariesPolicy.anchors[anchor]}`;

/** `rule/messageId` capabilities the adapter files may use, by repository path. */
const allowances = boundaryAdapters.reduce((byFile, { allows, files }) => {
  files.forEach((file) => {
    byFile.set(file, new Set([...(byFile.get(file) ?? []), ...allows]));
  });
  return byFile;
}, /** @type {Map<string, Set<string>>} */ (new Map()));

/** @param {string} file @param {string} capability */
export const isAllowedCapability = (file, capability) =>
  allowances.get(file)?.has(capability) ?? false;
