import { describe, expect, it } from "vitest";

import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  migrationPlanCheckParametersSchema as parameters,
  migrationPlanCheckResultSchema as result,
} from "./contract.js";
import { MIGRATION_FEATURE } from "./feature.js";
import { MAX_MIGRATION_CHECK_ITEMS } from "./policy.js";

const schedule = { everyMinutes: 60, startsAt: "2030-01-01T00:00:00.000Z" };
const items = [
  { class: "projects", commandId: "command_01", rootPath: "/srv/app" },
  {
    class: "agents",
    harness: "codex-cli",
    instruction: "Review each pull request.",
    name: "Reviewer",
    projectId: "project_01",
  },
  {
    class: "agents",
    connectionId: "connection_01",
    effort: "high",
    harness: "codex-cli",
    instruction: "Review each pull request.",
    model: "model-large",
    name: "Reviewer",
  },
  { class: "routines", schedule },
  {
    class: "routines",
    schedule,
    template: {
      executor: "codex-cli",
      projectId: "project_01",
      prompt: "Check the queue.",
    },
  },
  { class: "sessions", executor: "codex-cli", projectId: "project_01" },
] as const;

const refused = {
  code: "configuration_invalid",
  fix: "Run 'maia connection grant set connection_01 --project project_01'.",
  forecast: "refuse",
  needs: { grant: { connectionId: "connection_01", projectId: "project_01" } },
  reason: "Connection connection_01 is not granted to Project project_01.",
} as const;

describe("migration.plan.check contract", () => {
  it("takes the create items of the four checked classes, with an optional accountable actor", () => {
    expect(parameters.safeParse({ items }).success).toBe(true);
    expect(
      parameters.safeParse({ accountableActorId: "actor_local_user", items })
        .success,
    ).toBe(true);
  });

  it("rejects no items, too many, an unknown class, an empty path, an excess field, an agent's unknown effort or empty model and an accountable actor that is no id", () => {
    const [project, agent] = items;
    const rejected = [
      { items: [] },
      {
        items: Array.from(
          { length: MAX_MIGRATION_CHECK_ITEMS + 1 },
          () => project,
        ),
      },
      { items: [{ class: "hosts", name: "build" }] },
      { items: [{ ...project, rootPath: "" }] },
      { items: [{ ...project, extra: true }] },
      { items: [{ ...agent, effort: "turbo" }] },
      { items: [{ ...agent, model: "" }] },
      { items: [{ ...agent, connectionId: "connection 01" }] },
      { accountableActorId: "user@example.com", items },
      { items, write: true },
    ];
    expect(
      rejected.map((input) => parameters.safeParse(input).success),
    ).toEqual(rejected.map(() => false));
  });

  it("answers one forecast per item: create, or refuse with a code, a reason, a fix and what it needs", () => {
    const answer = {
      items: [
        { forecast: "create" },
        refused,
        {
          code: "accountable_required",
          fix: "Add '--accountable actor_local_user'.",
          forecast: "refuse",
          needs: { accountableActorId: "actor_local_user" },
          reason: "An Agent to create needs an accountable actor.",
        },
        {
          code: "adoption_refused",
          fix: "Create a system-default Connection.",
          forecast: "refuse",
          needs: { connection: { executor: "codex-cli" } },
          reason: "No system-default Connection.",
        },
      ],
      method: "migration.plan.check",
    } as const;
    expect(result.safeParse(answer).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(answer).success).toBe(true);
    const { fix: _fix, ...unfixed } = refused;
    expect(
      [
        { ...answer, items: [unfixed] },
        { ...answer, items: [{ forecast: "maybe" }] },
        { ...answer, items: [{ ...refused, code: "" }] },
      ].map((value) => result.safeParse(value).success),
    ).toEqual([false, false, false]);
  });

  it("is an operator's Local Node read with no confirmation, no receipt and no write", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "migration.plan.check",
        parameters: { items },
      }).success,
    ).toBe(true);
    const [operation] = MIGRATION_FEATURE.operations;
    expect(operation.policy).toMatchObject({
      confirmation: "none",
      effectClass: "none",
      receipt: "none",
      risk: "read",
    });
    expect(operation.projections).toMatchObject({
      cli: true,
      operatorOnly: true,
      voice: false,
    });
    expect(agentExposureOf("migration.plan.check").access).toBe("human-only");
  });
});
