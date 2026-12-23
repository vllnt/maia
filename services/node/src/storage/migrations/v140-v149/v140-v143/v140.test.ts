import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 140;
const now = "2026-12-06T10:00:00.000Z";
const transport = '{"args":[],"command":"/usr/bin/docs-mcp","kind":"stdio"}';

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertServer = (database: DatabaseSync, name: string, state = "active") =>
  database
    .prepare(
      `INSERT INTO mcp_servers(name, actor_id, transport_json, state, revision,
         created_at, updated_at) VALUES (?, 'actor_local_user', ?, ?, 1, ?, ?)`,
    )
    .run(name, transport, state, now, now);

const insertSelection = (
  database: DatabaseSync,
  tools: string,
  servers: string,
) =>
  database
    .prepare(
      "INSERT INTO session_tool_selections(session_id, tools_json, mcp_servers_json) VALUES ('session_x', NULLIF(?, ''), NULLIF(?, ''))",
    )
    .run(tools, servers);

describe(`migration ${String(VERSION)} MCP servers and Session tool selections`, () => {
  it("adds the empty registry and selection tables to a v139 store", () => {
    const database = migrated(VERSION - 1);
    applyMigrations(database, VERSION, now);
    expect(
      database.prepare("SELECT count(*) AS n FROM mcp_servers").get(),
    ).toEqual({ n: 0 });
    expect(
      database
        .prepare("SELECT count(*) AS n FROM session_tool_selections")
        .get(),
    ).toEqual({ n: 0 });
  });

  it("stores a server under a valid name and refuses a reserved or malformed one", () => {
    const database = migrated(VERSION);
    expect(() => insertServer(database, "docs")).not.toThrow();
    expect(() =>
      insertServer(database, "web-search_2", "removed"),
    ).not.toThrow();
    ["maia_worker", "maiadocs", "Docs", "1docs", "", "d".repeat(33)].forEach(
      (name) => {
        expect(() => insertServer(database, name)).toThrow(
          /CHECK constraint failed/u,
        );
      },
    );
    expect(() => insertServer(database, "other", "gone")).toThrow(
      /CHECK constraint failed/u,
    );
  });

  it("keeps a Session's selection as it started, and refuses an empty one", () => {
    const database = migrated(VERSION);
    database.exec("PRAGMA foreign_keys = OFF");
    expect(() => insertSelection(database, "", "")).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertSelection(database, '"board"', "")).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertSelection(database, '["board"]', "")).not.toThrow();
    expect(() =>
      database
        .prepare(
          "UPDATE session_tool_selections SET mcp_servers_json = '[\"docs\"]'",
        )
        .run(),
    ).toThrow(/keeps the tool selection/u);
  });
});
