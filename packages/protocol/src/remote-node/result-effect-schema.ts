import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { VENDOR_EXECUTOR_IDS } from "../executor/index.js";
import { nodeUpdateStateEffectSchema } from "../node-update/effect-schema.js";

import {
  MAX_REMOTE_NODE_KEEP_RELEASES,
  MAX_REMOTE_NODES,
  MIN_REMOTE_NODE_KEEP_RELEASES,
  REMOTE_NODE_SCHEMA_VERSION,
  remoteNodeNameEffectSchema,
  remoteNodePathEffectSchema,
  remoteNodeProfileEffectSchema,
  remoteNodeRealPathEffectSchema,
  remoteNodeReleaseIdEffectSchema,
  remoteNodeSha256EffectSchema,
  remoteNodeSshHostEffectSchema,
} from "./request-effect-schema.js";

/** The receipt target kind of a registered remote Node. */
export const REMOTE_NODE_AGGREGATE_TYPE = "remote_node";

const text = (maximum: number) =>
  Schema.String.check(Schema.isMaxLength(maximum));
const code = Schema.String.check(Schema.isPattern(/^[a-z][a-z_]{0,63}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const unitName = Schema.String.check(
  Schema.isPattern(/^maia-node-[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.service$/u),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const keep = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_REMOTE_NODE_KEEP_RELEASES,
    minimum: MIN_REMOTE_NODE_KEEP_RELEASES,
  }),
);
const executorName = Schema.Literals(VENDOR_EXECUTOR_IDS);

/** A binary pinned on the host: its path and its digest. */
const pinnedBinary = Schema.Struct({
  path: remoteNodePathEffectSchema,
  sha256: remoteNodeSha256EffectSchema,
});

/**
 * One vendor executor on the host. `path` is the directory entry the Node's
 * PATH finds, `realPath` the file it runs; a script also pins its Node.js
 * `interpreter`. An unavailable executor says why.
 */
export const remoteNodeExecutorEffectSchema = Schema.Struct({
  executor: executorName,
  interpreter: Schema.optional(pinnedBinary),
  path: Schema.optional(remoteNodePathEffectSchema),
  realPath: Schema.optional(remoteNodeRealPathEffectSchema),
  reason: Schema.optional(text(512)),
  sha256: Schema.optional(remoteNodeSha256EffectSchema),
  source: Schema.Literals(["discovered", "override"]),
  state: Schema.Literals(["available", "unavailable"]),
});

export const remoteNodeBlockerEffectSchema = Schema.Struct({
  code,
  message: text(1024),
  remedy: Schema.optional(text(1024)),
});

/** What the probe observed on the host; it changes nothing there. */
export const remoteNodeHostFactsEffectSchema = Schema.Struct({
  activeRelease: Schema.optional(remoteNodeReleaseIdEffectSchema),
  arch: text(64),
  distro: text(256),
  home: text(512),
  kernel: text(128),
  landlockAbi: Schema.optional(count),
  linger: text(64),
  os: text(64),
  root: text(512),
  rootState: Schema.Literals(["absent", "empty", "foreign", "maia", "symlink"]),
  systemdVersion: Schema.optional(count),
  user: text(64),
});

const executorChange = Schema.Struct({
  executor: executorName,
  from: Schema.optional(pinnedBinary),
  to: Schema.optional(pinnedBinary),
});

/** The install plan a person confirms; `planDigest` covers every detail of it. */
export const remoteNodeInstallPlanEffectSchema = Schema.Struct({
  /** The release's `maia` CLI worker MCP launches, first on the unit's PATH. */
  cli: pinnedBinary,
  executorChanges: Schema.Array(executorChange).check(Schema.isMaxLength(2)),
  executors: Schema.Array(remoteNodeExecutorEffectSchema).check(
    Schema.isMaxLength(2),
  ),
  keep,
  launcherPath: remoteNodePathEffectSchema,
  maiaVersion: text(64),
  mode: Schema.Literals(["install", "reinstall", "upgrade"]),
  /** The unit's PATH: the release's bin, the pinned binaries' directories, the runtime, system directories. */
  path: text(4096),
  previousRelease: Schema.optional(remoteNodeReleaseIdEffectSchema),
  profile: remoteNodeProfileEffectSchema,
  prune: Schema.Struct({
    releases: Schema.Array(remoteNodeReleaseIdEffectSchema).check(
      Schema.isMaxLength(16),
    ),
    runtimes: Schema.Array(remoteNodeReleaseIdEffectSchema).check(
      Schema.isMaxLength(16),
    ),
  }),
  releaseId: remoteNodeReleaseIdEffectSchema,
  root: remoteNodePathEffectSchema,
  runtimeId: remoteNodeReleaseIdEffectSchema,
  unitName,
  uploadBytes: count,
});

/** An installed Node names its root and unit; a registered one has neither. */
const originMatches = (value: {
  readonly origin?: "registered";
  readonly root?: string;
  readonly unitName?: string;
}) =>
  value.origin === "registered"
    ? value.root === undefined && value.unitName === undefined
    : value.root !== undefined && value.unitName !== undefined;

/**
 * A remote Node in the registry. `installing` and `removing` are running on
 * this Node now; `install_failed` and `remove_failed` carry the error;
 * `removed` keeps the record, so the name and its receipts stay readable.
 * Origin `registered` is a running Node registered without an install;
 * without an origin, this Node installed it. `update` is what the updater on
 * this machine says about the Node; `node.remote.list` sets it and no other
 * operation does.
 */
export const remoteNodeRecordEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  error: Schema.optional(Schema.Struct({ code, message: text(2048) })),
  executors: Schema.Array(remoteNodeExecutorEffectSchema).check(
    Schema.isMaxLength(2),
  ),
  host: remoteNodeSshHostEffectSchema,
  installedAt: Schema.optional(recordedAtEffectSchema),
  launcherPath: remoteNodePathEffectSchema,
  maiaVersion: Schema.optional(text(64)),
  name: remoteNodeNameEffectSchema,
  origin: Schema.optional(Schema.Literal("registered")),
  profile: remoteNodeProfileEffectSchema,
  releaseId: Schema.optional(remoteNodeReleaseIdEffectSchema),
  /** What an uninstall left on the host: sign-ins and, without purge, state. */
  remaining: Schema.optional(
    Schema.Array(text(512)).check(Schema.isMaxLength(64)),
  ),
  revision: aggregateRevisionEffectSchema,
  root: Schema.optional(remoteNodePathEffectSchema),
  schemaVersion: Schema.Literal(REMOTE_NODE_SCHEMA_VERSION),
  state: Schema.Literals([
    "installing",
    "ready",
    "install_failed",
    "removing",
    "removed",
    "remove_failed",
  ]),
  unitName: Schema.optional(unitName),
  update: Schema.optional(nodeUpdateStateEffectSchema),
  updatedAt: recordedAtEffectSchema,
}).check(Schema.makeFilter(originMatches));

/**
 * What a register records from the Node's greeting. `planDigest` covers it,
 * so a Node that restarted or changed since the preview refuses the
 * confirmation.
 */
export const remoteNodeRegisterPlanEffectSchema = Schema.Struct({
  host: remoteNodeSshHostEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  launcherPath: remoteNodePathEffectSchema,
  maiaVersion: text(64),
  profile: remoteNodeProfileEffectSchema,
});

const target = {
  host: remoteNodeSshHostEffectSchema,
  profile: remoteNodeProfileEffectSchema,
};

const issued = {
  actorId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digest,
  issuedAt: recordedAtEffectSchema,
  proof,
};
const forward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);

export const remoteNodeInstallPreviewResultEffectSchema = Schema.Union([
  Schema.Struct({
    commandId: protocolIdentifierEffectSchema,
    method: Schema.Literal("node.remote.install.preview"),
    state: Schema.Literal("probing"),
  }),
  Schema.Struct({
    blockers: Schema.Array(remoteNodeBlockerEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
    commandId: protocolIdentifierEffectSchema,
    facts: remoteNodeHostFactsEffectSchema,
    method: Schema.Literal("node.remote.install.preview"),
    state: Schema.Literal("blocked"),
  }),
  Schema.Struct({
    ...issued,
    commandId: protocolIdentifierEffectSchema,
    method: Schema.Literal("node.remote.install.preview"),
    name: remoteNodeNameEffectSchema,
    plan: remoteNodeInstallPlanEffectSchema,
    planDigest: digest,
    state: Schema.Literal("ready"),
  }).check(Schema.makeFilter(forward)),
]);

export const remoteNodeRegisterPreviewResultEffectSchema = Schema.Struct({
  ...issued,
  commandId: protocolIdentifierEffectSchema,
  method: Schema.Literal("node.remote.register.preview"),
  name: remoteNodeNameEffectSchema,
  plan: remoteNodeRegisterPlanEffectSchema,
  planDigest: digest,
}).check(Schema.makeFilter(forward));

const confirmed = {
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  node: remoteNodeRecordEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const receiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: string;
  readonly node: { readonly name: string };
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === REMOTE_NODE_AGGREGATE_TYPE &&
  value.receipt.target.id === value.node.name;

export const remoteNodeRegisterConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("node.remote.register.confirm"),
}).check(Schema.makeFilter(receiptMatches));

export const remoteNodeInstallConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("node.remote.install.confirm"),
}).check(Schema.makeFilter(receiptMatches));

/**
 * The registered Nodes, and what the updater says about this machine's own
 * Node, which no registry record describes. A Node that composes no updater
 * sends no update state at all.
 */
export const remoteNodeListResultEffectSchema = Schema.Struct({
  local: Schema.optional(
    Schema.Struct({ update: Schema.optional(nodeUpdateStateEffectSchema) }),
  ),
  method: Schema.Literal("node.remote.list"),
  nodes: Schema.Array(remoteNodeRecordEffectSchema).check(
    Schema.isMaxLength(MAX_REMOTE_NODES),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.nodes.map((node) => node.name)).size === value.nodes.length,
  ),
);

export const remoteNodeRemovePreviewResultEffectSchema = Schema.Struct({
  ...issued,
  ...target,
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  method: Schema.Literal("node.remote.remove.preview"),
  name: remoteNodeNameEffectSchema,
  origin: Schema.optional(Schema.Literal("registered")),
  purge: Schema.Boolean,
  root: Schema.optional(remoteNodePathEffectSchema),
  unitName: Schema.optional(unitName),
}).check(Schema.makeFilter(forward), Schema.makeFilter(originMatches));

export const remoteNodeRemoveConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("node.remote.remove.confirm"),
}).check(Schema.makeFilter(receiptMatches));

export const remoteNodeResultEffectSchema = Schema.Union([
  remoteNodeInstallPreviewResultEffectSchema,
  remoteNodeInstallConfirmResultEffectSchema,
  remoteNodeListResultEffectSchema,
  remoteNodeRegisterPreviewResultEffectSchema,
  remoteNodeRegisterConfirmResultEffectSchema,
  remoteNodeRemovePreviewResultEffectSchema,
  remoteNodeRemoveConfirmResultEffectSchema,
]);
