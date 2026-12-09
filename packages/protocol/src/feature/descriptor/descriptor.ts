import type { LocalNodeRequestMethod } from "../../local-node/node-api/index.js";

export const MAIA_FEATURE_REGISTRY_SCHEMA_VERSION = "maia.feature-registry/v1";

export type MaiaFeaturePrimitive =
  | "confirmation"
  | "message"
  | "preview"
  | "read"
  | "receipt"
  | "routine"
  | "rule"
  | "schedule"
  | "skill"
  | "task";

export type MaiaFeatureSourceReference = {
  readonly id: string;
  readonly schemaVersion: string;
  readonly sha256: `sha256:${string}`;
  readonly source?: string;
};

export type MaiaFeatureRiskPolicy = {
  /**
   * The native confirmation a person's own client (Desktop) shows before it
   * sends the operation. It does not grant or deny the coordinator principal:
   * `projections.coordinator` alone decides that.
   */
  readonly confirmation: "none" | "trusted-client-required";
  readonly effectClass:
    "external-uncertain" | "native-idempotent" | "native-reconcilable" | "none";
  readonly idempotency: "command-id" | "none" | "scope-and-tool-call-id";
  /**
   * Whether the operation records a receipt under its own method, so that
   * `receipt.list` can filter on it. Returning or reconciling another
   * operation's receipt (`receipt`, `receiptMethod`) is a separate fact.
   */
  readonly ownReceipt: boolean;
  readonly receipt: "none" | "reconciles" | "required";
  readonly receiptMethod?: "session.create" | "turn.send";
  readonly releaseQualified: boolean;
  readonly revisionGuard: boolean;
  readonly risk: "consequential" | "destructive" | "read" | "reversible";
};

export type MaiaFeatureSdkBinding = {
  readonly client: "local-node" | "voice-orchestrator";
  readonly operation: string;
};

export type MaiaFeatureVoiceActionBinding = readonly [
  action: string,
  method: LocalNodeRequestMethod,
  sdkOperation: string,
  releaseQualified: boolean,
];

/**
 * One MCP tool for an external coordinator (Claude Code, Codex) and the
 * coordinator principal's authorization allowlist entry: a person-facing
 * description and the tool's `readOnly` and `destructive` hints. Its input
 * schema comes from the operation's private request schema.
 */
export type MaiaFeatureCoordinatorTool = {
  readonly description: string;
  readonly destructive: boolean;
  readonly readOnly: boolean;
  /**
   * The request parameter that names the Session the tool changes, directly
   * (`sessionId`) or through one of its turns (`turnId`). The Node refuses
   * the coordinator when that Session has host authority (D-340); a request
   * that omits an optional one changes no Session. A tool that is not a read
   * and takes either parameter states it; the registry test fails one that
   * does not.
   */
  readonly target?: "sessionId" | "turnId";
};

/**
 * The groups a Session's tools load by. The `session-tool` scope holds each
 * group's reach and summary and must name every one of them.
 */
export type MaiaFeatureSessionToolGroup =
  | "board"
  | "browser"
  | "children"
  | "core"
  | "fork"
  | "goals"
  | "inbox"
  | "mailbox"
  | "pages"
  | "project"
  | "pulls"
  | "queue"
  | "routines"
  | "runtime"
  | "secrets"
  | "spawn"
  | "triggers";

/**
 * One MCP tool of a Session's own credential: the whole entry a tool needs
 * beside its operation. The Node shows the tool with its `group`, by facts it
 * owns about the Session, and the Session's role alone decides whether a call
 * runs (`SESSION_ROLE_OPERATIONS`). The name comes from the operation ID and
 * the input schema from the request schema.
 */
export type MaiaFeatureSessionTool = {
  /** `person`: the call stores a proposal a person confirms from their inbox, and the description says so. */
  readonly confirmedBy?: "person";
  /** What a Session reads; without one, the coordinator tool's description. */
  readonly description?: string;
  /** The destructive hint; without one, the coordinator tool's, and `false` with neither. */
  readonly destructive?: boolean;
  readonly group: MaiaFeatureSessionToolGroup;
  /** `children`: the Node keeps every call to the Session's own child Sessions, and the description says so. */
  readonly reach?: "children";
  /** The `readOnly` hint; without one, the coordinator tool's, and `false` with neither. */
  readonly readOnly?: boolean;
};

/**
 * Whether an Agent definition may request the operation. `eligible` operations
 * are the reviewed requests; every other value says in one line why not,
 * either a person performs or confirms the operation or no Agent tool exists
 * for it yet. This is request eligibility, not an implemented tool or an
 * execution grant.
 */
export type MaiaFeatureAgentExposure =
  | { readonly access: "eligible" }
  | {
      readonly access: "human-only" | "unsupported";
      readonly reason: string;
    };

export type MaiaFeatureExposurePolicy = {
  readonly agent: MaiaFeatureAgentExposure;
  /** The CLI has a leaf for this operation; its command tree owns the path and grammar. */
  readonly cli: boolean;
  /** `false`: no coordinator tool, and the Node refuses the coordinator principal. */
  readonly coordinator: false | MaiaFeatureCoordinatorTool;
  readonly desktop: "reviewed-renderer-local-node" | false;
  /**
   * Served on loopback alone, never on the private-network listener (D-230,
   * D-340): access setup, which could widen who reaches the Node, and every
   * request that carries a secret value in, which would cross the network in
   * cleartext (D-238). The registry test fails a request whose schema holds
   * a secret field without it.
   */
  readonly loopbackOnly?: true;
  readonly mobile: "sdk-client" | false;
  /**
   * Kept from the paired reader role although it reads: an operator
   * credential alone reaches it. A read that tells a credential about the host
   * beyond the Node's own records (the folders on its disk) sets it, since
   * a reader credential may be a bot's (D-355).
   */
  readonly operatorOnly?: true;
  /**
   * A paired client's credential may call it, as far as its role allows: the
   * reader role holds the read operations, the operator role every one.
   * `false` keeps it away from both roles, for access setup changes and for
   * any operation nobody has reviewed for a paired client. A paired client
   * reads pairings and reach: neither lists a code, credential or digest.
   */
  readonly paired: boolean;
  /** Absent: a Session's tool list never names the operation. */
  readonly session?: MaiaFeatureSessionTool;
  readonly voice:
    | false
    | {
        readonly bindings: readonly MaiaFeatureVoiceActionBinding[];
        readonly tool: string;
      };
};

export type MaiaFeatureOperationDescriptor = {
  readonly method: LocalNodeRequestMethod;
  readonly nodeHandler: string;
  readonly policy: MaiaFeatureRiskPolicy;
  readonly primitives: readonly MaiaFeaturePrimitive[];
  readonly projections: MaiaFeatureExposurePolicy;
  /** `false` marks a method with no SDK operation; the Node refuses it until a release enables it. */
  readonly sdk: false | MaiaFeatureSdkBinding;
};

export type MaiaFeatureDescriptor = {
  readonly contributions: {
    readonly routines: readonly MaiaFeatureSourceReference[];
    readonly rules: readonly MaiaFeatureSourceReference[];
    readonly schedules: readonly MaiaFeatureSourceReference[];
    readonly skills: readonly MaiaFeatureSourceReference[];
  };
  readonly id: string;
  readonly operations: readonly MaiaFeatureOperationDescriptor[];
  readonly schemaVersion: `maia.feature/${string}/v${number}`;
};

export const defineMaiaFeature = <const TFeature extends MaiaFeatureDescriptor>(
  feature: TFeature,
): TFeature => feature;

/** A feature with no versioned contributions, named by reference in declarations. */
export type MaiaOperationsFeature<
  TId extends string,
  TOperations extends readonly MaiaFeatureOperationDescriptor[],
> = {
  readonly contributions: {
    readonly routines: readonly [];
    readonly rules: readonly [];
    readonly schedules: readonly [];
    readonly skills: readonly [];
  };
  readonly id: TId;
  readonly operations: TOperations;
  readonly schemaVersion: `maia.feature/${TId}/v1`;
};
