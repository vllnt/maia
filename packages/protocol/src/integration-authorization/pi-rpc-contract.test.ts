import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  integrationApplyPiRpcParametersSchema,
  integrationApplyPiRpcResultSchema,
  integrationPlanPiRpcParametersSchema,
  integrationPlanPiRpcResultSchema,
  integrationRemovePiRpcParametersSchema,
  integrationRemovePiRpcResultSchema,
  integrationStatusPiRpcParametersSchema,
  integrationStatusPiRpcResultSchema,
  piRpcIntegrationAuthorizationSchema,
} from "./pi-rpc-contract.js";
import {
  MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
  MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES,
} from "./policy.js";
import { INTEGRATION_AUTHORIZATION_SCHEMA_VERSION } from "./version.js";

const adapterDigest = "a".repeat(64);
const entryDigest = "b".repeat(64);
const interpreterDigest = "c".repeat(64);
const manifestDigest = "d".repeat(64);
const planDigest = "e".repeat(64);

const authorizationIdentity = {
  adapterVersion: "pi-rpc-adapter-v1",
  conversationPolicyRevision: "pi-probe-v1",
  entryFileIdentity: {
    device: "16777234",
    inode: "223456789",
    sizeBytes: "65536",
  },
  entrySha256: entryDigest,
  interpreterArchitecture: "arm64",
  interpreterFileIdentity: {
    device: "16777234",
    inode: "123456789",
    sizeBytes: "104857600",
  },
  interpreterSha256: interpreterDigest,
  interpreterVersion: "24.24.0",
  ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
  packageClosureBytes: "1048576",
  packageClosureEntries: 128,
  packageClosureSha256: adapterDigest,
  packageManifestSha256: manifestDigest,
  packageName: "@mariozechner/pi-coding-agent",
  packageVersion: "0.52.9",
  planDigest,
  planId: "plan_pi_rpc_01",
  revision: "1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const authorization = {
  ...authorizationIdentity,
  state: "active",
} as const;

const receipt = (
  method: "integration.apply.pi-rpc" | "integration.remove.pi-rpc",
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: `command_${method === "integration.apply.pi-rpc" ? "apply" : "remove"}`,
    createdAt: "2026-08-17T12:00:00.000Z",
    eventCursor: "1",
    method,
    receiptId: `receipt_${method === "integration.apply.pi-rpc" ? "apply" : "remove"}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "authorization_pi_rpc_1", type: "integration-authorization" },
    updatedAt: "2026-08-17T12:00:00.000Z",
  }) as const;

const planResult = {
  integration: "pi-rpc",
  method: "integration.plan.pi-rpc",
  plan: {
    createdAt: "2026-08-17T12:00:00.000Z",
    expiresAt: "2026-08-17T12:05:00.000Z",
    integration: "pi-rpc",
    planBytes: 1536,
    planDigest,
    planId: "plan_pi_rpc_01",
    target: {
      adapter: "pi-rpc",
      adapterVersion: "pi-rpc-adapter-v1",
      conversationPolicyRevision: "pi-probe-v1",
      entry: {
        identity: {
          device: "16777234",
          inode: "223456789",
          sizeBytes: "65536",
        },
        path: "/opt/maia/pi/dist/cli.js",
        sha256: entryDigest,
      },
      interpreter: {
        architecture: "arm64",
        identity: {
          device: "16777234",
          inode: "123456789",
          sizeBytes: "104857600",
        },
        path: "/opt/homebrew/opt/node@24/bin/node",
        sha256: interpreterDigest,
        version: "24.24.0",
      },
      ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
      packageClosure: {
        closureSha256: adapterDigest,
        entryCount: 128,
        manifestFormat: "maia.pi-package-closure/v1",
        manifestSha256: manifestDigest,
        packageName: "@mariozechner/pi-coding-agent",
        packageRoot: "/opt/maia/pi",
        packageVersion: "0.52.9",
        totalBytes: "1048576",
      },
      vouchPolicyRevision: "vouch-v1",
    },
  },
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const applyResult = {
  authorization,
  delivery: "new",
  integration: "pi-rpc",
  method: "integration.apply.pi-rpc",
  outcome: "applied",
  receipt: receipt("integration.apply.pi-rpc"),
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const statusResult = {
  integration: "pi-rpc",
  items: [
    {
      activeUnsettledPermits: 1,
      authorization,
      authorizationAvailable: true,
      nextAction: "none",
      revokingUnsettledPermits: 0,
    },
  ],
  method: "integration.status.pi-rpc",
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const removeResult = {
  authorization: { ...authorizationIdentity, state: "revoked" },
  delivery: "new",
  integration: "pi-rpc",
  invalidatedIssuedPermits: 1,
  method: "integration.remove.pi-rpc",
  outcome: "revoked",
  receipt: receipt("integration.remove.pi-rpc"),
  releaseQualified: false,
  remainingUnsettledPermits: 0,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const requests = [
  { method: "integration.plan.pi-rpc", parameters: { integration: "pi-rpc" } },
  {
    method: "integration.apply.pi-rpc",
    parameters: { commandId: "command_apply", planId: "plan_pi_rpc_01" },
  },
  {
    method: "integration.status.pi-rpc",
    parameters: { integration: "pi-rpc" },
  },
  {
    method: "integration.remove.pi-rpc",
    parameters: { commandId: "command_remove", integration: "pi-rpc" },
  },
] as const;

describe("Pi RPC integration authorization contract", () => {
  it("accepts only the four target-specific public request shapes", () => {
    expect(
      integrationPlanPiRpcParametersSchema.parse({ integration: "pi-rpc" }),
    ).toEqual({ integration: "pi-rpc" });
    expect(
      integrationApplyPiRpcParametersSchema.parse({
        commandId: "command_apply",
        planId: "plan_pi_rpc_01",
      }),
    ).toEqual({ commandId: "command_apply", planId: "plan_pi_rpc_01" });
    expect(
      integrationStatusPiRpcParametersSchema.parse({ integration: "pi-rpc" }),
    ).toEqual({ integration: "pi-rpc" });
    expect(
      integrationRemovePiRpcParametersSchema.parse({
        commandId: "command_remove",
        integration: "pi-rpc",
      }),
    ).toEqual({ commandId: "command_remove", integration: "pi-rpc" });
    requests.forEach((request) => {
      expect(localNodeRequestPayloadSchema.parse(request)).toEqual(request);
    });
  });

  it("rejects caller-selected paths, identities, sessions, and providers", () => {
    const hostileFields = [
      ["path", "/tmp/pi"],
      ["entryPath", "/tmp/pi.js"],
      ["interpreterPath", "/tmp/node"],
      ["packageRoot", "/tmp/package"],
      ["packageClosureSha256", adapterDigest],
      ["ownerKinds", ["pi-rpc-probe"]],
      ["sessionId", "session_hostile"],
      ["workspaceId", "workspace_hostile"],
      ["providerId", "local-host"],
    ] as const;
    requests.forEach((request) => {
      hostileFields.forEach(([field, value]) => {
        expect(
          localNodeRequestPayloadSchema.safeParse({
            ...request,
            parameters: { ...request.parameters, [field]: value },
          }).success,
        ).toBe(false);
      });
    });
  });

  it("carries the exact interpreter, entry, closure, and manifest identity", () => {
    expect(integrationPlanPiRpcResultSchema.parse(planResult)).toEqual(
      planResult,
    );
    expect(MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES).toBe(16_384);
    [
      {
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            interpreter: {
              ...planResult.plan.target.interpreter,
              version: "24.18.0",
            },
          },
        },
      },
      {
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            entry: {
              ...planResult.plan.target.entry,
              path: "/opt/maia/../hostile.js",
            },
          },
        },
      },
      {
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            packageClosure: {
              ...planResult.plan.target.packageClosure,
              entryCount: MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES + 1,
            },
          },
        },
      },
      {
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            packageClosure: {
              ...planResult.plan.target.packageClosure,
              manifestSha256: "not-a-digest",
            },
          },
        },
      },
    ].forEach((invalid) => {
      expect(integrationPlanPiRpcResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    });
  });

  it("preserves separate bounded authorization and status identities", () => {
    expect(piRpcIntegrationAuthorizationSchema.parse(authorization)).toEqual(
      authorization,
    );
    expect(integrationApplyPiRpcResultSchema.parse(applyResult)).toEqual(
      applyResult,
    );
    expect(integrationStatusPiRpcResultSchema.parse(statusResult)).toEqual(
      statusResult,
    );
    expect(integrationRemovePiRpcResultSchema.parse(removeResult)).toEqual(
      removeResult,
    );
    expect(
      Buffer.byteLength(JSON.stringify(statusResult), "utf8"),
    ).toBeLessThanOrEqual(MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES);
    const maximumUnsigned64 = "18446744073709551615";
    const maximumFileIdentity = {
      device: maximumUnsigned64,
      inode: maximumUnsigned64,
      sizeBytes: maximumUnsigned64,
    } as const;
    const maximumStatus = {
      ...statusResult,
      items: [
        {
          ...statusResult.items[0],
          activeUnsettledPermits: 8,
          authorization: {
            ...authorization,
            adapterVersion: "a".repeat(96),
            conversationPolicyRevision: "p".repeat(96),
            entryFileIdentity: maximumFileIdentity,
            interpreterFileIdentity: maximumFileIdentity,
            packageClosureBytes: maximumUnsigned64,
            packageClosureEntries: MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES,
            packageName: "a".repeat(214),
            packageVersion: `1.0.0-${"a".repeat(122)}`,
            planId: "p".repeat(128),
            revision: "9223372036854775807",
            vouchPolicyRevision: "v".repeat(96),
          },
        },
      ],
    } as const;
    expect(
      integrationStatusPiRpcResultSchema.safeParse(maximumStatus).success,
    ).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(maximumStatus), "utf8"),
    ).toBeLessThanOrEqual(MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES);
    expect(
      piRpcIntegrationAuthorizationSchema.safeParse({
        ...authorization,
        ownerKinds: ["codex-probe"],
      }).success,
    ).toBe(false);
    expect(
      piRpcIntegrationAuthorizationSchema.safeParse({
        ...authorization,
        packageClosureBytes: "18446744073709551616",
      }).success,
    ).toBe(false);
    expect(
      integrationStatusPiRpcResultSchema.safeParse({
        ...statusResult,
        releaseQualified: true,
      }).success,
    ).toBe(false);
  });

  it("names the stored interpreter release of an authorization, and only the pin in a new plan", () => {
    ["24.19.0", "24.22.1", "24.24.0"].forEach((interpreterVersion) => {
      expect(
        piRpcIntegrationAuthorizationSchema.safeParse({
          ...authorization,
          interpreterVersion,
        }).success,
      ).toBe(true);
    });
    ["24.18.0", "24.23.0", "24.24.1", "v24.24.0", ""].forEach(
      (interpreterVersion) => {
        expect(
          piRpcIntegrationAuthorizationSchema.safeParse({
            ...authorization,
            interpreterVersion,
          }).success,
        ).toBe(false);
      },
    );
    expect(
      integrationPlanPiRpcResultSchema.safeParse({
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            interpreter: {
              ...planResult.plan.target.interpreter,
              version: "24.22.1",
            },
          },
        },
      }).success,
    ).toBe(false);
  });

  it("preserves all Pi results in the local-node success union", () => {
    [planResult, applyResult, statusResult, removeResult].forEach((result) => {
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    });
  });
});
