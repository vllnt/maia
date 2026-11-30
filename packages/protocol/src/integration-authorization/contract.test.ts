import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  integrationApplyCodexParametersSchema,
  integrationApplyCodexResultSchema,
  integrationApplyMaiaAgentResultSchema,
  integrationAuthorizationSchema,
  integrationPlanCodexParametersSchema,
  integrationPlanCodexResultSchema,
  integrationPlanMaiaAgentParametersSchema,
  integrationPlanMaiaAgentResultSchema,
  integrationRemoveCodexParametersSchema,
  integrationRemoveCodexResultSchema,
  integrationRemoveMaiaAgentParametersSchema,
  integrationRemoveMaiaAgentResultSchema,
  integrationStatusCodexParametersSchema,
  integrationStatusCodexResultSchema,
  integrationStatusMaiaAgentResultSchema,
} from "./contract.js";
import {
  MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS,
} from "./policy.js";
import { INTEGRATION_AUTHORIZATION_SCHEMA_VERSION } from "./version.js";

const digest = "a".repeat(64);
const planDigest = "b".repeat(64);

const authorizationIdentity = {
  adapterVersion: "codex-adapter-v1",
  executableSha256: digest,
  ownerKinds: ["codex-probe", "codex-session"],
  planDigest,
  planId: "plan_codex_01",
  revision: "1",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const authorization = {
  ...authorizationIdentity,
  state: "active",
} as const;

const receipt = (
  method: "integration.apply.codex" | "integration.remove.codex",
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: `command_${method === "integration.apply.codex" ? "apply" : "remove"}`,
    createdAt: "2026-08-16T12:00:00.000Z",
    eventCursor: "1",
    method,
    receiptId: `receipt_${method === "integration.apply.codex" ? "apply" : "remove"}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "authorization_1", type: "integration-authorization" },
    updatedAt: "2026-08-16T12:00:00.000Z",
  }) as const;

const planResult = {
  integration: "codex",
  method: "integration.plan.codex",
  plan: {
    createdAt: "2026-08-16T12:00:00.000Z",
    expiresAt: "2026-08-16T12:05:00.000Z",
    integration: "codex",
    planBytes: 512,
    planDigest,
    planId: "plan_codex_01",
    target: {
      adapter: "codex",
      adapterVersion: "codex-adapter-v1",
      executableIdentity: {
        device: "16777234",
        inode: "123456789",
        sizeBytes: "1048576",
      },
      executablePath: "/opt/maia/bin/codex",
      executableSha256: digest,
      ownerKinds: ["codex-probe", "codex-session"],
      sandboxPolicyRevision: "sandbox-v1",
      vouchPolicyRevision: "vouch-v1",
    },
  },
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const applyResult = {
  authorization,
  delivery: "new",
  integration: "codex",
  method: "integration.apply.codex",
  outcome: "applied",
  receipt: receipt("integration.apply.codex"),
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const statusResult = {
  integration: "codex",
  items: [
    {
      activeUnsettledPermits: 1,
      authorization,
      authorizationAvailable: true,
      nextAction: "none",
      revokingUnsettledPermits: 0,
    },
  ],
  method: "integration.status.codex",
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const removeResult = {
  authorization: { ...authorizationIdentity, state: "revoked" },
  delivery: "new",
  integration: "codex",
  invalidatedIssuedPermits: 1,
  method: "integration.remove.codex",
  outcome: "revoked",
  receipt: receipt("integration.remove.codex"),
  releaseQualified: false,
  remainingUnsettledPermits: 0,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;

const requestParameters = [
  [integrationPlanCodexParametersSchema, { integration: "codex" }],
  [
    integrationApplyCodexParametersSchema,
    { commandId: "command_apply", planId: "plan_codex_01" },
  ],
  [integrationStatusCodexParametersSchema, { integration: "codex" }],
  [
    integrationRemoveCodexParametersSchema,
    { commandId: "command_remove", integration: "codex" },
  ],
] as const;

const requests = [
  { method: "integration.plan.codex", parameters: { integration: "codex" } },
  {
    method: "integration.apply.codex",
    parameters: { commandId: "command_apply", planId: "plan_codex_01" },
  },
  {
    method: "integration.status.codex",
    parameters: { integration: "codex" },
  },
  {
    method: "integration.remove.codex",
    parameters: { commandId: "command_remove", integration: "codex" },
  },
] as const;

describe("Codex integration authorization contract", () => {
  it("accepts only the four exact public parameter shapes", () => {
    requestParameters.forEach(([schema, parameters]) => {
      expect(schema.parse(parameters)).toEqual(parameters);
    });
    requests.forEach((request) => {
      expect(localNodeRequestPayloadSchema.parse(request)).toEqual(request);
    });
  });

  it("rejects caller-selected executable and authorization authority", () => {
    const hostileFields = [
      ["path", "/tmp/hostile-codex"],
      ["executablePath", "/tmp/hostile-codex"],
      ["digest", digest],
      ["executableSha256", digest],
      ["policy", { sandboxPolicyRevision: "hostile" }],
      ["ownerKinds", ["codex-session"]],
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
    expect(
      integrationPlanCodexParametersSchema.safeParse({
        commandId: "caller_selected",
        integration: "codex",
      }).success,
    ).toBe(false);
    expect(
      integrationApplyCodexParametersSchema.safeParse({
        commandId: "command_apply",
        integration: "codex",
        planId: "plan_codex_01",
      }).success,
    ).toBe(false);
  });

  it("accepts bounded review evidence only in the plan result", () => {
    expect(integrationPlanCodexResultSchema.parse(planResult)).toEqual(
      planResult,
    );
    expect(MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES).toBe(8 * 1024);
    expect(
      integrationPlanCodexResultSchema.safeParse({
        ...planResult,
        plan: {
          ...planResult.plan,
          planBytes: MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES + 1,
        },
      }).success,
    ).toBe(false);
    expect(
      integrationPlanCodexResultSchema.safeParse({
        ...planResult,
        plan: {
          ...planResult.plan,
          target: {
            ...planResult.plan.target,
            ownerKinds: ["codex-session", "codex-probe"],
          },
        },
      }).success,
    ).toBe(false);
  });

  it("preserves all four results in the local-node success union", () => {
    [planResult, applyResult, statusResult, removeResult].forEach((result) => {
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    });
  });

  it("accepts apply and remove outcomes without exposing executable paths", () => {
    expect(integrationApplyCodexResultSchema.parse(applyResult)).toEqual(
      applyResult,
    );
    expect(integrationRemoveCodexResultSchema.parse(removeResult)).toEqual(
      removeResult,
    );
    [
      integrationApplyCodexResultSchema,
      integrationRemoveCodexResultSchema,
    ].forEach((schema) => {
      const result =
        schema === integrationApplyCodexResultSchema
          ? applyResult
          : removeResult;
      expect(
        schema.safeParse({
          ...result,
          authorization: {
            ...result.authorization,
            executablePath: "/opt/maia/bin/codex",
          },
        }).success,
      ).toBe(false);
    });
    expect(
      integrationRemoveCodexResultSchema.safeParse({
        ...removeResult,
        authorization: {
          ...removeResult.authorization,
          state: "cleanup_unknown",
        },
      }).success,
    ).toBe(false);
  });

  it("preserves exactly the five durable authorization states", () => {
    const states = [
      "active",
      "revoking",
      "revoked",
      "replaced",
      "cleanup_unknown",
    ] as const;
    expect(
      states.map(
        (state) =>
          integrationAuthorizationSchema.safeParse({
            ...authorizationIdentity,
            state,
          }).success,
      ),
    ).toEqual(states.map(() => true));
    expect(
      integrationAuthorizationSchema.safeParse({
        ...authorizationIdentity,
        state: "unavailable",
      }).success,
    ).toBe(false);
  });

  it("encodes exactly one bounded status item and explicit unavailability", () => {
    expect(integrationStatusCodexResultSchema.parse(statusResult)).toEqual(
      statusResult,
    );
    const unavailable = {
      ...statusResult,
      items: [
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ],
    } as const;
    expect(integrationStatusCodexResultSchema.parse(unavailable)).toEqual(
      unavailable,
    );
    expect(MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES).toBe(2 * 1024);
    expect(MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS).toBe(16);
    const maximumStatus = {
      ...statusResult,
      items: [
        {
          ...statusResult.items[0],
          activeUnsettledPermits:
            MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS,
          authorization: {
            ...authorization,
            adapterVersion: "a".repeat(128),
            planId: "p".repeat(128),
            revision: "9223372036854775807",
            sandboxPolicyRevision: "s".repeat(128),
            vouchPolicyRevision: "v".repeat(128),
          },
        },
      ],
    };
    expect(
      integrationStatusCodexResultSchema.safeParse(maximumStatus).success,
    ).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(maximumStatus), "utf8"),
    ).toBeLessThanOrEqual(MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES);
    expect(
      integrationStatusCodexResultSchema.safeParse({
        ...statusResult,
        items: [],
      }).success,
    ).toBe(false);
    expect(
      integrationStatusCodexResultSchema.safeParse({
        ...statusResult,
        items: [...statusResult.items, ...statusResult.items],
      }).success,
    ).toBe(false);
    expect(
      integrationStatusCodexResultSchema.safeParse({
        ...statusResult,
        items: [
          {
            ...statusResult.items[0],
            activeUnsettledPermits:
              MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS + 1,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects state/count/action inconsistencies and qualification drift", () => {
    expect(
      integrationStatusCodexResultSchema.safeParse({
        ...statusResult,
        items: [
          {
            ...statusResult.items[0],
            authorization: { ...authorization, state: "revoking" },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      integrationStatusCodexResultSchema.safeParse({
        ...statusResult,
        items: [
          {
            ...statusResult.items[0],
            nextAction: "plan_and_apply",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      integrationApplyCodexResultSchema.safeParse({
        ...applyResult,
        releaseQualified: true,
      }).success,
    ).toBe(false);
    expect(INTEGRATION_AUTHORIZATION_SCHEMA_VERSION).toBe(1);
  });
});

const maiaReceipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_maia_agent_01",
  createdAt: "2026-11-29T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: "receipt_maia_agent_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "maia-agent", type: "integration-authorization" },
  updatedAt: "2026-11-29T12:00:00.000Z",
});

describe("maia-agent integration authorization contract (D-447)", () => {
  const maiaIdentity = {
    adapterVersion: "maia-agent-rpc-v1",
    executableSha256: "e".repeat(64),
    ownerKinds: ["maia-agent-session"],
    planDigest: "f".repeat(64),
    planId: "plan_maia_agent_01",
    revision: "1",
    sandboxPolicyRevision: "d447-maia-agent-read-v1",
    vouchPolicyRevision: "d447-maia-agent-vouch-v1",
  } as const;
  const maiaResult = {
    integration: "maia-agent",
    releaseQualified: false,
    schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  } as const;
  const maiaPlan = {
    ...maiaResult,
    method: "integration.plan.maia-agent",
    plan: {
      createdAt: "2026-11-29T12:00:00.000Z",
      expiresAt: "2026-11-29T12:05:00.000Z",
      integration: "maia-agent",
      planBytes: 540,
      planDigest: maiaIdentity.planDigest,
      planId: "plan_maia_agent_01",
      target: {
        adapter: "maia-agent",
        adapterVersion: "maia-agent-rpc-v1",
        executableIdentity: {
          device: "16777234",
          inode: "42",
          sizeBytes: "4096",
        },
        executablePath: "/opt/maia/bin/maia.mjs",
        executableSha256: maiaIdentity.executableSha256,
        ownerKinds: ["maia-agent-session"],
        sandboxPolicyRevision: "d447-maia-agent-read-v1",
        vouchPolicyRevision: "d447-maia-agent-vouch-v1",
      },
    },
  } as const;

  it("accepts the four operations with a session-only owner", () => {
    expect(
      integrationPlanMaiaAgentParametersSchema.safeParse({
        integration: "maia-agent",
      }).success,
    ).toBe(true);
    expect(
      integrationPlanMaiaAgentResultSchema.safeParse(maiaPlan).success,
    ).toBe(true);
    expect(
      integrationApplyMaiaAgentResultSchema.safeParse({
        ...maiaResult,
        authorization: { ...maiaIdentity, state: "active" },
        delivery: "new",
        method: "integration.apply.maia-agent",
        outcome: "applied",
        receipt: maiaReceipt("integration.apply.maia-agent"),
      }).success,
    ).toBe(true);
    expect(
      integrationStatusMaiaAgentResultSchema.safeParse({
        ...maiaResult,
        items: [
          {
            authorizationAvailable: false,
            nextAction: "plan_and_apply",
            reason: "no_authorization",
          },
        ],
        method: "integration.status.maia-agent",
      }).success,
    ).toBe(true);
    expect(
      integrationRemoveMaiaAgentResultSchema.safeParse({
        ...maiaResult,
        authorization: { ...maiaIdentity, state: "revoked" },
        delivery: "new",
        invalidatedIssuedPermits: 0,
        method: "integration.remove.maia-agent",
        outcome: "revoked",
        receipt: maiaReceipt("integration.remove.maia-agent"),
        remainingUnsettledPermits: 0,
      }).success,
    ).toBe(true);
  });

  it("rejects another executor's owner kinds, the old Pi kinds, another adapter and a mislabelled integration", () => {
    const withTarget = (patch: Record<string, unknown>) => ({
      ...maiaPlan,
      plan: { ...maiaPlan.plan, target: { ...maiaPlan.plan.target, ...patch } },
    });
    const invalid = [
      withTarget({ ownerKinds: ["codex-session"] }),
      withTarget({ ownerKinds: ["pi-session"] }),
      withTarget({ ownerKinds: ["pi-rpc-session"] }),
      withTarget({ ownerKinds: ["maia-agent-worker"] }),
      withTarget({ ownerKinds: ["maia-agent-session", "codex-probe"] }),
      withTarget({ adapter: "claude-code" }),
      { ...maiaPlan, integration: "claude-code" },
      { ...maiaPlan, method: "integration.plan.codex" },
    ];
    expect(
      invalid.map(
        (value) =>
          integrationPlanMaiaAgentResultSchema.safeParse(value).success,
      ),
    ).toEqual(invalid.map(() => false));
    expect(
      integrationRemoveMaiaAgentParametersSchema.safeParse({
        commandId: "command_1",
        integration: "pi-rpc",
      }).success,
    ).toBe(false);
  });

  it("routes through the local Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "integration.status.maia-agent",
        parameters: { integration: "maia-agent" },
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(maiaPlan).success).toBe(true);
  });
});
