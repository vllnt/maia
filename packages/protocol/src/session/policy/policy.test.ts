import { describe, expect, it } from "vitest";

import { protocolErrorSchema } from "../../envelope/index.js";
import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "../../executor/index.js";
import {
  sessionSpawnConfirmParametersSchema,
  sessionSpawnPreviewParametersSchema,
} from "../index.js";

import {
  EXECUTOR_HOST_ERROR_CODES,
  goalBudgetWithin,
  SESSION_PERMISSION_MODES,
  SESSION_PERMISSION_TIERS,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  type SessionGrant,
  sessionGrantWithin,
} from "./policy.js";

describe("executor ids", () => {
  it("keys each vendor permission table by a vendor id", () => {
    expect(Object.keys(SESSION_PERMISSION_MODES).toSorted()).toEqual(
      [...VENDOR_EXECUTOR_IDS].toSorted(),
    );
  });
});

describe("permission tiers", () => {
  it("rank every mode either vendor defines exactly once", () => {
    expect(SESSION_PERMISSION_TIERS.flat().toSorted()).toEqual(
      Object.values(SESSION_PERMISSION_MODES).flat().toSorted(),
    );
  });
});

describe("a delegated child's grant", () => {
  const sandboxed: SessionGrant = { hostAuthority: false };
  const host = (permission?: SessionGrant["permission"]): SessionGrant => ({
    hostAuthority: true,
    ...(permission === undefined ? {} : { permission }),
  });

  it("is inside any parent's when the child stays in the sandbox", () => {
    expect(sessionGrantWithin(sandboxed, sandboxed)).toBe(true);
    expect(sessionGrantWithin(sandboxed, host("plan"))).toBe(true);
  });

  it("needs host authority in the parent when the child has it", () => {
    expect(sessionGrantWithin(host("plan"), sandboxed)).toBe(false);
    expect(sessionGrantWithin(host("plan"), host("bypassPermissions"))).toBe(
      true,
    );
  });

  it("is refused when its mode ranks above the parent's, across executors", () => {
    expect(sessionGrantWithin(host("never"), host("default"))).toBe(false);
    expect(sessionGrantWithin(host("on-request"), host("default"))).toBe(false);
    expect(sessionGrantWithin(host("bypassPermissions"), host("never"))).toBe(
      false,
    );
  });

  it("is allowed at the parent's tier or below, across executors", () => {
    expect(sessionGrantWithin(host("untrusted"), host("default"))).toBe(true);
    expect(sessionGrantWithin(host("default"), host("untrusted"))).toBe(true);
    expect(sessionGrantWithin(host("plan"), host("default"))).toBe(true);
    expect(sessionGrantWithin(host("never"), host("dontAsk"))).toBe(true);
  });

  it("counts an unnamed mode as the highest in the child and the lowest in the parent", () => {
    expect(sessionGrantWithin(host(), host("bypassPermissions"))).toBe(true);
    expect(sessionGrantWithin(host(), host("never"))).toBe(false);
    expect(sessionGrantWithin(host("plan"), host())).toBe(true);
    expect(sessionGrantWithin(host("default"), host())).toBe(false);
  });
});

/** A sandboxed grant with a role, read from text so a name outside the table reaches the predicate. */
const role = (name: string): SessionGrant =>
  JSON.parse(
    JSON.stringify({ hostAuthority: false, role: name }),
  ) as SessionGrant;

describe("a child's role (D-363)", () => {
  it("admits a role whose operations the parent's role holds", () => {
    expect(sessionGrantWithin(role("worker"), role("orchestrator"))).toBe(true);
    expect(sessionGrantWithin(role("worker"), role("worker"))).toBe(true);
    expect(sessionGrantWithin(role("orchestrator"), role("orchestrator"))).toBe(
      true,
    );
  });

  it("refuses a role with operations the parent's role lacks", () => {
    expect(sessionGrantWithin(role("orchestrator"), role("worker"))).toBe(
      false,
    );
  });

  it("refuses a role the table does not hold, and no role, under a parent that names one", () => {
    expect(sessionGrantWithin(role("auditor"), role("orchestrator"))).toBe(
      false,
    );
    expect(sessionGrantWithin(role("worker"), role("auditor"))).toBe(false);
    expect(
      sessionGrantWithin({ hostAuthority: false }, role("orchestrator")),
    ).toBe(false);
  });

  it("bounds no role when the parent names none, as a principal's grant", () => {
    expect(
      sessionGrantWithin(role("orchestrator"), { hostAuthority: false }),
    ).toBe(true);
  });
});

describe("a child's goal budget (D-363)", () => {
  it("admits a limit up to the parent's remaining turns", () => {
    expect(goalBudgetWithin(5, 5)).toBe(true);
    expect(goalBudgetWithin(1, 5)).toBe(true);
  });

  it("refuses a limit above the remaining turns, any limit at 0 left, and no budget", () => {
    expect(goalBudgetWithin(6, 5)).toBe(false);
    expect(goalBudgetWithin(1, 0)).toBe(false);
    expect(goalBudgetWithin(undefined, 5)).toBe(false);
  });

  it("bounds nothing when the parent has no budget", () => {
    expect(goalBudgetWithin(10_000)).toBe(true);
    expect(goalBudgetWithin()).toBe(true);
  });
});

describe("a spawn request's budget and caps (D-363)", () => {
  const preview = {
    commandId: "command_spawn",
    executor: EXECUTOR_IDS.codex,
    parent: {
      children: { live: 0, total: 0 },
      depth: 0,
      role: "orchestrator",
      sessionId: "session_parent",
    },
    workspaceId: "workspace_01",
  } as const;
  const confirmation = {
    ...preview,
    expectedRevision: "0",
    inputDigest: "a".repeat(64),
    proof: "B".repeat(43),
    validUntil: "2026-11-27T10:00:00.000Z",
  };

  it("refuses a budget or caps key on the child or its parent until a field exists to compare", () => {
    const extra = [
      { budget: { limit: 5, unit: "turns" } },
      { caps: { concurrency: 1, depth: 1, fanOut: 1 } },
    ];
    expect(sessionSpawnPreviewParametersSchema.safeParse(preview).success).toBe(
      true,
    );
    expect(
      sessionSpawnConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    const asked = extra.flatMap((key) => [
      sessionSpawnPreviewParametersSchema.safeParse({ ...preview, ...key }),
      sessionSpawnPreviewParametersSchema.safeParse({
        ...preview,
        parent: { ...preview.parent, ...key },
      }),
      sessionSpawnConfirmParametersSchema.safeParse({
        ...confirmation,
        ...key,
      }),
    ]);
    expect(asked.map((result) => result.success)).toEqual(
      Array.from({ length: 6 }).fill(false),
    );
  });
});

describe("a send's resume refusals", () => {
  it("name the two reasons no resume can happen, as protocol error codes", () => {
    expect(SESSION_RESUME_REFUSED_ERROR_CODES).toEqual({
      archived: "session_archived",
      harness: "session_harness_unavailable",
    });
    expect(
      Object.values(SESSION_RESUME_REFUSED_ERROR_CODES).map(
        (code) =>
          protocolErrorSchema.safeParse({
            code,
            message: "The send cannot resume the Session.",
            retryable: false,
          }).success,
      ),
    ).toEqual([true, true]);
    expect(
      protocolErrorSchema.safeParse({
        code: "Session Archived",
        message: "The send cannot resume the Session.",
        retryable: false,
      }).success,
    ).toBe(false);
  });
});

describe("a host's executor sandbox refusals", () => {
  it("name each missing host prerequisite as a protocol error code", () => {
    expect(EXECUTOR_HOST_ERROR_CODES).toEqual({
      bubblewrap: "host_bubblewrap_missing",
      readDenials: "host_read_denial_in_tmp",
      socat: "host_socat_missing",
      userNamespaces: "host_user_namespaces_restricted",
    });
    Object.values(EXECUTOR_HOST_ERROR_CODES).forEach((code) => {
      expect(
        protocolErrorSchema.safeParse({
          code,
          message: "The host cannot run the executor's sandbox.",
          retryable: false,
        }).success,
      ).toBe(true);
    });
  });
});
