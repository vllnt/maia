import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  ROUTINE_ERROR_CODES,
  routineCreatePreviewParametersSchema,
  routineCreatePreviewResultSchema,
  routineFireSchema,
  routineSchema,
} from "./contract.js";
import { ROUTINE_FEATURE } from "./feature.js";
import {
  accepts,
  at,
  confirmed,
  create,
  digest,
  eventSchedule,
  fireId,
  paused,
  preview,
  proof,
  ran,
  routine,
  routineId,
  runs,
  withoutNext,
} from "./testing/fixtures.js";

describe("routine operations", () => {
  it("reaches the Local Node request and result unions", () => {
    const requests = [
      ["routine.list", { limit: 5 }],
      ["routine.show", { routineId }],
      ["routine.runs", { limit: 5 }],
      ["routine.runs", { limit: 5, routineId }],
      ["routine.create.preview", create],
      ["routine.create.preview", { ...create, schedule: eventSchedule }],
      ["routine.create.confirm", { ...create, inputDigest: digest, proof }],
      ...(["pause", "resume", "disable.preview", "run.preview"] as const).map(
        (verb) =>
          [
            `routine.${verb}`,
            { commandId: "command_02", expectedRevision: "1", routineId },
          ] as const,
      ),
      [
        "routine.disable.confirm",
        {
          commandId: "command_02",
          expectedRevision: "1",
          inputDigest: digest,
          proof,
          routineId,
        },
      ],
      [
        "routine.run.confirm",
        {
          commandId: "command_03",
          expectedRevision: "1",
          inputDigest: digest,
          proof,
          routineId,
        },
      ],
    ] as const;
    expect(
      requests.map(
        ([method, parameters]) =>
          localNodeRequestPayloadSchema.safeParse({ method, parameters })
            .success,
      ),
    ).toEqual(requests.map(() => true));
    expect(localNodeSuccessResultSchema.safeParse(runs).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(preview).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(confirmed).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(paused).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(ran).success).toBe(true);
  });

  it("is CLI-first: reads reach the coordinator, mutations stay human-only", () => {
    expect(
      ROUTINE_FEATURE.operations.map(({ method, policy, projections }) => [
        method,
        policy.risk,
        policy.revisionGuard,
        policy.ownReceipt,
        projections.cli,
        projections.coordinator !== false,
        agentExposureOf(method).access,
      ]),
    ).toEqual([
      ["routine.list", "read", false, false, true, true, "unsupported"],
      ["routine.show", "read", false, false, true, true, "unsupported"],
      ["routine.runs", "read", false, false, true, true, "unsupported"],
      [
        "routine.create.preview",
        "reversible",
        false,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.create.confirm",
        "consequential",
        false,
        true,
        true,
        false,
        "human-only",
      ],
      ["routine.pause", "reversible", true, true, true, false, "human-only"],
      ["routine.resume", "reversible", true, true, true, false, "human-only"],
      [
        "routine.disable.preview",
        "reversible",
        true,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.disable.confirm",
        "consequential",
        true,
        true,
        true,
        false,
        "human-only",
      ],
      [
        "routine.run.preview",
        "reversible",
        true,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.run.confirm",
        "consequential",
        true,
        true,
        true,
        false,
        "human-only",
      ],
      ...(["update", "move"] as const).flatMap((verb) => [
        [
          `routine.${verb}.preview`,
          "reversible",
          true,
          false,
          true,
          false,
          "human-only",
        ],
        [
          `routine.${verb}.confirm`,
          "consequential",
          true,
          true,
          true,
          false,
          "human-only",
        ],
      ]),
      [
        "routine.trigger.list",
        "read",
        false,
        false,
        true,
        false,
        "unsupported",
      ],
      [
        "routine.trigger.create.preview",
        "reversible",
        false,
        false,
        true,
        false,
        "human-only",
      ],
      [
        "routine.trigger.create.confirm",
        "consequential",
        false,
        true,
        true,
        false,
        "human-only",
      ],
      [
        "routine.trigger.disable",
        "reversible",
        true,
        true,
        true,
        false,
        "human-only",
      ],
    ]);
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter((method) =>
        method.startsWith("routine."),
      ),
    ).toEqual(["routine.list", "routine.show", "routine.runs"]);
    expect(ROUTINE_FEATURE.operations[3].policy.confirmation).toBe("none");
    expect(
      ROUTINE_FEATURE.operations
        .filter(({ policy }) => policy.confirmation !== "none")
        .map(({ method }) => method),
    ).toEqual([
      "routine.create.confirm",
      "routine.disable.confirm",
      "routine.run.confirm",
      "routine.update.confirm",
      "routine.move.confirm",
      "routine.trigger.create.confirm",
    ]);
  });

  it("names the SDK operation and the unknown-event refusal", () => {
    expect(
      ROUTINE_FEATURE.operations.find(({ method }) => method === "routine.runs")
        ?.sdk,
    ).toEqual({ client: "local-node", operation: "listRoutineRuns" });
    expect(ROUTINE_ERROR_CODES).toContain("routine_event_unknown");
  });

  it("filters receipts on the mutations only", () => {
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.confirm",
        "routine.disable.confirm",
        "routine.move.confirm",
        "routine.pause",
        "routine.resume",
        "routine.run.confirm",
        "routine.update.confirm",
      ]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "routine.create.preview",
        "routine.disable.preview",
        "routine.move.preview",
        "routine.update.preview",
        "routine.list",
        "routine.run.preview",
        "routine.runs",
        "routine.show",
      ]),
    );
  });
});

describe("schedule precheck", () => {
  const precheck = {
    command: ["/bin/sh", "scripts/precheck.sh"],
    timeoutSeconds: 30,
  } as const;
  const skipped = {
    id: fireId,
    outcome: "skipped",
    recordedAt: at,
    routineId,
    scheduledAt: at,
    triggerKind: "cron",
  } as const;

  it("takes a precheck on a create and binds its digest in the preview", () => {
    expect(
      accepts(routineCreatePreviewParametersSchema, [
        { ...create, precheck },
        { ...create, precheck: { ...precheck, command: [] } },
        { ...create, precheck: { ...precheck, command: [""] } },
        { ...create, precheck: { ...precheck, timeoutSeconds: 0 } },
        { ...create, precheck: { ...precheck, timeoutSeconds: 301 } },
        {
          ...create,
          precheck: {
            ...precheck,
            command: Array.from({ length: 33 }, () => "a"),
          },
        },
      ]),
    ).toEqual([true, false, false, false, false, false]);
    expect(
      accepts(routineCreatePreviewResultSchema, [
        { ...preview, precheck, precheckDigest: digest },
        { ...preview, precheck },
        { ...preview, precheckDigest: digest },
      ]),
    ).toEqual([true, false, false]);
  });

  it("keeps the confirmed digest on a time routine and refuses a precheck on an event routine", () => {
    const confirmedPrecheck = { ...precheck, digest };
    expect(
      accepts(routineSchema, [
        { ...routine, precheck: confirmedPrecheck },
        { ...routine, precheck },
        {
          ...withoutNext,
          precheck: confirmedPrecheck,
          schedule: eventSchedule,
        },
      ]),
    ).toEqual([true, false, false]);
  });

  it("records a skip that names the precheck and a precheck failure with its reason", () => {
    expect(
      accepts(routineFireSchema, [
        { ...skipped, reason: "precheck_skipped" },
        { ...skipped, reason: "overlap" },
        { ...skipped, reason: "precheck_timeout" },
        { ...skipped, outcome: "failed", reason: "precheck_timeout" },
        { ...skipped, outcome: "failed", reason: "precheck_unconfirmed" },
        { ...skipped, outcome: "failed", reason: "precheck_failed" },
        { ...skipped, outcome: "failed", reason: "precheck_skipped" },
      ]),
    ).toEqual([true, true, false, true, true, true, false]);
  });
});
