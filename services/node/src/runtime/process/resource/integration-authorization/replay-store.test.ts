import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  makeMigratedTestDatabase,
  makeMigratedTestDatabaseFile,
} from "../../../../testing/database.js";

import {
  applyCodexIntegrationAuthorization,
  beginCodexIntegrationRevocation,
  createCodexIntegrationPlan,
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  settleCodexIntegrationPermit,
  settleCodexIntegrationRevocation,
  showCodexIntegrationAuthorization,
  startCodexIntegrationPermit,
} from "./index.js";

// The store under a wall clock that steps back (see replay-store.ts): what
// already happened records the latest time, and new work waits for the clock.

const policyV1 = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const createDatabase = (): DatabaseSync =>
  makeMigratedTestDatabase("2026-08-16T00:00:00.000Z");

const createPlan = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly planId: string;
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
) =>
  createCodexIntegrationPlan(database, {
    ...input,
    target: {
      ...policyV1,
      executableIdentity: {
        device: "16777234",
        inode: "123456789",
        sizeBytes: "1048576",
      },
      executablePath: "/opt/maia/bin/codex",
      executableSha256: "0123456789abcdef".repeat(4),
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });

const applyPlan = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly planId: string;
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
) =>
  applyCodexIntegrationAuthorization(database, { ...input, policy: policyV1 });

/** The error a command throws, or undefined when it succeeds. */
const refusal = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

const clockBehind = { code: "storage_conflict", retryable: true } as const;

/** A permit issued, dispatched and started 21 minutes ahead of a clock that then steps back. */
const dispatchAheadOfClock = (database: DatabaseSync) => {
  createPlan(database, {
    commandId: "command_plan_clock_back",
    planId: "plan_clock_back",
    recordedAt: "2026-08-16T14:00:00.000Z",
    requestDigest: "digest-plan-clock-back",
  });
  applyPlan(database, {
    commandId: "command_apply_clock_back",
    planId: "plan_clock_back",
    recordedAt: "2026-08-16T14:00:01.000Z",
    requestDigest: "digest-apply-clock-back",
  });
  const issued = issueCodexIntegrationPermit(database, {
    commandId: "command_issue_clock_back",
    fenceId: "fence_clock_back",
    ownerKind: "codex-session",
    policy: policyV1,
    recordedAt: "2026-08-16T14:21:02.000Z",
    requestDigest: "digest-issue-clock-back",
    scopeCommandId: "scope_clock_back",
  });
  dispatchCodexIntegrationPermit(database, {
    commandId: "command_dispatch_clock_back",
    permitId: issued.permit.id,
    policy: policyV1,
    recordedAt: "2026-08-16T14:21:02.100Z",
    requestDigest: "digest-dispatch-clock-back",
    revision: "1",
  });
  return issued.permit.id;
};

const startAheadOfClock = (database: DatabaseSync) => {
  const permitId = dispatchAheadOfClock(database);
  startCodexIntegrationPermit(database, {
    commandId: "command_start_clock_back",
    permitId,
    policy: policyV1,
    processTreeId: "tree_clock_back",
    recordedAt: "2026-08-16T14:21:02.200Z",
    requestDigest: "digest-start-clock-back",
    revision: "1",
  });
  return permitId;
};

describe("integration authorization storage under a wall clock that steps back", () => {
  it("settles a started permit after the wall clock steps back, at the latest time it recorded", () => {
    const database = createDatabase();
    const permitId = startAheadOfClock(database);
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_clock_back",
      permitId,
      reason: "completed",
      recordedAt: "2026-08-16T14:00:05.000Z",
      requestDigest: "digest-settle-clock-back",
    });
    expect(settled.permit).toMatchObject({
      state: "terminal",
      terminalAt: "2026-08-16T14:21:02.200Z",
      terminalReason: "completed",
    });
    expect(
      showCodexIntegrationAuthorization(database)?.activeUnsettledPermits,
    ).toBe(0);
    database.close();
  });

  it("fences cleanup_unknown after the wall clock steps back behind a revocation", () => {
    const database = createDatabase();
    const permitId = startAheadOfClock(database);
    beginCodexIntegrationRevocation(database, {
      commandId: "command_revoke_clock_back",
      recordedAt: "2026-08-16T14:21:03.000Z",
      requestDigest: "digest-revoke-clock-back",
    });
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_unknown_clock_back",
      permitId,
      reason: "cleanup_unknown",
      recordedAt: "2026-08-16T14:00:05.000Z",
      requestDigest: "digest-settle-unknown-clock-back",
    });
    expect(settled.permit).toMatchObject({
      state: "terminal",
      terminalAt: "2026-08-16T14:21:03.000Z",
      terminalReason: "cleanup_unknown",
    });
    expect(
      showCodexIntegrationAuthorization(database)?.authorization.state,
    ).toBe("cleanup_unknown");
    database.close();
  });

  it("settles a removal after the wall clock steps back, at the latest time it recorded", () => {
    const database = createDatabase();
    const permitId = startAheadOfClock(database);
    beginCodexIntegrationRevocation(database, {
      commandId: "command_remove_clock_back",
      recordedAt: "2026-08-16T14:21:03.000Z",
      requestDigest: "digest-remove-clock-back",
    });
    settleCodexIntegrationPermit(database, {
      commandId: "command_settle_remove_clock_back",
      permitId,
      reason: "revoked_after_start",
      recordedAt: "2026-08-16T14:00:05.000Z",
      requestDigest: "digest-settle-remove-clock-back",
    });
    const settled = settleCodexIntegrationRevocation(database, {
      commandId: "command_remove_settle_clock_back",
      outcome: "revoked",
      recordedAt: "2026-08-16T14:00:06.000Z",
      requestDigest: "digest-remove-settle-clock-back",
    });
    expect(settled).toMatchObject({
      authorization: { state: "revoked" },
      recordedAt: "2026-08-16T14:21:03.000Z",
    });
    database.close();
  });

  it("never lets an expired plan or permit become valid after the wall clock steps back", () => {
    const database = createDatabase();
    const permitId = dispatchAheadOfClock(database);
    const start = (recordedAt: string) =>
      startCodexIntegrationPermit(database, {
        commandId: `command_start_${recordedAt}`,
        permitId,
        policy: policyV1,
        processTreeId: "tree_expired_clock_back",
        recordedAt,
        requestDigest: `digest-start-${recordedAt}`,
        revision: "1",
      });
    expect(start("2026-08-16T14:21:30.000Z").permit.state).toBe("dispatching");
    expect(refusal(() => start("2026-08-16T14:21:10.000Z"))).toMatchObject(
      clockBehind,
    );
    const plans = createDatabase();
    createPlan(plans, {
      commandId: "command_plan_expired_clock_back",
      planId: "plan_expired_clock_back",
      recordedAt: "2026-08-16T14:00:00.000Z",
      requestDigest: "digest-plan-expired-clock-back",
    });
    const apply = (recordedAt: string) =>
      applyPlan(plans, {
        commandId: `command_apply_${recordedAt}`,
        planId: "plan_expired_clock_back",
        recordedAt,
        requestDigest: `digest-apply-${recordedAt}`,
      });
    expect(refusal(() => apply("2026-08-16T14:06:00.000Z"))).toMatchObject({
      code: "storage_conflict",
      retryable: false,
    });
    expect(refusal(() => apply("2026-08-16T14:02:00.000Z"))).toMatchObject(
      clockBehind,
    );
    expect(showCodexIntegrationAuthorization(plans)).toBeUndefined();
    plans.close();
    database.close();
  });

  it("settles a dispatching permit failed, not expired, behind a revocation", () => {
    const database = createDatabase();
    const permitId = dispatchAheadOfClock(database);
    beginCodexIntegrationRevocation(database, {
      commandId: "command_revoke_dispatching_clock_back",
      recordedAt: "2026-08-16T14:21:20.000Z",
      requestDigest: "digest-revoke-dispatching-clock-back",
    });
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_dispatching_clock_back",
      permitId,
      reason: "cleanup_unknown",
      recordedAt: "2026-08-16T14:21:05.000Z",
      requestDigest: "digest-settle-dispatching-clock-back",
    });
    expect(settled.permit).toMatchObject({
      terminalAt: "2026-08-16T14:21:20.000Z",
      terminalReason: "failed",
    });
    database.close();
  });

  it("clamps a settlement from before 1970 to the latest time it recorded", () => {
    const database = createDatabase();
    const permitId = startAheadOfClock(database);
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_before_epoch",
      permitId,
      reason: "completed",
      recordedAt: "1969-12-31T23:59:59.000Z",
      requestDigest: "digest-settle-before-epoch",
    });
    expect(settled.permit.terminalAt).toBe("2026-08-16T14:21:02.200Z");
    database.close();
  });

  it("does not raise the high-water mark for a command the store refuses as malformed", () => {
    const database = createDatabase();
    expect(
      refusal(() =>
        createPlan(database, {
          commandId: "",
          planId: "plan_malformed_ahead",
          recordedAt: "2099-01-01T00:00:00.000Z",
          requestDigest: "digest-plan-malformed-ahead",
        }),
      ),
    ).toMatchObject({
      code: "storage_failed",
      message: expect.stringMatching(/command identifier/u),
    });
    expect(() => dispatchAheadOfClock(database)).not.toThrow();
    database.close();
  });

  it("refuses to create a plan while the clock is behind the high-water mark", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_ahead",
      planId: "plan_ahead",
      recordedAt: "2026-08-16T14:21:00.000Z",
      requestDigest: "digest-plan-ahead",
    });
    expect(
      refusal(() =>
        createPlan(database, {
          commandId: "command_plan_behind",
          planId: "plan_behind",
          recordedAt: "2026-08-16T14:00:00.000Z",
          requestDigest: "digest-plan-behind",
        }),
      ),
    ).toMatchObject(clockBehind);
    database.close();
  });

  it("settles a removal cleanup_unknown from behind, at the revocation's start", () => {
    const database = createDatabase();
    startAheadOfClock(database);
    beginCodexIntegrationRevocation(database, {
      commandId: "command_remove_unknown_clock_back",
      recordedAt: "2026-08-16T14:21:03.000Z",
      requestDigest: "digest-remove-unknown-clock-back",
    });
    const settled = settleCodexIntegrationRevocation(database, {
      commandId: "command_remove_settle_unknown_clock_back",
      outcome: "cleanup_unknown",
      recordedAt: "2026-08-16T14:00:06.000Z",
      requestDigest: "digest-remove-settle-unknown-clock-back",
    });
    expect(settled).toMatchObject({
      authorization: { state: "cleanup_unknown" },
      recordedAt: "2026-08-16T14:21:03.000Z",
    });
    database.close();
  });

  it("fences cleanup_unknown at the revocation's start even when the high-water mark lags it", () => {
    const database = createDatabase();
    const permitId = startAheadOfClock(database);
    beginCodexIntegrationRevocation(database, {
      commandId: "command_revoke_lagging_mark",
      recordedAt: "2026-08-16T14:21:03.000Z",
      requestDigest: "digest-revoke-lagging-mark",
    });
    database
      .prepare("UPDATE integration_authorization_clock SET high_water_ms = ?")
      .run(Date.parse("2026-08-16T14:21:02.200Z"));
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_lagging_mark",
      permitId,
      reason: "cleanup_unknown",
      recordedAt: "2026-08-16T14:00:05.000Z",
      requestDigest: "digest-settle-lagging-mark",
    });
    expect(settled.permit.terminalAt).toBe("2026-08-16T14:21:03.000Z");
    database.close();
  });

  it("keeps the high-water mark where it was when the store refuses an invalid plan dated far ahead", () => {
    const database = createDatabase();
    expect(
      refusal(() =>
        createCodexIntegrationPlan(database, {
          commandId: "command_plan_invalid_ahead",
          planId: "plan_invalid_ahead",
          recordedAt: "2099-01-01T00:00:00.000Z",
          requestDigest: "digest-plan-invalid-ahead",
          target: {
            ...policyV1,
            executableIdentity: {
              device: "16777234",
              inode: "123456789",
              sizeBytes: "1048576",
            },
            executablePath: "/opt/maia/bin/codex",
            executableSha256: "not-a-digest",
            ownerKinds: ["codex-probe", "codex-session"],
          },
        }),
      ),
    ).toMatchObject({ code: "storage_failed" });
    expect(highWaterMs(database)).toBe(0);
    expect(() => dispatchAheadOfClock(database)).not.toThrow();
    database.close();
  });

  it("refuses a command dated after the year 9999 before it moves the high-water mark", () => {
    const database = createDatabase();
    expect(
      refusal(() =>
        createPlan(database, {
          commandId: "command_plan_year_10000",
          planId: "plan_year_10000",
          recordedAt: "+010000-01-01T00:00:00.000Z",
          requestDigest: "digest-plan-year-10000",
        }),
      ),
    ).toMatchObject({
      code: "storage_failed",
      message: expect.stringMatching(/9999-12-31T23:59:59\.999Z/u),
    });
    expect(highWaterMs(database)).toBe(0);
    expect(() => dispatchAheadOfClock(database)).not.toThrow();
    database.close();
  });

  it("moves the high-water mark forward only, across two connections to one store", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-store-clock-"));
    const path = join(root, "node.sqlite");
    const first = makeMigratedTestDatabaseFile(
      path,
      "2026-08-16T00:00:00.000Z",
    );
    const second = new DatabaseSync(path);
    dispatchAheadOfClock(first);
    expect(
      refusal(() =>
        createPlan(second, {
          commandId: "command_plan_second_behind",
          planId: "plan_second_behind",
          recordedAt: "2026-08-16T14:00:00.000Z",
          requestDigest: "digest-plan-second-behind",
        }),
      ),
    ).toMatchObject(clockBehind);
    expect(highWaterMs(second)).toBe(Date.parse("2026-08-16T14:21:02.100Z"));
    first.close();
    second.close();
    rmSync(root, { force: true, recursive: true });
  });
});

const highWaterMs = (database: DatabaseSync): unknown =>
  database
    .prepare(
      "SELECT high_water_ms AS value FROM integration_authorization_clock",
    )
    .get()?.value;
