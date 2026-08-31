import { describe, expect, it } from "vitest";

import {
  EXECUTION_SCHEMA_VERSION,
  executionCatalogGetResultSchema,
  executionProviderDescriptorSchema,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
  workspaceExecutionConfigureParametersSchema,
  workspaceExecutionConfigureResultSchema,
  workspaceExecutionResolutionSchema,
  workspaceExecutionShowResultSchema,
} from "./contract.js";

const workspace = {
  createdAt: "2026-08-17T00:00:00.000Z",
  id: "workspace_01",
  kind: "local-main",
  name: "main",
  projectId: "project_01",
  revision: "2",
  schemaVersion: 1,
  state: "ready",
  updatedAt: "2026-08-17T00:00:01.000Z",
} as const;

const selection = {
  id: LOCAL_HOST_PROFILE_ID,
  kind: "profile",
} as const;

const configuredResult = {
  binding: {
    selection,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  },
  delivery: "new",
  method: "workspace.execution.configure",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: workspace.revision,
    commandId: "command_execution_set",
    createdAt: "2026-08-17T00:00:01.000Z",
    eventCursor: "1",
    method: "workspace.execution.configure",
    receiptId: "receipt_execution_set",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: workspace.id, type: "workspace" },
    updatedAt: "2026-08-17T00:00:01.000Z",
  },
  resolution: {
    reason: "local_provider_unbound",
    selectedProfileId: LOCAL_HOST_PROFILE_ID,
    selection,
    source: "workspace",
    status: "unavailable",
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  },
  workspace,
} as const;

const defaultResult = {
  method: "workspace.execution.show",
  resolution: {
    reason: "local_provider_unbound",
    selectedProfileId: LOCAL_HOST_PROFILE_ID,
    selection: { id: LOCAL_DEFAULT_POLICY_ID, kind: "policy" },
    source: "node-default",
    status: "unavailable",
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  },
  workspace,
} as const;

describe("execution contract", () => {
  it("accepts only the bounded built-in unavailable catalog", () => {
    const result = executionCatalogGetResultSchema.safeParse({
      defaultPolicyId: LOCAL_DEFAULT_POLICY_ID,
      method: "execution.catalog.get",
      policies: [
        {
          builtIn: true,
          id: LOCAL_DEFAULT_POLICY_ID,
          name: "Local default",
          profileIds: [LOCAL_HOST_PROFILE_ID],
          revision: "1",
          schemaVersion: EXECUTION_SCHEMA_VERSION,
        },
      ],
      profiles: [
        {
          builtIn: true,
          id: LOCAL_HOST_PROFILE_ID,
          name: "Local host",
          providerId: LOCAL_HOST_PROVIDER_ID,
          revision: "1",
          schemaVersion: EXECUTION_SCHEMA_VERSION,
        },
      ],
      providers: [
        {
          binding: "unavailable",
          builtIn: true,
          deploymentMode: "agentless",
          id: LOCAL_HOST_PROVIDER_ID,
          kind: "local-host",
          reason: "local_provider_unbound",
          releaseQualified: false,
          revision: "1",
          schemaVersion: EXECUTION_SCHEMA_VERSION,
          trust: "trusted_host",
          unsupportedCapabilities: ["isolation", "ports", "snapshots"],
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("locks the local-host unsupported capability tuple", () => {
    const provider = {
      binding: "unavailable",
      builtIn: true,
      deploymentMode: "agentless",
      id: LOCAL_HOST_PROVIDER_ID,
      kind: "local-host",
      reason: "local_provider_unbound",
      releaseQualified: false,
      revision: "1",
      schemaVersion: EXECUTION_SCHEMA_VERSION,
      trust: "trusted_host",
      unsupportedCapabilities: ["isolation", "ports", "snapshots"],
    } as const;
    expect(executionProviderDescriptorSchema.safeParse(provider).success).toBe(
      true,
    );
    expect(
      executionProviderDescriptorSchema.safeParse({
        ...provider,
        unsupportedCapabilities: ["ports", "isolation", "snapshots"],
      }).success,
    ).toBe(false);
    expect(
      executionProviderDescriptorSchema.safeParse({
        ...provider,
        unsupportedCapabilities: ["isolation", "ports"],
      }).success,
    ).toBe(false);
  });

  it("keeps set and clear on one strict mutation schema", () => {
    expect(
      workspaceExecutionConfigureParametersSchema.safeParse({
        commandId: "command_execution_set",
        expectedRevision: "1",
        operation: "set",
        selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" },
        workspaceId: "workspace_01",
      }).success,
    ).toBe(true);
    expect(
      workspaceExecutionConfigureParametersSchema.safeParse({
        commandId: "command_execution_clear",
        expectedRevision: "2",
        operation: "clear",
        selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" },
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
  });

  it("cannot represent a ready resolution", () => {
    expect(
      workspaceExecutionResolutionSchema.safeParse({
        reason: "local_provider_unbound",
        selectedProfileId: LOCAL_HOST_PROFILE_ID,
        selection: { id: LOCAL_DEFAULT_POLICY_ID, kind: "policy" },
        source: "node-default",
        status: "ready",
        workspaceId: "workspace_01",
        workspaceRevision: "1",
      }).success,
    ).toBe(false);
  });

  it("rejects inconsistent workspace, revision, selection, and source projections", () => {
    expect(
      workspaceExecutionShowResultSchema.safeParse(defaultResult).success,
    ).toBe(true);
    expect(
      workspaceExecutionConfigureResultSchema.safeParse(configuredResult)
        .success,
    ).toBe(true);

    const hostile = [
      {
        ...configuredResult,
        resolution: {
          ...configuredResult.resolution,
          workspaceId: "workspace_other",
        },
      },
      {
        ...configuredResult,
        resolution: {
          ...configuredResult.resolution,
          workspaceRevision: "1",
        },
      },
      {
        ...configuredResult,
        resolution: {
          ...configuredResult.resolution,
          selectedProfileId: "profile_other",
        },
      },
      {
        ...configuredResult,
        resolution: { ...configuredResult.resolution, source: "node-default" },
      },
      {
        ...configuredResult,
        binding: {
          ...configuredResult.binding,
          workspaceId: "workspace_other",
        },
      },
      {
        ...configuredResult,
        binding: { ...configuredResult.binding, workspaceRevision: "1" },
      },
      {
        ...configuredResult,
        binding: {
          ...configuredResult.binding,
          selection: { id: LOCAL_DEFAULT_POLICY_ID, kind: "policy" },
        },
      },
    ];
    hostile.forEach((value) => {
      expect(
        workspaceExecutionConfigureResultSchema.safeParse(value).success,
      ).toBe(false);
    });

    const hostileDefault = {
      ...defaultResult,
      resolution: { ...defaultResult.resolution, source: "workspace" },
    };
    expect(
      workspaceExecutionShowResultSchema.safeParse(hostileDefault).success,
    ).toBe(false);
  });

  it("rejects receipts with inconsistent actor, method, target, or aggregate revision", () => {
    const hostile = [
      {
        ...configuredResult,
        receipt: { ...configuredResult.receipt, actorId: "actor_other" },
      },
      {
        ...configuredResult,
        receipt: {
          ...configuredResult.receipt,
          method: "workspace.execution.show",
        },
      },
      {
        ...configuredResult,
        receipt: {
          ...configuredResult.receipt,
          target: { ...configuredResult.receipt.target, id: "workspace_other" },
        },
      },
      {
        ...configuredResult,
        receipt: {
          ...configuredResult.receipt,
          target: { ...configuredResult.receipt.target, type: "project" },
        },
      },
      {
        ...configuredResult,
        receipt: { ...configuredResult.receipt, aggregateRevision: "1" },
      },
    ];
    hostile.forEach((value) => {
      expect(
        workspaceExecutionConfigureResultSchema.safeParse(value).success,
      ).toBe(false);
    });
  });

  it("accepts only a same-workspace folder-bound instance projection", () => {
    const instance = {
      id: "exec_01",
      profileId: LOCAL_HOST_PROFILE_ID,
      providerId: LOCAL_HOST_PROVIDER_ID,
      revision: "1",
      schemaVersion: EXECUTION_SCHEMA_VERSION,
      state: "folder-bound",
      workspaceId: workspace.id,
    } as const;
    expect(
      workspaceExecutionShowResultSchema.safeParse({
        ...defaultResult,
        instance,
      }).success,
    ).toBe(true);
    expect(
      workspaceExecutionShowResultSchema.safeParse({
        ...defaultResult,
        instance: { ...instance, workspaceId: "workspace_other" },
      }).success,
    ).toBe(false);
  });
});
