import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import { planExpiredBeforeApply, withReplay } from "./replay-store.js";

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

const FAR_AHEAD = "2099-01-01T00:00:00.000Z";

const codexTarget = (executableSha256: string) => ({
  ...policyV1,
  executableIdentity: {
    device: "16777234",
    inode: "123456789",
    sizeBytes: "1048576",
  },
  executablePath: "/opt/maia/bin/codex",
  executableSha256,
  ownerKinds: ["codex-probe", "codex-session"] as const,
});

const planAt = (database: DatabaseSync, planId: string, recordedAt: string) =>
  createPlan(database, {
    commandId: `command_${planId}`,
    planId,
    recordedAt,
    requestDigest: `digest-${planId}`,
  });

const applyFarAhead = (
  database: DatabaseSync,
  planId: string,
  policy: {
    readonly adapterVersion: string;
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  } = policyV1,
) =>
  applyCodexIntegrationAuthorization(database, {
    commandId: `command_apply_far_${planId}`,
    planId,
    policy,
    recordedAt: FAR_AHEAD,
    requestDigest: `digest-apply-far-${planId}`,
  });

const settleStarted = (database: DatabaseSync, permitId: string) =>
  settleCodexIntegrationPermit(database, {
    commandId: "command_settle_before_far",
    permitId,
    reason: "completed",
    recordedAt: "2026-08-16T14:21:03.000Z",
    requestDigest: "digest-settle-before-far",
  });

type FarAheadCase = {
  /** The refusal's code; absent for a command that answers. */
  readonly code?: string;
  readonly command: (database: DatabaseSync) => unknown;
  /** The mark afterwards; absent keeps the mark it had before. */
  readonly highWater?: string;
  readonly name: string;
  readonly setup?: (database: DatabaseSync) => void;
};

/** Every way the store answers a command dated far ahead without running it. */
const farAheadCases: readonly FarAheadCase[] = [
  {
    code: "storage_conflict",
    command: (database) =>
      applyFarAhead(database, "plan_stale", {
        ...policyV1,
        adapterVersion: "codex-stale",
      }),
    name: "an apply with a stale policy",
    setup: (database) =>
      planAt(database, "plan_stale", "2026-08-16T14:00:00.000Z"),
  },
  {
    code: "storage_conflict",
    command: (database) => applyFarAhead(database, "plan_while_revoking"),
    name: "an apply while the approval is being removed",
    setup: (database) => {
      startAheadOfClock(database);
      beginCodexIntegrationRevocation(database, {
        commandId: "command_revoke_before_far",
        recordedAt: "2026-08-16T14:21:03.000Z",
        requestDigest: "digest-revoke-before-far",
      });
      planAt(database, "plan_while_revoking", "2026-08-16T14:21:04.000Z");
    },
  },
  {
    code: "storage_conflict",
    command: (database) => applyFarAhead(database, "plan_while_unsettled"),
    name: "an apply while a permit is unsettled",
    setup: (database) => {
      startAheadOfClock(database);
      planAt(database, "plan_while_unsettled", "2026-08-16T14:21:04.000Z");
    },
  },
  {
    code: "storage_conflict",
    command: (database) => applyFarAhead(database, "plan_clock_back"),
    name: "an apply of a plan applied before, whose expiry the mark has passed",
    setup: (database) => {
      settleStarted(database, startAheadOfClock(database));
    },
  },
  {
    command: (database) =>
      createCodexIntegrationPlan(database, {
        commandId: "command_plan_once",
        planId: "plan_once",
        recordedAt: FAR_AHEAD,
        requestDigest: "digest-plan_once",
        target: codexTarget("not-a-digest"),
      }),
    name: "a duplicate command with an invalid payload",
    setup: (database) =>
      planAt(database, "plan_once", "2026-08-16T14:00:00.000Z"),
  },
  {
    code: "storage_conflict",
    command: (database) =>
      createPlan(database, {
        commandId: "command_plan_once",
        planId: "plan_once",
        recordedAt: FAR_AHEAD,
        requestDigest: "digest-other-input",
      }),
    name: "a command identifier reused with other input",
    setup: (database) =>
      planAt(database, "plan_once", "2026-08-16T14:00:00.000Z"),
  },
  {
    code: "storage_failed",
    command: (database) =>
      createCodexIntegrationPlan(database, {
        commandId: "command_plan_invalid",
        planId: "plan_invalid",
        recordedAt: FAR_AHEAD,
        requestDigest: "digest-plan-invalid",
        target: codexTarget("not-a-digest"),
      }),
    name: "an invalid payload",
  },
  {
    code: "storage_failed",
    command: (database) =>
      createPlan(database, {
        commandId: "",
        planId: "plan_no_command",
        recordedAt: FAR_AHEAD,
        requestDigest: "digest-plan-no-command",
      }),
    name: "an empty command identifier",
  },
  {
    code: "storage_failed",
    command: (database) =>
      createPlan(database, {
        commandId: "command_plan_bad_digest",
        planId: "plan_bad_digest",
        recordedAt: FAR_AHEAD,
        requestDigest: "not a digest!",
      }),
    name: "a malformed request digest",
  },
  {
    code: "storage_failed",
    command: (database) =>
      planAt(database, "plan_year_10000", "+010000-01-01T00:00:00.000Z"),
    name: "a time after 9999-12-31T23:59:59.999Z",
  },
  {
    code: "storage_conflict",
    command: (database) => applyFarAhead(database, "plan_expired"),
    highWater: "2026-08-16T14:05:00.000Z",
    name: "an apply whose plan expired, which raises the mark to the plan's expiry",
    setup: (database) =>
      planAt(database, "plan_expired", "2026-08-16T14:00:00.000Z"),
  },
];

describe("the high-water mark after a command dated far ahead that the store does not run", () => {
  it.each(farAheadCases)("$name", ({ code, command, highWater, setup }) => {
    const database = createDatabase();
    setup?.(database);
    const before = highWaterMs(database);
    expect(refusal(() => command(database))).toMatchObject(
      code === undefined ? {} : { code },
    );
    if (code === undefined)
      expect(refusal(() => command(database))).toBeUndefined();
    expect(highWaterMs(database)).toBe(
      highWater === undefined ? before : Date.parse(highWater),
    );
    database.close();
  });
});

const SOURCE_ROOT = join(import.meta.dirname, "../../../..");

/** The Node's source files, without tests or migrations. */
const nodeSources = (): readonly {
  readonly path: string;
  readonly text: string;
}[] =>
  readdirSync(SOURCE_ROOT, { recursive: true })
    .map(String)
    .filter(
      (path) =>
        path.endsWith(".ts") &&
        !path.endsWith(".test.ts") &&
        !path.startsWith("storage/migrations/"),
    )
    .map((path) => ({
      path,
      text: readFileSync(join(SOURCE_ROOT, path), "utf8"),
    }));

const CLOCK_WRITE =
  /\b(?:UPDATE|INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM)\s+integration_authorization_clock\b/giu;

describe("the writer of the integration authorization high-water mark", () => {
  it("is raiseStoreClock alone, called once for a command that commits and once for an expired plan's refusal", () => {
    const sources = nodeSources();
    const writers = sources.filter(({ text }) => text.match(CLOCK_WRITE));
    expect(writers.map(({ path }) => path)).toEqual([
      "runtime/process/resource/integration-authorization/replay-store.ts",
    ]);
    const store = writers[0]?.text ?? "";
    expect(store.match(CLOCK_WRITE)).toHaveLength(1);
    expect(store.match(/\bRAISE_CLOCK_SQL\b/gu)).toHaveLength(2);
    expect(
      sources
        .filter(({ text }) => /\braiseStoreClock\b/u.test(text))
        .map(({ path }) => path),
    ).toEqual([
      "runtime/process/resource/integration-authorization/replay-store.ts",
    ]);
    expect(store.match(/\braiseStoreClock\(/gu)).toHaveLength(2);
    expect(store.match(/\braiseStoreClock = /gu)).toHaveLength(1);
  });
});

describe("a refusal that raises the high-water mark", () => {
  it("commits the raise alone, undoing the command's other writes", () => {
    const database = createDatabase();
    const expiresAtMs = Date.parse("2026-08-16T14:05:00.000Z");
    const refused = refusal(() =>
      withReplay(
        database,
        {
          commandId: "command_apply_written",
          method: "integration.apply.codex",
          recordedAt: FAR_AHEAD,
          requestDigest: "digest-apply-written",
        },
        () => {
          database
            .prepare(
              `INSERT INTO integration_authorization_command_replays(
                command_id, method, request_digest, result_json, created_at
              ) VALUES ('command_written_before_refusal', 'integration.apply.codex',
                'digest-written', '{}', ?)`,
            )
            .run(FAR_AHEAD);
          throw planExpiredBeforeApply(expiresAtMs);
        },
      ),
    );
    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The integration plan expired before apply.",
    });
    expect(highWaterMs(database)).toBe(expiresAtMs);
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM integration_authorization_command_replays",
        )
        .get()?.count,
    ).toBe(0);
    database.close();
  });
});
