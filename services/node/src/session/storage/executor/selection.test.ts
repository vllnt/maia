import { DatabaseSync } from "node:sqlite";

import type { Connection } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  grantTestConnection,
  grantTestConnections,
  poolTestConnections,
  seedTestConnection,
} from "../../../testing/connection-access.js";
import { seedSessionTestProject } from "../../../testing/database.js";

import {
  type ExecutorCandidate,
  executorExclusion,
  pickExecutorCandidate,
  selectExecutorConnection,
  usagePressure,
} from "./selection.js";

const now = "2026-10-01T12:00:00.000Z";
const nil = JSON.parse("null") as null;

const account = (
  name: string,
  overrides: Partial<Connection> = {},
): Connection => ({
  configRoot: { kind: "maia-managed", path: `/private/${name}` },
  connectionId: `connection_${name.replaceAll("-", "_")}`,
  createdAt: now,
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: now,
  ...overrides,
});

const withUsage = (
  name: string,
  windows: NonNullable<Connection["usage"]>["windows"],
): Connection => account(name, { usage: { checkedAt: now, windows } });

const candidate = (
  connection: Connection,
  live = 0,
  pending = 0,
): ExecutorCandidate => ({ connection, live, pending });

describe("executor account selection", () => {
  it("measures the fullest live 5-hour or weekly window", () => {
    expect(
      usagePressure(
        withUsage("codex-1", [
          { id: "primary", kind: "session", usedPercent: 30 },
          { id: "secondary", kind: "weekly", usedPercent: 70 },
          { id: "model", kind: "other", usedPercent: 99 },
        ]),
        now,
      ),
    ).toBe(70);
    expect(
      usagePressure(
        withUsage("codex-2", [
          {
            id: "secondary",
            kind: "weekly",
            resetsAt: "2026-10-01T11:00:00.000Z",
            usedPercent: 95,
          },
        ]),
        now,
      ),
    ).toBe(0);
    expect(usagePressure(account("codex-3"), now)).toBe(0);
  });

  it("picks the least used account, then the most free slots, then the name", () => {
    const busy = withUsage("codex-busy", [
      { id: "secondary", kind: "weekly", usedPercent: 80 },
    ]);
    const light = withUsage("codex-light", [
      { id: "secondary", kind: "weekly", usedPercent: 10 },
    ]);
    expect(
      pickExecutorCandidate([candidate(busy), candidate(light)], now)
        ?.connection.name,
    ).toBe("codex-light");
    expect(
      pickExecutorCandidate(
        [candidate(account("codex-b"), 1), candidate(account("codex-a"), 1)],
        now,
      )?.connection.name,
    ).toBe("codex-a");
    expect(
      pickExecutorCandidate(
        [candidate(account("codex-a"), 1), candidate(account("codex-b"))],
        now,
      )?.connection.name,
    ).toBe("codex-b");
  });

  it("lets unstarted Sessions spread a burst without filling an account", () => {
    const reserved = withUsage("codex-light", [
      { id: "secondary", kind: "weekly", usedPercent: 10 },
    ]);
    const open = withUsage("codex-busy", [
      { id: "secondary", kind: "weekly", usedPercent: 80 },
    ]);
    expect(executorExclusion(candidate(reserved, 0, 2), now)).toBeUndefined();
    expect(
      pickExecutorCandidate(
        [candidate(reserved, 0, 2), candidate(open, 1)],
        now,
      )?.connection.name,
    ).toBe("codex-busy");
    expect(
      pickExecutorCandidate(
        [candidate(reserved, 0, 2), candidate(open, 1, 1)],
        now,
      )?.connection.name,
    ).toBe("codex-light");
    expect(executorExclusion(candidate(reserved, 2, 0), now)).toBe("full");
  });

  it("skips disabled, limited, signed-out and full accounts", () => {
    const skipped = [
      candidate(account("disabled", { state: "disabled" })),
      candidate(
        account("limited", { limitedUntil: "2026-10-01T13:00:00.000Z" }),
      ),
      candidate(
        account("signed-out", {
          usage: {
            checkedAt: now,
            unavailable: { reason: "signed_out" },
            windows: [],
          },
        }),
      ),
      candidate(account("full"), 2),
      candidate(
        withUsage("used-up", [
          {
            id: "primary",
            kind: "session",
            resetsAt: "2026-10-01T14:00:00.000Z",
            usedPercent: 100,
          },
        ]),
      ),
    ];
    expect(skipped.map((item) => executorExclusion(item, now))).toEqual([
      "disabled",
      "limited",
      "signed_out",
      "full",
      "exhausted",
    ]);
    expect(pickExecutorCandidate(skipped, now)).toBeUndefined();
    const expired = candidate(
      account("expired", { limitedUntil: "2026-10-01T11:00:00.000Z" }),
    );
    expect(
      pickExecutorCandidate([...skipped, expired], now)?.connection.name,
    ).toBe("expired");
  });
});

describe("account selection under grants and pools", () => {
  const project = { id: "project_01", kind: "project" } as const;
  const workspace = { id: "container_01", kind: "workspace" } as const;
  const open = () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, now);
    seedSessionTestProject(database, project.id);
    seedSessionTestProject(database, "project_02");
    const [a, b, c] = ["codex-a", "codex-b", "codex-c"].map((name) =>
      seedTestConnection(database, name),
    );
    if (a === undefined || b === undefined || c === undefined)
      throw new Error("Three accounts were expected.");
    return { a, b, c, database };
  };
  const pick = (database: DatabaseSync, projectId: string = project.id) =>
    selectExecutorConnection(database, {
      kind: "codex-cli",
      projectId,
      recordedAt: now,
    }).connectionId;

  it("fails closed when no account is granted", () => {
    const { database } = open();
    expect(() => pick(database)).toThrow(/No codex-cli account is granted/u);
  });

  it("sends an id with no vendor account to a gateway connection, not a vendor login", () => {
    const { database } = open();
    expect(() =>
      selectExecutorConnection(database, {
        kind: "test-echo",
        projectId: project.id,
        recordedAt: now,
      }),
    ).toThrow(
      "The test-echo executor has no vendor account to pick: name a gateway account that serves it with '--connection'.",
    );
  });

  it("chooses among the granted accounts only", () => {
    const { b, c, database } = open();
    grantTestConnection(database, b, workspace);
    grantTestConnection(database, c, project);
    expect(pick(database)).toBe(b);
    expect(() => pick(database, "project_02")).toThrow(/is granted/u);
  });

  it("binds the account a single pool pins", () => {
    const { a, b, c, database } = open();
    grantTestConnections(database, [a, b, c], project);
    poolTestConnections(database, project, { members: [c], mode: "single" });
    expect(pick(database)).toBe(c);
  });

  it("rotates among the pool's accounts, not every granted one", () => {
    const { a, b, c, database } = open();
    grantTestConnections(database, [a, b, c], project);
    poolTestConnections(database, project, { members: [b, c], mode: "rotate" });
    expect(pick(database)).toBe(b);
  });

  it("does not fall back to other accounts when the pool cannot serve", () => {
    const { a, b, database } = open();
    grantTestConnections(database, [a, b], project);
    poolTestConnections(database, project, { members: [b], mode: "single" });
    database.exec(
      `UPDATE connections SET state = 'disabled', revision = 2, updated_at = '${now}'
       WHERE connection_id = '${b}'`,
    );
    expect(() => pick(database)).toThrow(/disabled or signed out/u);
  });
});
