import { describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { commitCommand } from "../storage/journal/index.js";

import {
  commitBootstrap,
  type CommitInput,
  readBootstrapOwnership,
  replayBootstrap,
} from "./store.js";
import {
  bootstrapApplyRequest,
  bootstrapBinding,
  bootstrapInputDigest,
  COMMITTED_COUNTS,
  EMPTY_COUNTS,
  EXPIRES_AT,
  IDENTITY_TABLES,
  openBootstrapDatabase,
  RECORDED_AT,
  writeCounts,
} from "./testing/bootstrap-database.js";

const input: CommitInput = {
  binding: bootstrapBinding,
  expiresAt: EXPIRES_AT,
  inputDigest: bootstrapInputDigest,
  now: () => RECORDED_AT,
  previewId: "preview_1",
};

const MILLISECOND_BEFORE_EXPIRY = new Date(
  Date.parse(EXPIRES_AT) - 1,
).toISOString();

const codeOf = (operation: () => unknown): string | undefined => {
  try {
    operation();
    return undefined;
  } catch (error) {
    return error instanceof NodeRuntimeError ? error.code : String(error);
  }
};

const ALTERED_REQUESTS = [
  ["another owner name", { ownerDisplayName: "Grace Hopper" }],
  ["another workspace name", { workspaceName: "Compilers" }],
  ["another preview identifier", { previewId: "preview_2" }],
] as const;

const WRITE_POINTS = [
  ...IDENTITY_TABLES.map((table) => ({ event: "INSERT", table })),
  { event: "INSERT", table: "aggregate_revisions" },
  { event: "INSERT", table: "domain_events" },
  { event: "INSERT", table: "command_receipts" },
  { event: "UPDATE", table: "command_receipts" },
] as const;

describe("bootstrap store", () => {
  it("refuses a commit from the expiry instant on and writes nothing", () => {
    const database = openBootstrapDatabase();

    [EXPIRES_AT, "2026-10-23T09:03:00.000Z"].forEach((instant) => {
      expect(
        codeOf(() =>
          commitBootstrap(database, { ...input, now: () => instant }),
        ),
      ).toBe("bootstrap_preview_expired");
    });

    expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
    expect(
      commitBootstrap(database, {
        ...input,
        now: () => MILLISECOND_BEFORE_EXPIRY,
      }).delivery,
    ).toBe("new");
  });

  it("samples the clock once, inside the write transaction, and stamps every row with it", () => {
    const database = openBootstrapDatabase();
    const inTransaction: boolean[] = [];

    commitBootstrap(database, {
      ...input,
      now: () => {
        inTransaction.push(database.isTransaction);
        return MILLISECOND_BEFORE_EXPIRY;
      },
    });

    expect(inTransaction).toEqual([true]);
    expect(
      database
        .prepare(
          "SELECT created_at AS createdAt FROM command_receipts WHERE command_id = 'command_1'",
        )
        .get(),
    ).toEqual({ createdAt: MILLISECOND_BEFORE_EXPIRY });
  });

  it("writes every identity row, one event and one receipt in one commit", () => {
    const database = openBootstrapDatabase();

    const result = commitBootstrap(database, input);

    expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    expect(readBootstrapOwnership(database)).toBe("owned");
    expect(result).toMatchObject({
      bootstrapRevision: "1",
      commandId: "command_1",
      delivery: "new",
      method: "team-workspace.bootstrap.apply",
      receipt: {
        actorId: "user_1",
        aggregateRevision: "1",
        method: "team-workspace.bootstrap.apply",
        target: { id: "node_1", type: "control-node-bootstrap" },
      },
      releaseQualified: false,
      role: "owner",
    });
    expect(
      database
        .prepare(
          "SELECT payload_json AS payload FROM domain_events WHERE command_id = 'command_1'",
        )
        .get(),
    ).toEqual({
      payload: JSON.stringify({
        clientId: "client_1",
        deviceId: "device_1",
        nodeId: "node_1",
        role: "owner",
        teamWorkspaceId: "team_workspace_1",
        userId: "user_1",
      }),
    });
  });

  it("binds the owner to a local OS-profile Device, a CLI client and a team Workspace", () => {
    const database = openBootstrapDatabase();

    commitBootstrap(database, input);

    expect(
      database
        .prepare("SELECT authentication_kind AS kind FROM team_devices")
        .get(),
    ).toEqual({ kind: "local-os-profile-owner" });
    expect(
      database.prepare("SELECT kind FROM team_client_registrations").get(),
    ).toEqual({ kind: "cli" });
    expect(
      database.prepare("SELECT kind, name FROM team_workspaces").get(),
    ).toEqual({ kind: "team-workspace", name: "Analytical Engines" });
    expect(
      database
        .prepare("SELECT role FROM team_workspace_user_memberships")
        .get(),
    ).toEqual({ role: "owner" });
    expect(
      database
        .prepare(
          "SELECT team_workspace_id AS id FROM team_client_active_contexts",
        )
        .get(),
    ).toEqual({ id: "team_workspace_1" });
  });

  it("classifies an empty, complete and partial Node", () => {
    const empty = openBootstrapDatabase();
    expect(readBootstrapOwnership(empty)).toBe("unowned");

    const complete = openBootstrapDatabase();
    commitBootstrap(complete, input);
    expect(readBootstrapOwnership(complete)).toBe("owned");

    const partial = openBootstrapDatabase();
    partial.exec(
      `INSERT INTO team_users(user_id, display_name, state, revision,
         created_at, updated_at)
       VALUES ('user_x', 'Stray', 'active', 1, '${RECORDED_AT}', '${RECORDED_AT}')`,
    );
    expect(readBootstrapOwnership(partial)).toBe("partial");
    expect(codeOf(() => commitBootstrap(partial, input))).toBe(
      "bootstrap_integrity_failed",
    );
    expect(writeCounts(partial).receipts).toBe(0);
  });

  it("fails closed when the bootstrap receipt lost its revision", () => {
    const database = openBootstrapDatabase();
    commitBootstrap(database, input);
    database.exec("UPDATE command_receipts SET aggregate_revision = 0");
    expect(readBootstrapOwnership(database)).toBe("partial");
    expect(codeOf(() => commitBootstrap(database, input))).toBe(
      "bootstrap_integrity_failed",
    );
  });

  it("refuses a second bootstrap and leaves the owner untouched", () => {
    const database = openBootstrapDatabase();
    commitBootstrap(database, input);
    const second: CommitInput = {
      ...input,
      binding: {
        ...bootstrapBinding,
        commandId: "command_2",
        userId: "user_2",
      },
    };

    expect(codeOf(() => commitBootstrap(database, second))).toBe(
      "bootstrap_already_completed",
    );
    expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    expect(
      database.prepare("SELECT user_id AS id FROM team_users").get(),
    ).toEqual({ id: "user_1" });
  });

  it("replays the stored result for the same command and digest", () => {
    const database = openBootstrapDatabase();
    const first = commitBootstrap(database, input);

    const replay = replayBootstrap(database, bootstrapApplyRequest);

    expect(replay).toEqual({ ...first, delivery: "duplicate" });
    expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
  });

  it("rejects the same command with another digest and ignores unknown commands", () => {
    const database = openBootstrapDatabase();
    commitBootstrap(database, input);

    expect(
      codeOf(() =>
        replayBootstrap(database, {
          ...bootstrapApplyRequest,
          inputDigest: `sha256:${"0".repeat(64)}`,
        }),
      ),
    ).toBe("idempotency_conflict");
    expect(
      replayBootstrap(database, {
        ...bootstrapApplyRequest,
        commandId: "command_unknown",
      }),
    ).toBeUndefined();
  });

  it.each(ALTERED_REQUESTS)(
    "refuses to replay the committed command with %s",
    (_label, change) => {
      const database = openBootstrapDatabase();
      commitBootstrap(database, input);

      expect(
        codeOf(() =>
          replayBootstrap(database, { ...bootstrapApplyRequest, ...change }),
        ),
      ).toBe("bootstrap_binding_mismatch");
      expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    },
  );

  it("rejects a command identifier another operation already used", () => {
    const database = openBootstrapDatabase();
    commitCommand(
      database,
      {
        actorId: "actor_1",
        aggregateId: "project_1",
        aggregateType: "project",
        commandId: "command_1",
        eventPayloadJson: "{}",
        eventType: "project.created",
        expectedRevision: 0n,
        method: "project.create",
        requestDigest: "a".repeat(64),
        resultJson: "{}",
        targetId: "project_1",
        targetType: "project",
      },
      RECORDED_AT,
    );

    expect(codeOf(() => commitBootstrap(database, input))).toBe(
      "idempotency_conflict",
    );
    expect(writeCounts(database).rows).toEqual(EMPTY_COUNTS.rows);
    expect(codeOf(() => replayBootstrap(database, bootstrapApplyRequest))).toBe(
      "idempotency_conflict",
    );
  });

  it.each(WRITE_POINTS)(
    "leaves revision 0 and no row when the $event of $table fails, then recovers",
    ({ event, table }) => {
      const database = openBootstrapDatabase();
      database.exec(
        `CREATE TRIGGER injected_failure BEFORE ${event} ON ${table}
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
      );

      expect(() => commitBootstrap(database, input)).toThrow(
        /injected failure/u,
      );
      expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
      expect(readBootstrapOwnership(database)).toBe("unowned");

      database.exec("DROP TRIGGER injected_failure");
      expect(commitBootstrap(database, input).delivery).toBe("new");
      expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    },
  );
});
