import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema as agentId } from "../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  displayNameEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import {
  EXECUTOR_IDS,
  isVendorExecutorId,
  VENDOR_EXECUTOR_IDS,
} from "../executor/index.js";
import { mcpServerNamesEffectSchema } from "../mcp-servers/effect-schema.js";
import {
  sessionEffortEffectSchema,
  supportsEffort,
} from "../session/effect-schema.js";
import { sessionToolSelectionEffectSchema } from "../session-tool/effect-schema.js";

export const AGENT_SCHEMA_VERSION = "maia.agent/v1";
export const AGENT_AGGREGATE_TYPE = "agent";
export const MAX_AGENT_PAGE_SIZE = 100;
export const MAX_AGENT_INSTRUCTION_BYTES = 16_384;

const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/** Every registered executor: the vendor CLIs and the two Pi RPC executors. */
export const agentHarnessEffectSchema = Schema.Literals([
  ...VENDOR_EXECUTOR_IDS,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
]);

/** An Agent's instruction: one non-blank text of at most 16 KiB, with no NUL. */
export const agentInstructionEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_AGENT_INSTRUCTION_BYTES),
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter(
    (value) =>
      value.trim().length > 0 &&
      new TextEncoder().encode(value).byteLength <= MAX_AGENT_INSTRUCTION_BYTES,
  ),
);

const uniqueBy = <TValue>(
  values: readonly TValue[],
  key: (value: TValue) => string,
): boolean => new Set(values.map(key)).size === values.length;

/**
 * An effort must be one the vendor documents; a model needs its gateway
 * Connection; MCP servers need a vendor CLI, whose own launch configuration
 * carries them.
 */
const validRoute = (route: {
  readonly connectionId?: string;
  readonly effort?: string;
  readonly harness: typeof agentHarnessEffectSchema.Type;
  readonly mcpServers?: readonly string[];
  readonly model?: string;
}): boolean =>
  (route.model === undefined || route.connectionId !== undefined) &&
  (route.effort === undefined || supportsEffort(route.harness, route.effort)) &&
  (route.mcpServers === undefined ||
    route.mcpServers.length === 0 ||
    isVendorExecutorId(route.harness));

/**
 * A person versions where the Agent runs, its instruction and who answers for
 * it. Placement is `local` until remote sandboxes exist. Fallback routes and
 * Skill references join the spec with the scheduler and the catalog that read
 * them.
 */
export const agentSpecEffectSchema = Schema.Struct({
  accountableActorId: id,
  connectionId: Schema.optional(id),
  effort: Schema.optional(sessionEffortEffectSchema),
  harness: agentHarnessEffectSchema,
  homeSessionId: Schema.optional(id),
  instruction: agentInstructionEffectSchema,
  managerAgentId: Schema.optional(agentId),
  /** The registered MCP servers its Sessions start with, by name. */
  mcpServers: Schema.optional(mcpServerNamesEffectSchema),
  model: Schema.optional(connectionModelIdEffectSchema),
  name: displayNameEffectSchema,
  placement: Schema.Literal("local"),
  /** The Session tool groups its Sessions start with; absent, the Node's own choice. */
  tools: Schema.optional(sessionToolSelectionEffectSchema),
}).check(
  Schema.makeFilter(validRoute, {
    expected:
      "a model only with a Connection; an effort only for a vendor executor, at a level it supports; MCP servers only for Claude Code or Codex",
  }),
);

const agentStateEffectSchema = Schema.Literals(["active", "disabled"]);

/** Revision 1 is the creation; disabling makes revision 2 or later. */
export const agentRecordEffectSchema = Schema.Struct({
  contentDigest: digest,
  createdAt: recordedAtEffectSchema,
  id: agentId,
  projectId: id,
  revision,
  schemaVersion: Schema.Literal(AGENT_SCHEMA_VERSION),
  spec: agentSpecEffectSchema,
  state: agentStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt) &&
      (value.revision !== "1" || value.createdAt === value.updatedAt) &&
      (value.state !== "disabled" || value.revision !== "1"),
  ),
);

export const agentsListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_AGENT_PAGE_SIZE, minimum: 1 }),
  ),
  projectId: id,
  state: Schema.optional(agentStateEffectSchema),
});
export const agentsListResultEffectSchema = Schema.Struct({
  items: Schema.Array(agentRecordEffectSchema).check(
    Schema.isMaxLength(MAX_AGENT_PAGE_SIZE),
  ),
  method: Schema.Literal("agents.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter((value) => uniqueBy(value.items, (item) => item.id)),
);

/**
 * Without `revision`, the current one. A Routine names an Agent: a fire that
 * creates a Session runs the current revision, and a fire that continues sends
 * to the home Session, which keeps the revision it started on.
 */
export const agentsShowParametersEffectSchema = Schema.Struct({
  agentId,
  revision: Schema.optional(revision),
});
export const agentsShowResultEffectSchema = Schema.Struct({
  agent: agentRecordEffectSchema,
  method: Schema.Literal("agents.show"),
});

/** Detection takes no parameter; any key, such as a Project, fails the schema. */
export const agentsDetectParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
const detectReason = Schema.Literals([
  "failed",
  "invalid_output",
  "output_too_large",
  "timeout",
  "unsupported",
]);
const detectPath = Schema.String.check(Schema.isBetweenLength(1, 512));
/**
 * The user-scope Skills read: `ok`, or unreadable for one bounded reason.
 * `read_denial_shared_ancestor`: Maia's protected data lies below `folder`,
 * a shared sticky folder such as `/var/tmp`, so the Node refuses to start the
 * read rather than run it unprotected.
 */
const detectScope = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok") }),
  Schema.Struct({
    reason: detectReason,
    status: Schema.Literal("unavailable"),
  }),
  Schema.Struct({
    folder: Schema.optional(detectPath),
    reason: Schema.Literal("read_denial_shared_ancestor"),
    status: Schema.Literal("unavailable"),
  }),
]);
const detectFolder = Schema.Struct({
  path: detectPath,
  scope: Schema.Literal("user"),
});
const MAX_DETECT_FOLDERS = 8;
/** Installed Claude Code and Codex with the user Skills folders that hold an installed Skill; never a Skill name or a binary path. */
export const agentsDetectResultEffectSchema = Schema.Struct({
  harnesses: Schema.Array(
    Schema.Struct({
      folders: Schema.Array(detectFolder).check(
        Schema.isMaxLength(MAX_DETECT_FOLDERS),
      ),
      found: Schema.Boolean,
      id: Schema.Literals(VENDOR_EXECUTOR_IDS),
      version: Schema.optional(
        Schema.String.check(Schema.isBetweenLength(1, 64)),
      ),
    }),
  ).check(Schema.isMaxLength(2)),
  method: Schema.Literal("agents.detect"),
  scopes: Schema.Struct({ user: detectScope }),
});

const targeted = { agentId, expectedRevision: revision };
/** A change names one exact Agent at its revision; creation names a Project. */
export const agentChangeEffectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    projectId: id,
    spec: agentSpecEffectSchema,
  }),
  Schema.Struct({
    ...targeted,
    kind: Schema.Literal("revise"),
    spec: agentSpecEffectSchema,
  }),
  Schema.Struct({ ...targeted, kind: Schema.Literal("disable") }),
]);

const change = { change: agentChangeEffectSchema, commandId: id };
const confirmation = { inputDigest: digest, proof };

export const agentsChangePreviewParametersEffectSchema = Schema.Struct(change);
export const agentsChangeConfirmParametersEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
});

/** The preview shows the Agent as it stands now (none for a creation). */
export const agentsChangePreviewResultEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
  actorId: id,
  agentId,
  current: Schema.optional(agentRecordEffectSchema),
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("agents.change.preview"),
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.issuedAt) < Date.parse(value.expiresAt) &&
      (value.change.kind === "create"
        ? value.current === undefined
        : value.change.agentId === value.agentId &&
          value.current?.id === value.agentId &&
          value.current.revision === value.change.expectedRevision),
    { expected: "a forward-timed preview of the Agent a change names" },
  ),
);

const kindMatches = (value: {
  readonly agent: typeof agentRecordEffectSchema.Type;
  readonly kind: "create" | "disable" | "revise";
}): boolean =>
  (value.kind === "disable") === (value.agent.state === "disabled") &&
  (value.kind === "create") === (value.agent.revision === "1");

export const agentsChangeConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  agent: agentRecordEffectSchema,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  kind: Schema.Literals(["create", "disable", "revise"]),
  method: Schema.Literal("agents.change.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      kindMatches(value) &&
      value.receipt.actorId === value.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === AGENT_AGGREGATE_TYPE &&
      value.receipt.target.id === value.agent.id &&
      value.receipt.aggregateRevision === value.agent.revision &&
      value.receipt.createdAt === value.agent.updatedAt,
    { expected: "a confirmed change bound to its Agent and receipt" },
  ),
);

export const agentsRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("agents.detect"),
    parameters: agentsDetectParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("agents.list"),
    parameters: agentsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("agents.show"),
    parameters: agentsShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("agents.change.preview"),
    parameters: agentsChangePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("agents.change.confirm"),
    parameters: agentsChangeConfirmParametersEffectSchema,
  }),
]);
export const agentsResultEffectSchema = Schema.Union([
  agentsDetectResultEffectSchema,
  agentsListResultEffectSchema,
  agentsShowResultEffectSchema,
  agentsChangePreviewResultEffectSchema,
  agentsChangeConfirmResultEffectSchema,
]);
