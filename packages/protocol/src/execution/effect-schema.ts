import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../envelope/effect-schema.js";
import { workspaceEffectSchema } from "../project-workspace/effect-schema.js";

import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
} from "./catalog/index.js";
import {
  executionFileReadParametersEffectSchema,
  executionFileReadResultEffectSchema,
} from "./file-operation-effect-schema.js";
import {
  executionCommandRunParametersEffectSchema,
  executionCommandRunResultEffectSchema,
} from "./operation-effect-schema.js";
import {
  executionPlacementCreateParametersEffectSchema,
  executionPlacementCreateResultEffectSchema,
  executionPlacementShowParametersEffectSchema,
  executionPlacementShowResultEffectSchema,
} from "./placement/effect-schema.js";

const revisionEffectSchema = aggregateRevisionEffectSchema;
export const executionProviderDescriptorEffectSchema = Schema.Struct({
  binding: Schema.Literal("unavailable"),
  builtIn: Schema.Literal(true),
  deploymentMode: Schema.Literal("agentless"),
  id: Schema.Literal(LOCAL_HOST_PROVIDER_ID),
  kind: Schema.Literal("local-host"),
  reason: Schema.Literal("local_provider_unbound"),
  releaseQualified: Schema.Literal(false),
  revision: Schema.Literal("1"),
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
  trust: Schema.Literal("trusted_host"),
  unsupportedCapabilities: Schema.Tuple([
    Schema.Literal("isolation"),
    Schema.Literal("ports"),
    Schema.Literal("snapshots"),
  ]),
});

export const executionProfileEffectSchema = Schema.Struct({
  builtIn: Schema.Literal(true),
  id: Schema.Literal(LOCAL_HOST_PROFILE_ID),
  name: Schema.Literal("Local host"),
  providerId: Schema.Literal(LOCAL_HOST_PROVIDER_ID),
  revision: Schema.Literal("1"),
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
});

export const placementPolicyEffectSchema = Schema.Struct({
  builtIn: Schema.Literal(true),
  id: Schema.Literal(LOCAL_DEFAULT_POLICY_ID),
  name: Schema.Literal("Local default"),
  profileIds: Schema.Tuple([Schema.Literal(LOCAL_HOST_PROFILE_ID)]),
  revision: Schema.Literal("1"),
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
});

export const workspaceExecutionSelectionEffectSchema = Schema.Union([
  Schema.Struct({
    id: protocolIdentifierEffectSchema,
    kind: Schema.Literal("profile"),
  }),
  Schema.Struct({
    id: protocolIdentifierEffectSchema,
    kind: Schema.Literal("policy"),
  }),
]);

export const workspaceExecutionBindingEffectSchema = Schema.Struct({
  selection: workspaceExecutionSelectionEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
});

export const workspaceExecutionResolutionEffectSchema = Schema.Struct({
  reason: Schema.Literal("local_provider_unbound"),
  selectedProfileId: protocolIdentifierEffectSchema,
  selection: workspaceExecutionSelectionEffectSchema,
  source: Schema.Literals(["node-default", "workspace"]),
  status: Schema.Literal("unavailable"),
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
});

const emptyParametersEffectSchema = Schema.Record(Schema.String, Schema.Never);

export const executionInstanceEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  profileId: Schema.Literal(LOCAL_HOST_PROFILE_ID),
  providerId: Schema.Literal(LOCAL_HOST_PROVIDER_ID),
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
  state: Schema.Literal("folder-bound"),
  workspaceId: protocolIdentifierEffectSchema,
});

export const executionCatalogGetParametersEffectSchema =
  emptyParametersEffectSchema;

export const workspaceExecutionShowParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});

const workspaceExecutionCommandBaseFields = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
};

export const workspaceExecutionConfigureParametersEffectSchema = Schema.Union([
  Schema.Struct({
    ...workspaceExecutionCommandBaseFields,
    operation: Schema.Literal("clear"),
  }),
  Schema.Struct({
    ...workspaceExecutionCommandBaseFields,
    operation: Schema.Literal("set"),
    selection: workspaceExecutionSelectionEffectSchema,
  }),
]);

export const executionCatalogGetResultEffectSchema = Schema.Struct({
  defaultPolicyId: Schema.Literal(LOCAL_DEFAULT_POLICY_ID),
  method: Schema.Literal("execution.catalog.get"),
  policies: Schema.Tuple([placementPolicyEffectSchema]),
  profiles: Schema.Tuple([executionProfileEffectSchema]),
  providers: Schema.Tuple([executionProviderDescriptorEffectSchema]),
});

type ExecutionSelectionValue =
  typeof workspaceExecutionSelectionEffectSchema.Type;
type ExecutionWorkspaceValue = typeof workspaceEffectSchema.Type;
type ExecutionBindingValue = typeof workspaceExecutionBindingEffectSchema.Type;
type ExecutionResolutionValue =
  typeof workspaceExecutionResolutionEffectSchema.Type;
const selectionsMatch = (
  left: ExecutionSelectionValue,
  right: ExecutionSelectionValue,
): boolean => left.kind === right.kind && left.id === right.id;

const selectionIsBuiltIn = (selection: ExecutionSelectionValue): boolean =>
  selection.kind === "profile"
    ? selection.id === LOCAL_HOST_PROFILE_ID
    : selection.id === LOCAL_DEFAULT_POLICY_ID;

const workspaceProjectionMatches = (input: {
  readonly binding?: ExecutionBindingValue;
  readonly instance?: typeof executionInstanceEffectSchema.Type;
  readonly resolution: ExecutionResolutionValue;
  readonly workspace: ExecutionWorkspaceValue;
}): boolean =>
  (input.instance === undefined ||
    input.instance.workspaceId === input.workspace.id) &&
  input.resolution.workspaceId === input.workspace.id &&
  input.resolution.workspaceRevision === input.workspace.revision &&
  input.resolution.selectedProfileId === LOCAL_HOST_PROFILE_ID &&
  selectionIsBuiltIn(input.resolution.selection) &&
  (input.binding === undefined
    ? input.resolution.source === "node-default" &&
      input.resolution.selection.kind === "policy" &&
      input.resolution.selection.id === LOCAL_DEFAULT_POLICY_ID
    : input.binding.workspaceId === input.workspace.id &&
      input.binding.workspaceRevision === input.workspace.revision &&
      input.resolution.source === "workspace" &&
      selectionsMatch(input.binding.selection, input.resolution.selection));

const workspaceExecutionShowResultStructEffectSchema = Schema.Struct({
  binding: Schema.optional(workspaceExecutionBindingEffectSchema),
  instance: Schema.optional(executionInstanceEffectSchema),
  method: Schema.Literal("workspace.execution.show"),
  resolution: workspaceExecutionResolutionEffectSchema,
  workspace: workspaceEffectSchema,
});
export const workspaceExecutionShowResultEffectSchema =
  workspaceExecutionShowResultStructEffectSchema.check(
    Schema.makeFilter(workspaceProjectionMatches, {
      expected: "an exact workspace execution projection",
    }),
  );

const workspaceExecutionConfigureResultStructEffectSchema = Schema.Struct({
  binding: Schema.optional(workspaceExecutionBindingEffectSchema),
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("workspace.execution.configure"),
  receipt: commandReceiptEffectSchema,
  resolution: workspaceExecutionResolutionEffectSchema,
  workspace: workspaceEffectSchema,
});
export const workspaceExecutionConfigureResultEffectSchema =
  workspaceExecutionConfigureResultStructEffectSchema.check(
    Schema.makeFilter(
      (result) =>
        workspaceProjectionMatches(result) &&
        result.receipt.actorId === "actor_local_user" &&
        result.receipt.method === result.method &&
        result.receipt.target.type === "workspace" &&
        result.receipt.target.id === result.workspace.id &&
        result.receipt.aggregateRevision === result.workspace.revision,
      {
        expected:
          "an exact receipt-backed workspace execution configuration projection",
      },
    ),
  );

export const executionRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("execution.catalog.get"),
    parameters: executionCatalogGetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.command.run"),
    parameters: executionCommandRunParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.file.read"),
    parameters: executionFileReadParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.placement.create"),
    parameters: executionPlacementCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.placement.show"),
    parameters: executionPlacementShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.execution.show"),
    parameters: workspaceExecutionShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("workspace.execution.configure"),
    parameters: workspaceExecutionConfigureParametersEffectSchema,
  }),
]);

export const executionSuccessResultEffectSchema = Schema.Union([
  executionCatalogGetResultEffectSchema,
  executionCommandRunResultEffectSchema,
  executionFileReadResultEffectSchema,
  executionPlacementCreateResultEffectSchema,
  executionPlacementShowResultEffectSchema,
  workspaceExecutionShowResultEffectSchema,
  workspaceExecutionConfigureResultEffectSchema,
]);
export {
  executionRelocationRequestPayloadEffectSchema,
  executionRelocationSuccessResultEffectSchema,
} from "./relocation/effect-schema.js";
export {
  executionWorktreeRequestPayloadEffectSchema,
  executionWorktreeSuccessResultEffectSchema,
} from "./worktree/effect-schema.js";
