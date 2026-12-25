import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";

import {
  applyPiRpcIntegrationAuthorization,
  beginPiRpcIntegrationRevocation,
  createPiRpcIntegrationPlan,
  readPiRpcIntegrationPlan,
  settlePiRpcIntegrationRevocation,
  showPiRpcIntegrationAuthorization,
} from "./index.js";
import {
  applyPlan,
  databases,
  digest,
  later,
  makeDatabase,
  makePlan,
  policy,
  recordedAt,
  target,
} from "./testing/plans.js";

/** Copies rows into a table of another database, column by column. */
const copyRows = (
  database: DatabaseSync,
  table: string,
  rows: readonly Record<string, SQLOutputValue>[],
): void => {
  rows.forEach((row) => {
    const columns = Object.keys(row);
    database
      .prepare(
        `INSERT INTO ${table}(${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(row));
  });
};

/** A row with some of its columns replaced. */
const withColumns = (
  row: Record<string, SQLOutputValue>,
  columns: readonly (readonly [string, SQLOutputValue])[],
): Record<string, SQLOutputValue> =>
  Object.fromEntries([...Object.entries(row), ...columns]);

/**
 * A version-159 database, upgraded to the latest schema, that holds the
 * plan and the active authorization a Node on the previous pin wrote. The
 * rows are the current writer's with the interpreter version and the plan
 * digest swapped, which is all that differs between the two releases.
 */
const openWithPreviousPinAuthorization = (
  version: "24.19.0" | "24.22.1" = "24.22.1",
): DatabaseSync => {
  const current = makeDatabase();
  makePlan(current);
  applyPlan(current);
  const rowsOf = (table: string) =>
    current.prepare(`SELECT * FROM ${table}`).all();
  const [plan] = rowsOf("pi_rpc_authorization_plans");
  if (plan === undefined) throw new Error("The plan was not stored.");
  const writtenJson = String(plan.plan_json);
  const planJson = writtenJson.replace(
    '"interpreterVersion":"24.24.0"',
    `"interpreterVersion":"${version}"`,
  );
  expect(planJson).not.toBe(writtenJson);
  const planDigest = digest(planJson);
  const previous = new DatabaseSync(":memory:");
  databases.push(previous);
  configureDatabase(previous);
  applyMigrations(previous, 159, recordedAt);
  copyRows(
    previous,
    "pi_rpc_artifact_manifests",
    rowsOf("pi_rpc_artifact_manifests"),
  );
  copyRows(
    previous,
    "pi_rpc_artifact_manifest_entries",
    rowsOf("pi_rpc_artifact_manifest_entries"),
  );
  copyRows(previous, "pi_rpc_authorization_plans", [
    withColumns(plan, [
      ["interpreter_version", version],
      ["plan_bytes", Buffer.byteLength(planJson)],
      ["plan_digest", planDigest],
      ["plan_json", planJson],
    ]),
  ]);
  copyRows(
    previous,
    "pi_rpc_authorization_revisions",
    rowsOf("pi_rpc_authorization_revisions").map((row) =>
      withColumns(row, [["plan_digest", planDigest]]),
    ),
  );
  applyMigrations(previous, LATEST_SCHEMA_VERSION, recordedAt);
  return previous;
};

afterEach(() => {
  databases.splice(0).forEach((database) => {
    database.close();
  });
});

describe("a plan stored on an earlier Node pin", () => {
  it("reads the previous Node pin's plan and authorization, and re-plans on the current one", () => {
    const database = openWithPreviousPinAuthorization();
    expect(
      readPiRpcIntegrationPlan(database, "plan_pi_rpc_01")?.target.artifact
        .interpreterVersion,
    ).toBe("24.22.1");
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.22.1" },
        planId: "plan_pi_rpc_01",
        state: "active",
      },
    });
    const replanned = createPiRpcIntegrationPlan(database, {
      commandId: "plan_command_02",
      planId: "plan_pi_rpc_02",
      recordedAt: later(2000),
      requestDigest: digest("replan request"),
      target: target(),
    });
    expect(replanned.plan.target.artifact.interpreterVersion).toBe("24.24.0");
    applyPiRpcIntegrationAuthorization(database, {
      commandId: "apply_command_02",
      planId: "plan_pi_rpc_02",
      policy,
      recordedAt: later(3000),
      requestDigest: digest("reapply request"),
    });
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.24.0" },
        planId: "plan_pi_rpc_02",
        state: "active",
      },
    });
  });

  it("reads a plan stored on Node.js 24.19.0", () => {
    const database = openWithPreviousPinAuthorization("24.19.0");
    expect(
      readPiRpcIntegrationPlan(database, "plan_pi_rpc_01")?.target.artifact
        .interpreterVersion,
    ).toBe("24.19.0");
  });

  it("refuses to apply an unexpired plan stored on the previous Node pin", () => {
    const database = openWithPreviousPinAuthorization();
    expect(() =>
      applyPiRpcIntegrationAuthorization(database, {
        commandId: "apply_command_02",
        planId: "plan_pi_rpc_01",
        policy,
        recordedAt: later(1500),
        requestDigest: digest("apply previous pin"),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message:
          "The Pi RPC integration plan names another Node.js version; plan again.",
      }),
    );
  });

  it("revokes and removes an authorization the previous Node pin applied", () => {
    const database = openWithPreviousPinAuthorization();
    expect(
      beginPiRpcIntegrationRevocation(database, {
        commandId: "remove_command_01",
        recordedAt: later(2000),
        requestDigest: digest("remove"),
      }).authorization,
    ).toMatchObject({
      artifact: { interpreterVersion: "24.22.1" },
      state: "revoking",
    });
    expect(
      settlePiRpcIntegrationRevocation(database, {
        commandId: "remove_settle_01",
        outcome: "revoked",
        recordedAt: later(2100),
        requestDigest: digest("remove settle"),
      }),
    ).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.22.1" },
        state: "revoked",
      },
      remainingUnsettledPermits: 0,
    });
  });
});

describe("the plan an apply turns into an authorization", () => {
  it("refuses a plan identifier no plan has", () => {
    const database = makeDatabase();
    makePlan(database);
    expect(() =>
      applyPiRpcIntegrationAuthorization(database, {
        commandId: "apply_command_01",
        planId: "plan_pi_rpc_99",
        policy,
        recordedAt: later(1000),
        requestDigest: digest("apply unknown plan"),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "resource_not_found",
        message: "The Pi RPC integration plan was not found.",
      }),
    );
  });

  it("refuses an apply recorded before the plan was made", () => {
    const database = makeDatabase();
    makePlan(database);
    expect(() =>
      applyPiRpcIntegrationAuthorization(database, {
        commandId: "apply_command_01",
        planId: "plan_pi_rpc_01",
        policy,
        recordedAt: later(-1),
        requestDigest: digest("apply before the plan"),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message:
          "The Pi RPC integration plan is expired or temporally invalid.",
      }),
    );
  });
});
