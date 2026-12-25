import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { EXECUTOR_IDS } from "../executor/index.js";

import {
  MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS,
  MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES,
} from "./policy.js";
import {
  INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  type PiRpcStoredInterpreterVersion,
} from "./version.js";

/** What an authorization covers; Claude Code, maia-agent, pi and the ACP agents share their ids with their executors. */
type IntegrationId =
  | "codex"
  | "pi-rpc"
  | typeof EXECUTOR_IDS.antigravity
  | typeof EXECUTOR_IDS.claudeCode
  | typeof EXECUTOR_IDS.grokCli
  | typeof EXECUTOR_IDS.maiaAgent
  | typeof EXECUTOR_IDS.pi;

const utf8 = new TextEncoder();

const boundedUtf8Text = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.isBetweenLength(1, maximumBytes),
    Schema.makeFilter(
      (value) =>
        !value.includes("\0") && utf8.encode(value).byteLength <= maximumBytes,
      { expected },
    ),
  );

const revisionEffectSchema = boundedUtf8Text(
  128,
  "a non-empty integration revision of at most 128 UTF-8 bytes",
).check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u));

const piRpcRevisionEffectSchema = boundedUtf8Text(
  96,
  "a non-empty Pi RPC revision of at most 96 UTF-8 bytes",
).check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u));

const authorizationRevisionEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 19),
  Schema.isPattern(/^[1-9]\d*$/u),
  Schema.makeFilter(
    (value) =>
      /^[1-9]\d*$/u.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n,
    { expected: "a positive signed 64-bit authorization revision" },
  ),
);

const filesystemIdentityEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 20),
  Schema.isPattern(/^[0-9]+$/u),
);

const piRpcUnsigned64EffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 20),
  Schema.isPattern(/^[0-9]+$/u),
  Schema.makeFilter(
    (value) =>
      /^[0-9]+$/u.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n,
    { expected: "an unsigned 64-bit decimal value" },
  ),
);

const piRpcFileIdentityEffectSchema = Schema.Struct({
  device: piRpcUnsigned64EffectSchema,
  inode: piRpcUnsigned64EffectSchema,
  sizeBytes: piRpcUnsigned64EffectSchema,
});

const sha256EffectSchema = Schema.String.check(
  Schema.isBetweenLength(64, 64),
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);

const executablePathEffectSchema = boundedUtf8Text(
  4096,
  "a non-empty absolute executable path of at most 4096 UTF-8 bytes",
).check(
  Schema.isPattern(/^\/[^\0]*$/u),
  Schema.makeFilter(
    (value) =>
      value === "/" ||
      (!value.endsWith("/") &&
        value
          .slice(1)
          .split("/")
          .every(
            (segment) => segment !== "" && segment !== "." && segment !== "..",
          )),
    { expected: "a normalized absolute executable path without dot segments" },
  ),
);

const piRpcAbsolutePathEffectSchema = executablePathEffectSchema.check(
  Schema.makeFilter((value) => value !== "/", {
    expected: "a non-root normalized absolute Pi RPC path",
  }),
);

const ownerKindsEffectSchema = Schema.Union([
  Schema.Tuple([Schema.Literal("codex-probe")]),
  Schema.Tuple([Schema.Literal("codex-session")]),
  Schema.Tuple([
    Schema.Literal("codex-probe"),
    Schema.Literal("codex-session"),
  ]),
]);

/**
 * Claude Code runs for Sessions and, once the owner approves it again, for a
 * new account's `claude auth login`; an earlier approval keeps Sessions alone.
 */
const claudeCodeOwnerKindsEffectSchema = Schema.Union([
  Schema.Tuple([Schema.Literal("claude-code-session")]),
  Schema.Tuple([
    Schema.Literal("claude-code-login"),
    Schema.Literal("claude-code-session"),
  ]),
]);

/** maia-agent runs for Sessions alone, as its own owner kind (D-447). */
const maiaAgentOwnerKindsEffectSchema = Schema.Tuple([
  Schema.Literal("maia-agent-session"),
]);

/** pi runs for Sessions alone, as its own owner kind (D-447). */
const piOwnerKindsEffectSchema = Schema.Tuple([Schema.Literal("pi-session")]);

/** antigravity runs for Sessions alone, as its own owner kind (D-447, H4). */
const antigravityOwnerKindsEffectSchema = Schema.Tuple([
  Schema.Literal("antigravity-session"),
]);

/** grok-cli runs for Sessions alone, as its own owner kind (D-447, H4). */
const grokCliOwnerKindsEffectSchema = Schema.Tuple([
  Schema.Literal("grok-cli-session"),
]);

const piRpcOwnerKindsEffectSchema = Schema.Union([
  Schema.Tuple([Schema.Literal("pi-rpc-probe")]),
  Schema.Tuple([
    Schema.Literal("pi-rpc-probe"),
    Schema.Literal("pi-rpc-session"),
  ]),
]);

const piRpcArchitectureEffectSchema = Schema.Literals(["arm64", "x64"]);

const piRpcPackageNameEffectSchema = boundedUtf8Text(
  214,
  "a Pi package name of at most 214 UTF-8 bytes",
).check(Schema.isPattern(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u));

const piRpcPackageVersionEffectSchema = boundedUtf8Text(
  128,
  "a Pi package version of at most 128 UTF-8 bytes",
).check(
  Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u),
);

const piRpcPackageClosureEntriesEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES),
);

const unsettledPermitCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS),
);

const resultIdentityFieldsFor = <const TIntegration extends IntegrationId>(
  integration: TIntegration,
) =>
  ({
    integration: Schema.Literal(integration),
    releaseQualified: Schema.Literal(false),
    schemaVersion: Schema.Literal(INTEGRATION_AUTHORIZATION_SCHEMA_VERSION),
  }) as const;

const resultIdentityFields = resultIdentityFieldsFor("codex");
const piRpcResultIdentityFields = resultIdentityFieldsFor("pi-rpc");
const claudeCodeResultIdentityFields = resultIdentityFieldsFor(
  EXECUTOR_IDS.claudeCode,
);
const maiaAgentResultIdentityFields = resultIdentityFieldsFor(
  EXECUTOR_IDS.maiaAgent,
);
const piResultIdentityFields = resultIdentityFieldsFor(EXECUTOR_IDS.pi);
const antigravityResultIdentityFields = resultIdentityFieldsFor(
  EXECUTOR_IDS.antigravity,
);
const grokCliResultIdentityFields = resultIdentityFieldsFor(
  EXECUTOR_IDS.grokCli,
);

const authorizationIdentityFields = {
  adapterVersion: revisionEffectSchema,
  executableSha256: sha256EffectSchema,
  ownerKinds: ownerKindsEffectSchema,
  planDigest: sha256EffectSchema,
  planId: protocolIdentifierEffectSchema,
  revision: authorizationRevisionEffectSchema,
  sandboxPolicyRevision: revisionEffectSchema,
  vouchPolicyRevision: revisionEffectSchema,
} as const;

const claudeCodeAuthorizationIdentityFields = {
  ...authorizationIdentityFields,
  ownerKinds: claudeCodeOwnerKindsEffectSchema,
} as const;

const maiaAgentAuthorizationIdentityFields = {
  ...authorizationIdentityFields,
  ownerKinds: maiaAgentOwnerKindsEffectSchema,
} as const;

const piAuthorizationIdentityFields = {
  ...authorizationIdentityFields,
  ownerKinds: piOwnerKindsEffectSchema,
} as const;

const antigravityAuthorizationIdentityFields = {
  ...authorizationIdentityFields,
  ownerKinds: antigravityOwnerKindsEffectSchema,
} as const;

const grokCliAuthorizationIdentityFields = {
  ...authorizationIdentityFields,
  ownerKinds: grokCliOwnerKindsEffectSchema,
} as const;

// A stored authorization names the Node release that planned it; a new plan
// always names the pinned one (the interpreter version below).
const piRpcStoredInterpreterVersions: readonly PiRpcStoredInterpreterVersion[] =
  ["24.19.0", "24.22.1", "24.24.0"];

const piRpcAuthorizationIdentityFields = {
  adapterVersion: piRpcRevisionEffectSchema,
  conversationPolicyRevision: piRpcRevisionEffectSchema,
  entryFileIdentity: piRpcFileIdentityEffectSchema,
  entrySha256: sha256EffectSchema,
  interpreterArchitecture: piRpcArchitectureEffectSchema,
  interpreterFileIdentity: piRpcFileIdentityEffectSchema,
  interpreterSha256: sha256EffectSchema,
  interpreterVersion: Schema.Literals(piRpcStoredInterpreterVersions),
  ownerKinds: piRpcOwnerKindsEffectSchema,
  packageClosureBytes: piRpcUnsigned64EffectSchema,
  packageClosureEntries: piRpcPackageClosureEntriesEffectSchema,
  packageClosureSha256: sha256EffectSchema,
  packageManifestSha256: sha256EffectSchema,
  packageName: piRpcPackageNameEffectSchema,
  packageVersion: piRpcPackageVersionEffectSchema,
  planDigest: sha256EffectSchema,
  planId: protocolIdentifierEffectSchema,
  revision: authorizationRevisionEffectSchema,
  vouchPolicyRevision: piRpcRevisionEffectSchema,
} as const;

type IntegrationAuthorizationState =
  "active" | "cleanup_unknown" | "replaced" | "revoked" | "revoking";

type AvailableAuthorizationStatusItem<TAvailable, TAuthorization> =
  | (TAvailable & {
      readonly activeUnsettledPermits: 0;
      readonly authorization: TAuthorization & {
        readonly state: "cleanup_unknown";
      };
      readonly authorizationAvailable: true;
      readonly nextAction: "inspect_cleanup_unknown";
      readonly revokingUnsettledPermits: number;
    })
  | (TAvailable & {
      readonly activeUnsettledPermits: 0;
      readonly authorization: TAuthorization & {
        readonly state: "replaced" | "revoked";
      };
      readonly authorizationAvailable: true;
      readonly nextAction: "plan_and_apply";
      readonly revokingUnsettledPermits: 0;
    })
  | (TAvailable & {
      readonly activeUnsettledPermits: 0;
      readonly authorization: TAuthorization & { readonly state: "revoking" };
      readonly authorizationAvailable: true;
      readonly nextAction: "wait_for_revocation";
      readonly revokingUnsettledPermits: number;
    })
  | (TAvailable & {
      readonly activeUnsettledPermits: number;
      readonly authorization: TAuthorization & { readonly state: "active" };
      readonly authorizationAvailable: true;
      readonly nextAction: "none";
      readonly revokingUnsettledPermits: 0;
    });

type AuthorizationStatusCorrelation = {
  readonly activeUnsettledPermits: number;
  readonly authorization: { readonly state: IntegrationAuthorizationState };
  readonly nextAction:
    | "inspect_cleanup_unknown"
    | "none"
    | "plan_and_apply"
    | "wait_for_revocation";
  readonly revokingUnsettledPermits: number;
};

const authorizationStatusIsCorrelated = (
  value: AuthorizationStatusCorrelation,
): boolean => {
  const activeZero = value.activeUnsettledPermits === 0;
  const revokingZero = value.revokingUnsettledPermits === 0;
  switch (value.authorization.state) {
    case "active":
      return value.nextAction === "none" && revokingZero;
    case "revoking":
      return activeZero && value.nextAction === "wait_for_revocation";
    case "replaced":
    case "revoked":
      return (
        activeZero && value.nextAction === "plan_and_apply" && revokingZero
      );
    case "cleanup_unknown":
      return activeZero && value.nextAction === "inspect_cleanup_unknown";
  }
};

type CorrelatedRemoveResult<TRemoveResult, TAuthorization> =
  | (TRemoveResult & {
      readonly authorization: TAuthorization & {
        readonly state: "cleanup_unknown";
      };
      readonly outcome: "cleanup_unknown";
    })
  | (TRemoveResult & {
      readonly authorization: TAuthorization & { readonly state: "revoked" };
      readonly outcome: "revoked";
    });

type RemoveResultCorrelation = {
  readonly authorization: { readonly state: IntegrationAuthorizationState };
  readonly outcome: "cleanup_unknown" | "revoked";
};

const removeResultIsCorrelated = (value: RemoveResultCorrelation): boolean =>
  value.authorization.state === value.outcome;

const authorizationEffectSchemaForStateFrom = <
  const TFields extends Schema.Struct.Fields,
  const TState extends IntegrationAuthorizationState,
>(
  fields: TFields,
  state: TState,
) =>
  Schema.Struct({
    ...fields,
    state: Schema.Literal(state),
  });

const authorizationEffectSchemaForState = <
  TState extends
    "active" | "cleanup_unknown" | "replaced" | "revoked" | "revoking",
>(
  state: TState,
) => authorizationEffectSchemaForStateFrom(authorizationIdentityFields, state);

const piRpcAuthorizationEffectSchemaForState = <
  TState extends
    "active" | "cleanup_unknown" | "replaced" | "revoked" | "revoking",
>(
  state: TState,
) =>
  authorizationEffectSchemaForStateFrom(
    piRpcAuthorizationIdentityFields,
    state,
  );

const integrationAuthorizationEffectSchemaFor = <
  const TFields extends Schema.Struct.Fields,
>(
  fields: TFields,
) => {
  const authorization = Schema.Struct({
    ...fields,
    state: Schema.Literals([
      "active",
      "revoking",
      "revoked",
      "replaced",
      "cleanup_unknown",
    ]),
  });
  type Authorization = typeof authorization.Type;
  type DiscriminatedAuthorization =
    | (Authorization & { readonly state: "active" })
    | (Authorization & { readonly state: "cleanup_unknown" })
    | (Authorization & { readonly state: "replaced" })
    | (Authorization & { readonly state: "revoked" })
    | (Authorization & { readonly state: "revoking" });
  return authorization.pipe(
    Schema.refine((_value): _value is DiscriminatedAuthorization => true, {
      expected: "an integration authorization state",
    }),
  );
};

export const integrationAuthorizationEffectSchema =
  integrationAuthorizationEffectSchemaFor(authorizationIdentityFields);

export const piRpcIntegrationAuthorizationEffectSchema =
  integrationAuthorizationEffectSchemaFor(piRpcAuthorizationIdentityFields);

export const claudeCodeIntegrationAuthorizationEffectSchema =
  integrationAuthorizationEffectSchemaFor(
    claudeCodeAuthorizationIdentityFields,
  );

const integrationSelectionParametersEffectSchemaFor = <
  const TIntegration extends IntegrationId,
>(
  integration: TIntegration,
) => Schema.Struct({ integration: Schema.Literal(integration) });

export const integrationPlanCodexParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor("codex");

const integrationApplyParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  planId: protocolIdentifierEffectSchema,
});

export const integrationApplyCodexParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusCodexParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor("codex");

const integrationRemoveParametersEffectSchemaFor = <
  const TIntegration extends IntegrationId,
>(
  integration: TIntegration,
) =>
  Schema.Struct({
    commandId: protocolIdentifierEffectSchema,
    integration: Schema.Literal(integration),
  });

export const integrationRemoveCodexParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor("codex");

export const integrationPlanPiRpcParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor("pi-rpc");

export const integrationApplyPiRpcParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusPiRpcParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor("pi-rpc");

export const integrationRemovePiRpcParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor("pi-rpc");

export const integrationPlanClaudeCodeParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.claudeCode);

export const integrationApplyClaudeCodeParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusClaudeCodeParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.claudeCode);

export const integrationRemoveClaudeCodeParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor(EXECUTOR_IDS.claudeCode);

export const integrationPlanMaiaAgentParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.maiaAgent);

export const integrationApplyMaiaAgentParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusMaiaAgentParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.maiaAgent);

export const integrationRemoveMaiaAgentParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor(EXECUTOR_IDS.maiaAgent);

export const integrationPlanPiParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.pi);

export const integrationApplyPiParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusPiParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.pi);

export const integrationRemovePiParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor(EXECUTOR_IDS.pi);

export const integrationPlanAntigravityParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.antigravity);

export const integrationApplyAntigravityParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusAntigravityParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.antigravity);

export const integrationRemoveAntigravityParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor(EXECUTOR_IDS.antigravity);

export const integrationPlanGrokCliParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.grokCli);

export const integrationApplyGrokCliParametersEffectSchema =
  integrationApplyParametersEffectSchema;

export const integrationStatusGrokCliParametersEffectSchema =
  integrationSelectionParametersEffectSchemaFor(EXECUTOR_IDS.grokCli);

export const integrationRemoveGrokCliParametersEffectSchema =
  integrationRemoveParametersEffectSchemaFor(EXECUTOR_IDS.grokCli);

const integrationPlanBytesEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES),
);

const integrationPlanResultEffectSchemaFor = <
  const TResultIdentity extends Schema.Struct.Fields,
  const TMethod extends
    | "integration.plan.antigravity"
    | "integration.plan.claude-code"
    | "integration.plan.codex"
    | "integration.plan.grok-cli"
    | "integration.plan.maia-agent"
    | "integration.plan.pi"
    | "integration.plan.pi-rpc",
  const TIntegration extends IntegrationId,
  const TTarget extends Schema.Constraint,
>(
  resultIdentity: TResultIdentity,
  method: TMethod,
  plan: { readonly integration: TIntegration; readonly target: TTarget },
) =>
  Schema.Struct({
    ...resultIdentity,
    method: Schema.Literal(method),
    plan: Schema.Struct({
      createdAt: recordedAtEffectSchema,
      expiresAt: recordedAtEffectSchema,
      integration: Schema.Literal(plan.integration),
      planBytes: integrationPlanBytesEffectSchema,
      planDigest: sha256EffectSchema,
      planId: protocolIdentifierEffectSchema,
      target: plan.target,
    }),
  });

const integrationPlanCodexTargetEffectSchema = Schema.Struct({
  adapter: Schema.Literal("codex"),
  adapterVersion: revisionEffectSchema,
  executableIdentity: Schema.Struct({
    device: filesystemIdentityEffectSchema,
    inode: filesystemIdentityEffectSchema,
    sizeBytes: filesystemIdentityEffectSchema,
  }),
  executablePath: executablePathEffectSchema,
  executableSha256: sha256EffectSchema,
  ownerKinds: ownerKindsEffectSchema,
  sandboxPolicyRevision: revisionEffectSchema,
  vouchPolicyRevision: revisionEffectSchema,
});

export const integrationPlanCodexResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    resultIdentityFields,
    "integration.plan.codex",
    { integration: "codex", target: integrationPlanCodexTargetEffectSchema },
  );

/** The approved `claude` binary: a Maia-owned copy Sessions launch by path. */
const integrationPlanClaudeCodeTargetEffectSchema = Schema.Struct({
  ...integrationPlanCodexTargetEffectSchema.fields,
  adapter: Schema.Literal(EXECUTOR_IDS.claudeCode),
  ownerKinds: claudeCodeOwnerKindsEffectSchema,
});

export const integrationPlanClaudeCodeResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    claudeCodeResultIdentityFields,
    "integration.plan.claude-code",
    {
      integration: EXECUTOR_IDS.claudeCode,
      target: integrationPlanClaudeCodeTargetEffectSchema,
    },
  );

/** The approved `maia` executable, which Sessions launch as `maia agent --rpc`. */
const integrationPlanMaiaAgentTargetEffectSchema = Schema.Struct({
  ...integrationPlanCodexTargetEffectSchema.fields,
  adapter: Schema.Literal(EXECUTOR_IDS.maiaAgent),
  ownerKinds: maiaAgentOwnerKindsEffectSchema,
});

export const integrationPlanMaiaAgentResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    maiaAgentResultIdentityFields,
    "integration.plan.maia-agent",
    {
      integration: EXECUTOR_IDS.maiaAgent,
      target: integrationPlanMaiaAgentTargetEffectSchema,
    },
  );

/** The approved `pi` executable, which Sessions launch as `pi --mode rpc`. */
const integrationPlanPiTargetEffectSchema = Schema.Struct({
  ...integrationPlanCodexTargetEffectSchema.fields,
  adapter: Schema.Literal(EXECUTOR_IDS.pi),
  ownerKinds: piOwnerKindsEffectSchema,
});

export const integrationPlanPiResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    piResultIdentityFields,
    "integration.plan.pi",
    {
      integration: EXECUTOR_IDS.pi,
      target: integrationPlanPiTargetEffectSchema,
    },
  );

/** The approved `agy` executable, which Sessions launch as `agy acp` (H4). */
const integrationPlanAntigravityTargetEffectSchema = Schema.Struct({
  ...integrationPlanCodexTargetEffectSchema.fields,
  adapter: Schema.Literal(EXECUTOR_IDS.antigravity),
  ownerKinds: antigravityOwnerKindsEffectSchema,
});

export const integrationPlanAntigravityResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    antigravityResultIdentityFields,
    "integration.plan.antigravity",
    {
      integration: EXECUTOR_IDS.antigravity,
      target: integrationPlanAntigravityTargetEffectSchema,
    },
  );

/** The approved `grok` executable, which Sessions launch as `grok agent --no-leader stdio` (H4). */
const integrationPlanGrokCliTargetEffectSchema = Schema.Struct({
  ...integrationPlanCodexTargetEffectSchema.fields,
  adapter: Schema.Literal(EXECUTOR_IDS.grokCli),
  ownerKinds: grokCliOwnerKindsEffectSchema,
});

export const integrationPlanGrokCliResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    grokCliResultIdentityFields,
    "integration.plan.grok-cli",
    {
      integration: EXECUTOR_IDS.grokCli,
      target: integrationPlanGrokCliTargetEffectSchema,
    },
  );

const piRpcFilesystemTargetEffectSchema = Schema.Struct({
  identity: piRpcFileIdentityEffectSchema,
  path: piRpcAbsolutePathEffectSchema,
  sha256: sha256EffectSchema,
});

const integrationPlanPiRpcTargetEffectSchema = Schema.Struct({
  adapter: Schema.Literal("pi-rpc"),
  adapterVersion: piRpcRevisionEffectSchema,
  conversationPolicyRevision: piRpcRevisionEffectSchema,
  entry: piRpcFilesystemTargetEffectSchema,
  interpreter: Schema.Struct({
    architecture: piRpcArchitectureEffectSchema,
    identity: piRpcFileIdentityEffectSchema,
    path: piRpcAbsolutePathEffectSchema,
    sha256: sha256EffectSchema,
    version: Schema.Literal("24.24.0"),
  }),
  ownerKinds: piRpcOwnerKindsEffectSchema,
  packageClosure: Schema.Struct({
    closureSha256: sha256EffectSchema,
    entryCount: piRpcPackageClosureEntriesEffectSchema,
    manifestFormat: Schema.Literal("maia.pi-package-closure/v1"),
    manifestSha256: sha256EffectSchema,
    packageName: piRpcPackageNameEffectSchema,
    packageRoot: piRpcAbsolutePathEffectSchema,
    packageVersion: piRpcPackageVersionEffectSchema,
    totalBytes: piRpcUnsigned64EffectSchema,
  }),
  vouchPolicyRevision: piRpcRevisionEffectSchema,
});

export const integrationPlanPiRpcResultEffectSchema =
  integrationPlanResultEffectSchemaFor(
    piRpcResultIdentityFields,
    "integration.plan.pi-rpc",
    {
      integration: "pi-rpc",
      target: integrationPlanPiRpcTargetEffectSchema,
    },
  );

const integrationApplyResultEffectSchemaFor = <
  const TResultIdentity extends Schema.Struct.Fields,
  const TAuthorization extends Schema.Constraint,
  const TMethod extends
    | "integration.apply.antigravity"
    | "integration.apply.claude-code"
    | "integration.apply.codex"
    | "integration.apply.grok-cli"
    | "integration.apply.maia-agent"
    | "integration.apply.pi"
    | "integration.apply.pi-rpc",
>(
  resultIdentity: TResultIdentity,
  authorization: TAuthorization,
  method: TMethod,
) =>
  Schema.Struct({
    ...resultIdentity,
    authorization,
    delivery: Schema.Literals(["new", "duplicate"]),
    method: Schema.Literal(method),
    outcome: Schema.Literal("applied"),
    receipt: commandReceiptEffectSchema,
  });

export const integrationApplyCodexResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    resultIdentityFields,
    authorizationEffectSchemaForState("active"),
    "integration.apply.codex",
  );

export const integrationApplyPiRpcResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    piRpcResultIdentityFields,
    piRpcAuthorizationEffectSchemaForState("active"),
    "integration.apply.pi-rpc",
  );

export const integrationApplyClaudeCodeResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    claudeCodeResultIdentityFields,
    authorizationEffectSchemaForStateFrom(
      claudeCodeAuthorizationIdentityFields,
      "active",
    ),
    "integration.apply.claude-code",
  );

export const integrationApplyMaiaAgentResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    maiaAgentResultIdentityFields,
    authorizationEffectSchemaForStateFrom(
      maiaAgentAuthorizationIdentityFields,
      "active",
    ),
    "integration.apply.maia-agent",
  );

export const integrationApplyPiResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    piResultIdentityFields,
    authorizationEffectSchemaForStateFrom(
      piAuthorizationIdentityFields,
      "active",
    ),
    "integration.apply.pi",
  );

export const integrationApplyAntigravityResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    antigravityResultIdentityFields,
    authorizationEffectSchemaForStateFrom(
      antigravityAuthorizationIdentityFields,
      "active",
    ),
    "integration.apply.antigravity",
  );

export const integrationApplyGrokCliResultEffectSchema =
  integrationApplyResultEffectSchemaFor(
    grokCliResultIdentityFields,
    authorizationEffectSchemaForStateFrom(
      grokCliAuthorizationIdentityFields,
      "active",
    ),
    "integration.apply.grok-cli",
  );

const unavailableStatusItemEffectSchema = Schema.Struct({
  authorizationAvailable: Schema.Literal(false),
  nextAction: Schema.Literal("plan_and_apply"),
  reason: Schema.Literal("no_authorization"),
});

const availableStatusItemEffectSchemaFor = <
  const TAuthorization extends Schema.Constraint,
>(
  authorization: TAuthorization,
) =>
  Schema.Struct({
    activeUnsettledPermits: unsettledPermitCountEffectSchema,
    authorization,
    authorizationAvailable: Schema.Literal(true),
    nextAction: Schema.Literals([
      "inspect_cleanup_unknown",
      "none",
      "plan_and_apply",
      "wait_for_revocation",
    ]),
    revokingUnsettledPermits: unsettledPermitCountEffectSchema,
  });

const integrationAuthorizationStatusItemEffectSchemaFor = <
  const TFields extends Schema.Struct.Fields,
>(
  authorizationIdentity: TFields,
) => {
  const authorization = integrationAuthorizationEffectSchemaFor(
    authorizationIdentity,
  );
  const available = availableStatusItemEffectSchemaFor(authorization);
  type Available = typeof available.Type;
  type AvailableStatusItem = AvailableAuthorizationStatusItem<
    Available,
    Available["authorization"]
  >;

  const correlatedAvailable = available.pipe(
    Schema.refine(
      (value): value is AvailableStatusItem =>
        authorizationStatusIsCorrelated(
          value as AuthorizationStatusCorrelation,
        ),
      { expected: "a status item consistent with its authorization state" },
    ),
  );

  return Schema.Union([correlatedAvailable, unavailableStatusItemEffectSchema]);
};

export const integrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    authorizationIdentityFields,
  );

export const piRpcIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    piRpcAuthorizationIdentityFields,
  );

export const claudeCodeIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    claudeCodeAuthorizationIdentityFields,
  );

const maiaAgentIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    maiaAgentAuthorizationIdentityFields,
  );

const piIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    piAuthorizationIdentityFields,
  );

const antigravityIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    antigravityAuthorizationIdentityFields,
  );

const grokCliIntegrationAuthorizationStatusItemEffectSchema =
  integrationAuthorizationStatusItemEffectSchemaFor(
    grokCliAuthorizationIdentityFields,
  );

const integrationStatusResultEffectSchemaFor = <
  const TResultIdentity extends Schema.Struct.Fields,
  const TStatusItem extends Schema.Constraint,
  const TMethod extends
    | "integration.status.antigravity"
    | "integration.status.claude-code"
    | "integration.status.codex"
    | "integration.status.grok-cli"
    | "integration.status.maia-agent"
    | "integration.status.pi"
    | "integration.status.pi-rpc",
>(
  resultIdentity: TResultIdentity,
  statusItem: TStatusItem,
  status: { readonly expected: string; readonly method: TMethod },
) =>
  Schema.Struct({
    ...resultIdentity,
    items: Schema.Tuple([statusItem]),
    method: Schema.Literal(status.method),
  }).check(
    Schema.makeFilter(
      (value) =>
        utf8.encode(JSON.stringify(value)).byteLength <=
        MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
      { expected: status.expected },
    ),
  );

export const integrationStatusCodexResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    resultIdentityFields,
    integrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "an integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.codex",
    },
  );

export const integrationStatusPiRpcResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    piRpcResultIdentityFields,
    piRpcIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "a Pi RPC integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.pi-rpc",
    },
  );

export const integrationStatusClaudeCodeResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    claudeCodeResultIdentityFields,
    claudeCodeIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "a Claude Code integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.claude-code",
    },
  );

export const integrationStatusMaiaAgentResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    maiaAgentResultIdentityFields,
    maiaAgentIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "a maia-agent integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.maia-agent",
    },
  );

export const integrationStatusPiResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    piResultIdentityFields,
    piIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "a pi integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.pi",
    },
  );

export const integrationStatusAntigravityResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    antigravityResultIdentityFields,
    antigravityIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "an antigravity integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.antigravity",
    },
  );

export const integrationStatusGrokCliResultEffectSchema =
  integrationStatusResultEffectSchemaFor(
    grokCliResultIdentityFields,
    grokCliIntegrationAuthorizationStatusItemEffectSchema,
    {
      expected:
        "a grok-cli integration authorization status result of at most 2048 UTF-8 bytes",
      method: "integration.status.grok-cli",
    },
  );

type IntegrationRemoveMethod =
  | "integration.remove.antigravity"
  | "integration.remove.claude-code"
  | "integration.remove.codex"
  | "integration.remove.grok-cli"
  | "integration.remove.maia-agent"
  | "integration.remove.pi"
  | "integration.remove.pi-rpc";

const integrationRemoveResultStructEffectSchemaFor = <
  const TResultIdentity extends Schema.Struct.Fields,
  const TAuthorization extends Schema.Constraint,
  const TMethod extends IntegrationRemoveMethod,
>(
  resultIdentity: TResultIdentity,
  authorization: TAuthorization,
  method: TMethod,
) =>
  Schema.Struct({
    ...resultIdentity,
    authorization,
    delivery: Schema.Literals(["new", "duplicate"]),
    invalidatedIssuedPermits: unsettledPermitCountEffectSchema,
    method: Schema.Literal(method),
    outcome: Schema.Literals(["cleanup_unknown", "revoked"]),
    receipt: commandReceiptEffectSchema,
    remainingUnsettledPermits: unsettledPermitCountEffectSchema,
  });

const integrationRemoveResultEffectSchemaFor = <
  const TResultIdentity extends Schema.Struct.Fields,
  const TAuthorizationIdentity extends Schema.Struct.Fields,
  const TMethod extends IntegrationRemoveMethod,
>(
  resultIdentity: TResultIdentity,
  authorizationIdentity: TAuthorizationIdentity,
  method: TMethod,
) => {
  const authorization = integrationAuthorizationEffectSchemaFor(
    authorizationIdentity,
  );
  const removeResult = integrationRemoveResultStructEffectSchemaFor(
    resultIdentity,
    authorization,
    method,
  );
  type RemoveResult = typeof removeResult.Type;
  type Authorization = typeof authorization.Type;
  type CorrelatedResult = CorrelatedRemoveResult<RemoveResult, Authorization>;
  return removeResult.pipe(
    Schema.refine(
      (value): value is CorrelatedResult =>
        removeResultIsCorrelated(value as RemoveResultCorrelation),
      { expected: "a remove outcome consistent with its authorization state" },
    ),
  );
};

export const integrationRemoveCodexResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    resultIdentityFields,
    authorizationIdentityFields,
    "integration.remove.codex",
  );

export const integrationRemovePiRpcResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    piRpcResultIdentityFields,
    piRpcAuthorizationIdentityFields,
    "integration.remove.pi-rpc",
  );

export const integrationRemoveClaudeCodeResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    claudeCodeResultIdentityFields,
    claudeCodeAuthorizationIdentityFields,
    "integration.remove.claude-code",
  );

export const integrationRemoveMaiaAgentResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    maiaAgentResultIdentityFields,
    maiaAgentAuthorizationIdentityFields,
    "integration.remove.maia-agent",
  );

export const integrationRemovePiResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    piResultIdentityFields,
    piAuthorizationIdentityFields,
    "integration.remove.pi",
  );

export const integrationRemoveAntigravityResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    antigravityResultIdentityFields,
    antigravityAuthorizationIdentityFields,
    "integration.remove.antigravity",
  );

export const integrationRemoveGrokCliResultEffectSchema =
  integrationRemoveResultEffectSchemaFor(
    grokCliResultIdentityFields,
    grokCliAuthorizationIdentityFields,
    "integration.remove.grok-cli",
  );

const integrationAuthorizationRequestEffectSchemaFor = <
  const TMethod extends string,
  const TParameters extends Schema.Constraint,
>(
  method: TMethod,
  parameters: TParameters,
) => Schema.Struct({ method: Schema.Literal(method), parameters });

export const integrationAuthorizationRequestPayloadEffectSchema = Schema.Union([
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.codex",
    integrationPlanCodexParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.codex",
    integrationApplyCodexParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.codex",
    integrationStatusCodexParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.codex",
    integrationRemoveCodexParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.pi-rpc",
    integrationPlanPiRpcParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.pi-rpc",
    integrationApplyPiRpcParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.pi-rpc",
    integrationStatusPiRpcParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.pi-rpc",
    integrationRemovePiRpcParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.claude-code",
    integrationPlanClaudeCodeParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.claude-code",
    integrationApplyClaudeCodeParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.claude-code",
    integrationStatusClaudeCodeParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.claude-code",
    integrationRemoveClaudeCodeParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.maia-agent",
    integrationPlanMaiaAgentParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.maia-agent",
    integrationApplyMaiaAgentParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.maia-agent",
    integrationStatusMaiaAgentParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.maia-agent",
    integrationRemoveMaiaAgentParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.pi",
    integrationPlanPiParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.pi",
    integrationApplyPiParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.pi",
    integrationStatusPiParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.pi",
    integrationRemovePiParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.antigravity",
    integrationPlanAntigravityParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.antigravity",
    integrationApplyAntigravityParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.antigravity",
    integrationStatusAntigravityParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.antigravity",
    integrationRemoveAntigravityParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.plan.grok-cli",
    integrationPlanGrokCliParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.apply.grok-cli",
    integrationApplyGrokCliParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.status.grok-cli",
    integrationStatusGrokCliParametersEffectSchema,
  ),
  integrationAuthorizationRequestEffectSchemaFor(
    "integration.remove.grok-cli",
    integrationRemoveGrokCliParametersEffectSchema,
  ),
]);

export const integrationAuthorizationSuccessResultEffectSchema = Schema.Union([
  integrationPlanCodexResultEffectSchema,
  integrationApplyCodexResultEffectSchema,
  integrationStatusCodexResultEffectSchema,
  integrationRemoveCodexResultEffectSchema,
  integrationPlanPiRpcResultEffectSchema,
  integrationApplyPiRpcResultEffectSchema,
  integrationStatusPiRpcResultEffectSchema,
  integrationRemovePiRpcResultEffectSchema,
  integrationPlanClaudeCodeResultEffectSchema,
  integrationApplyClaudeCodeResultEffectSchema,
  integrationStatusClaudeCodeResultEffectSchema,
  integrationRemoveClaudeCodeResultEffectSchema,
  integrationPlanMaiaAgentResultEffectSchema,
  integrationApplyMaiaAgentResultEffectSchema,
  integrationStatusMaiaAgentResultEffectSchema,
  integrationRemoveMaiaAgentResultEffectSchema,
  integrationPlanPiResultEffectSchema,
  integrationApplyPiResultEffectSchema,
  integrationStatusPiResultEffectSchema,
  integrationRemovePiResultEffectSchema,
  integrationPlanAntigravityResultEffectSchema,
  integrationApplyAntigravityResultEffectSchema,
  integrationStatusAntigravityResultEffectSchema,
  integrationRemoveAntigravityResultEffectSchema,
  integrationPlanGrokCliResultEffectSchema,
  integrationApplyGrokCliResultEffectSchema,
  integrationStatusGrokCliResultEffectSchema,
  integrationRemoveGrokCliResultEffectSchema,
]);
