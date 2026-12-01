import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  type IntegrationApplyAntigravityResult,
  integrationApplyAntigravityResultSchema,
  integrationApplyCodexParametersSchema,
  integrationApplyCodexResultSchema,
  type IntegrationApplyGrokCliResult,
  integrationApplyGrokCliResultSchema,
  type IntegrationApplyMaiaAgentResult,
  integrationApplyMaiaAgentResultSchema,
  type IntegrationApplyPiResult,
  integrationApplyPiResultSchema,
  integrationAuthorizationSchema,
  integrationPlanAntigravityParametersSchema,
  type IntegrationPlanAntigravityResult,
  integrationPlanAntigravityResultSchema,
  integrationPlanCodexParametersSchema,
  integrationPlanCodexResultSchema,
  integrationPlanGrokCliParametersSchema,
  type IntegrationPlanGrokCliResult,
  integrationPlanGrokCliResultSchema,
  integrationPlanMaiaAgentParametersSchema,
  type IntegrationPlanMaiaAgentResult,
  integrationPlanMaiaAgentResultSchema,
  integrationPlanPiParametersSchema,
  type IntegrationPlanPiResult,
  integrationPlanPiResultSchema,
  integrationRemoveAntigravityParametersSchema,
  type IntegrationRemoveAntigravityResult,
  integrationRemoveAntigravityResultSchema,
  integrationRemoveCodexParametersSchema,
  integrationRemoveCodexResultSchema,
  integrationRemoveGrokCliParametersSchema,
  type IntegrationRemoveGrokCliResult,
  integrationRemoveGrokCliResultSchema,
  integrationRemoveMaiaAgentParametersSchema,
  type IntegrationRemoveMaiaAgentResult,
  integrationRemoveMaiaAgentResultSchema,
  integrationRemovePiParametersSchema,
  type IntegrationRemovePiResult,
  integrationRemovePiResultSchema,
  type IntegrationStatusAntigravityResult,
  integrationStatusAntigravityResultSchema,
  integrationStatusCodexParametersSchema,
  integrationStatusCodexResultSchema,
  type IntegrationStatusGrokCliResult,
  integrationStatusGrokCliResultSchema,
  type IntegrationStatusMaiaAgentResult,
  integrationStatusMaiaAgentResultSchema,
  type IntegrationStatusPiResult,
  integrationStatusPiResultSchema,
} from "./contract.js";
import type {
  integrationApplyAntigravityResultEffectSchema,
  integrationApplyGrokCliResultEffectSchema,
  integrationApplyMaiaAgentResultEffectSchema,
  integrationApplyPiResultEffectSchema,
  integrationPlanAntigravityResultEffectSchema,
  integrationPlanGrokCliResultEffectSchema,
  integrationPlanMaiaAgentResultEffectSchema,
  integrationPlanPiResultEffectSchema,
  integrationRemoveAntigravityResultEffectSchema,
  integrationRemoveGrokCliResultEffectSchema,
  integrationRemoveMaiaAgentResultEffectSchema,
  integrationRemovePiResultEffectSchema,
  integrationStatusAntigravityResultEffectSchema,
  integrationStatusGrokCliResultEffectSchema,
  integrationStatusMaiaAgentResultEffectSchema,
  integrationStatusPiResultEffectSchema,
} from "./effect-schema.js";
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

type Parse = { readonly safeParse: (value: unknown) => { success: boolean } };

/** The executors with one Session owner kind each: the Pi RPC ones (D-447) and the ACP agents (H4). */
const PI_RPC_EXECUTORS: readonly {
  readonly id: "antigravity" | "grok-cli" | "maia-agent" | "pi";
  readonly other: string;
  readonly path: string;
  readonly schemas: {
    readonly apply: Parse;
    readonly plan: Parse;
    readonly planParameters: Parse;
    readonly remove: Parse;
    readonly removeParameters: Parse;
    readonly status: Parse;
  };
}[] = [
  {
    id: "maia-agent",
    other: "pi-session",
    path: "/opt/maia/bin/maia.mjs",
    schemas: {
      apply: integrationApplyMaiaAgentResultSchema,
      plan: integrationPlanMaiaAgentResultSchema,
      planParameters: integrationPlanMaiaAgentParametersSchema,
      remove: integrationRemoveMaiaAgentResultSchema,
      removeParameters: integrationRemoveMaiaAgentParametersSchema,
      status: integrationStatusMaiaAgentResultSchema,
    },
  },
  {
    id: "pi",
    other: "maia-agent-session",
    path: "/opt/pi/dist/cli.js",
    schemas: {
      apply: integrationApplyPiResultSchema,
      plan: integrationPlanPiResultSchema,
      planParameters: integrationPlanPiParametersSchema,
      remove: integrationRemovePiResultSchema,
      removeParameters: integrationRemovePiParametersSchema,
      status: integrationStatusPiResultSchema,
    },
  },
  {
    id: "antigravity",
    other: "pi-session",
    path: "/opt/agy/bin/agy",
    schemas: {
      apply: integrationApplyAntigravityResultSchema,
      plan: integrationPlanAntigravityResultSchema,
      planParameters: integrationPlanAntigravityParametersSchema,
      remove: integrationRemoveAntigravityResultSchema,
      removeParameters: integrationRemoveAntigravityParametersSchema,
      status: integrationStatusAntigravityResultSchema,
    },
  },
  {
    id: "grok-cli",
    other: "antigravity-session",
    path: "/opt/grok/bin/grok",
    schemas: {
      apply: integrationApplyGrokCliResultSchema,
      plan: integrationPlanGrokCliResultSchema,
      planParameters: integrationPlanGrokCliParametersSchema,
      remove: integrationRemoveGrokCliResultSchema,
      removeParameters: integrationRemoveGrokCliParametersSchema,
      status: integrationStatusGrokCliResultSchema,
    },
  },
];

const receiptFor = (id: string, method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_pi_rpc_01",
  createdAt: "2026-11-29T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: "receipt_pi_rpc_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id, type: "integration-authorization" },
  updatedAt: "2026-11-29T12:00:00.000Z",
});

describe.each(PI_RPC_EXECUTORS)(
  "$id integration authorization contract (D-447)",
  ({ id, other, path, schemas }) => {
    const ownerKind = `${id}-session`;
    const identity = {
      adapterVersion: `${id}-rpc-v1`,
      executableSha256: "e".repeat(64),
      ownerKinds: [ownerKind],
      planDigest: "f".repeat(64),
      planId: "plan_pi_rpc_01",
      revision: "1",
      sandboxPolicyRevision: `d447-${id}-read-v1`,
      vouchPolicyRevision: `d447-${id}-vouch-v1`,
    };
    const result = {
      integration: id,
      releaseQualified: false,
      schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
    };
    const plan = {
      ...result,
      method: `integration.plan.${id}`,
      plan: {
        createdAt: "2026-11-29T12:00:00.000Z",
        expiresAt: "2026-11-29T12:05:00.000Z",
        integration: id,
        planBytes: 540,
        planDigest: identity.planDigest,
        planId: identity.planId,
        target: {
          adapter: id,
          adapterVersion: identity.adapterVersion,
          executableIdentity: {
            device: "16777234",
            inode: "42",
            sizeBytes: "4096",
          },
          executablePath: path,
          executableSha256: identity.executableSha256,
          ownerKinds: [ownerKind],
          sandboxPolicyRevision: identity.sandboxPolicyRevision,
          vouchPolicyRevision: identity.vouchPolicyRevision,
        },
      },
    };

    it("accepts the four operations with a session-only owner", () => {
      const parsed = [
        schemas.planParameters.safeParse({ integration: id }),
        schemas.plan.safeParse(plan),
        schemas.apply.safeParse({
          ...result,
          authorization: { ...identity, state: "active" },
          delivery: "new",
          method: `integration.apply.${id}`,
          outcome: "applied",
          receipt: receiptFor(id, `integration.apply.${id}`),
        }),
        schemas.status.safeParse({
          ...result,
          items: [
            {
              authorizationAvailable: false,
              nextAction: "plan_and_apply",
              reason: "no_authorization",
            },
          ],
          method: `integration.status.${id}`,
        }),
        schemas.remove.safeParse({
          ...result,
          authorization: { ...identity, state: "revoked" },
          delivery: "new",
          invalidatedIssuedPermits: 0,
          method: `integration.remove.${id}`,
          outcome: "revoked",
          receipt: receiptFor(id, `integration.remove.${id}`),
          remainingUnsettledPermits: 0,
        }),
      ];
      expect(parsed.map(({ success }) => success)).toEqual(
        parsed.map(() => true),
      );
    });

    it("rejects another executor's owner kinds, the old Pi kinds, another adapter and a mislabelled integration", () => {
      const withTarget = (patch: Record<string, unknown>) => ({
        ...plan,
        plan: { ...plan.plan, target: { ...plan.plan.target, ...patch } },
      });
      const invalid = [
        withTarget({ ownerKinds: ["codex-session"] }),
        withTarget({ ownerKinds: [other] }),
        withTarget({ ownerKinds: ["pi-rpc-session"] }),
        withTarget({ ownerKinds: [`${id}-worker`] }),
        withTarget({ ownerKinds: [ownerKind, "codex-probe"] }),
        withTarget({ adapter: "claude-code" }),
        { ...plan, integration: "claude-code" },
        { ...plan, method: "integration.plan.codex" },
      ];
      expect(
        invalid.map((value) => schemas.plan.safeParse(value).success),
      ).toEqual(invalid.map(() => false));
      expect(
        schemas.removeParameters.safeParse({
          commandId: "command_1",
          integration: "pi-rpc",
        }).success,
      ).toBe(false);
    });

    it("routes through the local Node request and result unions", () => {
      expect(
        localNodeRequestPayloadSchema.safeParse({
          method: `integration.status.${id}`,
          parameters: { integration: id },
        }).success,
      ).toBe(true);
      expect(localNodeSuccessResultSchema.safeParse(plan).success).toBe(true);
    });
  },
);

/** True when each type is assignable to the other. */
type Same<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : false
  : false;

type Decoded<TSchema extends Schema.ConstraintDecoder<unknown>> =
  TSchema["Type"];

/*
 * contract.ts names the maia-agent and pi result types from Claude Code's;
 * each runtime schema's annotation checks that its schema decodes into the
 * name, and these check that the name is no wider than the schema.
 * The checks are types: a drift fails `tsc` (the package's typecheck), never
 * vitest, which strips types and runs the list below as eight `true`s.
 */
const NAMED_AS_DECODED = [
  true satisfies Same<
    IntegrationPlanMaiaAgentResult,
    Decoded<typeof integrationPlanMaiaAgentResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationApplyMaiaAgentResult,
    Decoded<typeof integrationApplyMaiaAgentResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationStatusMaiaAgentResult,
    Decoded<typeof integrationStatusMaiaAgentResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationRemoveMaiaAgentResult,
    Decoded<typeof integrationRemoveMaiaAgentResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationPlanPiResult,
    Decoded<typeof integrationPlanPiResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationApplyPiResult,
    Decoded<typeof integrationApplyPiResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationStatusPiResult,
    Decoded<typeof integrationStatusPiResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationRemovePiResult,
    Decoded<typeof integrationRemovePiResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationPlanAntigravityResult,
    Decoded<typeof integrationPlanAntigravityResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationApplyAntigravityResult,
    Decoded<typeof integrationApplyAntigravityResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationStatusAntigravityResult,
    Decoded<typeof integrationStatusAntigravityResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationRemoveAntigravityResult,
    Decoded<typeof integrationRemoveAntigravityResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationPlanGrokCliResult,
    Decoded<typeof integrationPlanGrokCliResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationApplyGrokCliResult,
    Decoded<typeof integrationApplyGrokCliResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationStatusGrokCliResult,
    Decoded<typeof integrationStatusGrokCliResultEffectSchema>
  >,
  true satisfies Same<
    IntegrationRemoveGrokCliResult,
    Decoded<typeof integrationRemoveGrokCliResultEffectSchema>
  >,
] as const;

it("names each maia-agent, pi and ACP agent result type exactly as its schema decodes", () => {
  expect(NAMED_AS_DECODED).toEqual(Array.from({ length: 16 }, () => true));
});
