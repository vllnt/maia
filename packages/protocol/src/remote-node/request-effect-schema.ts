import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../envelope/effect-schema.js";

export const REMOTE_NODE_SCHEMA_VERSION = "maia.remote-node/v1";
/** The registry holds at most 64 remote Nodes, removed ones included. */
export const MAX_REMOTE_NODES = 64;
/** A long-polled remote operation waits at most this long per request. */
export const MAX_REMOTE_NODE_WAIT_MS = 4000;
export const MIN_REMOTE_NODE_KEEP_RELEASES = 2;
export const MAX_REMOTE_NODE_KEEP_RELEASES = 8;

/** A registered Node's name: what `--node <name>` addresses. */
export const REMOTE_NODE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/u;
/** An SSH destination: a host alias, a name or `user@host`; never an option. */
export const REMOTE_NODE_SSH_HOST_PATTERN = /^(?!-)[A-Za-z0-9._@-]{1,253}$/u;
const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const SEGMENT = String.raw`(?!\.{1,2}(?:/|$))[A-Za-z0-9._-]{1,128}`;
/** `~/<dir>` or an absolute path of plain names, as the remote install takes it. */
const ROOT_PATTERN = new RegExp(
  String.raw`^(?:~/|/)${SEGMENT}(?:/${SEGMENT})*$`,
  "u",
);
/** An absolute path of plain names on the remote host. */
export const REMOTE_NODE_PATH_PATTERN = new RegExp(
  String.raw`^/${SEGMENT}(?:/${SEGMENT})*$`,
  "u",
);
/** A file a remote binary resolves to: plain names, `@` and `+` too (npm scopes). */
const REAL_SEGMENT = String.raw`(?!\.{1,2}(?:/|$))[A-Za-z0-9._@+-]{1,255}`;
export const REMOTE_NODE_REAL_PATH_PATTERN = new RegExp(
  String.raw`^/${REAL_SEGMENT}(?:/${REAL_SEGMENT})*$`,
  "u",
);
/** A local absolute path: printable, no control characters. */
const LOCAL_PATH_PATTERN = /^\/[^\p{Cc}]{0,4095}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export const remoteNodeNameEffectSchema = Schema.String.check(
  Schema.isPattern(REMOTE_NODE_NAME_PATTERN),
);
export const remoteNodeSshHostEffectSchema = Schema.String.check(
  Schema.isPattern(REMOTE_NODE_SSH_HOST_PATTERN),
);
export const remoteNodeProfileEffectSchema = Schema.String.check(
  Schema.isPattern(PROFILE_PATTERN),
);
export const remoteNodeRootEffectSchema = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(ROOT_PATTERN),
);
export const remoteNodePathEffectSchema = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.isPattern(REMOTE_NODE_PATH_PATTERN),
);
export const remoteNodeRealPathEffectSchema = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(REMOTE_NODE_REAL_PATH_PATTERN),
);
export const remoteNodeLocalPathEffectSchema = Schema.String.check(
  Schema.isPattern(LOCAL_PATH_PATTERN),
);
export const remoteNodeSha256EffectSchema = Schema.String.check(
  Schema.isPattern(SHA256_PATTERN),
);
export const remoteNodeReleaseIdEffectSchema = Schema.String.check(
  Schema.isPattern(RELEASE_ID_PATTERN),
);
const keep = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_REMOTE_NODE_KEEP_RELEASES,
    minimum: MIN_REMOTE_NODE_KEEP_RELEASES,
  }),
);
const waitMs = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_REMOTE_NODE_WAIT_MS, minimum: 0 }),
);
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

/** Where a Node lives on its host, and optional executor binaries to pin. */
const target = {
  claudeBin: Schema.optional(remoteNodePathEffectSchema),
  codexBin: Schema.optional(remoteNodePathEffectSchema),
  host: remoteNodeSshHostEffectSchema,
  profile: remoteNodeProfileEffectSchema,
  root: remoteNodeRootEffectSchema,
};

/** The install's exact inputs; the preview's confirmation binds each. */
const install = {
  ...target,
  commandId: protocolIdentifierEffectSchema,
  keep,
  name: remoteNodeNameEffectSchema,
  nodeRuntime: remoteNodeLocalPathEffectSchema,
  /** The release manifest; absent, the installed release of the version the Node runs. */
  release: Schema.optional(remoteNodeLocalPathEffectSchema),
};

/** A running Node to register: its host, its name and where its bridge is. */
const register = {
  commandId: protocolIdentifierEffectSchema,
  host: remoteNodeSshHostEffectSchema,
  /** The bridge launcher; absent, install's layout under the remote HOME. */
  launcherPath: Schema.optional(remoteNodePathEffectSchema),
  name: remoteNodeNameEffectSchema,
  /** The profile the Node must greet as; absent, any (`default` for the layout). */
  profile: Schema.optional(remoteNodeProfileEffectSchema),
};

const remove = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revision,
  name: remoteNodeNameEffectSchema,
  purge: Schema.Boolean,
};

export const remoteNodeInstallPreviewParametersEffectSchema = Schema.Struct({
  ...install,
  waitMs: Schema.optional(waitMs),
});

export const remoteNodeInstallConfirmParametersEffectSchema = Schema.Struct({
  ...install,
  inputDigest: digest,
  planDigest: digest,
  proof,
  waitMs: Schema.optional(waitMs),
});

export const remoteNodeListParametersEffectSchema = Schema.Struct({
  includeRemoved: Schema.optional(Schema.Boolean),
});

export const remoteNodeRegisterPreviewParametersEffectSchema =
  Schema.Struct(register);

export const remoteNodeRegisterConfirmParametersEffectSchema = Schema.Struct({
  ...register,
  inputDigest: digest,
  planDigest: digest,
  proof,
});

export const remoteNodeRemovePreviewParametersEffectSchema =
  Schema.Struct(remove);

export const remoteNodeRemoveConfirmParametersEffectSchema = Schema.Struct({
  ...remove,
  inputDigest: digest,
  proof,
  waitMs: Schema.optional(waitMs),
});

export const remoteNodeRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.remote.install.preview"),
    parameters: remoteNodeInstallPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.install.confirm"),
    parameters: remoteNodeInstallConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.list"),
    parameters: remoteNodeListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.register.preview"),
    parameters: remoteNodeRegisterPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.register.confirm"),
    parameters: remoteNodeRegisterConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.remove.preview"),
    parameters: remoteNodeRemovePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.remote.remove.confirm"),
    parameters: remoteNodeRemoveConfirmParametersEffectSchema,
  }),
]);
