import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-23T09:00:00.000Z";

/** A Node at schema 97 with two boards and ready tasks `task_1` to `task_10` on the first. */
const atNinetySeven = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  database.exec(`
    INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES ('project_01','P',1,'${at}','${at}');
    INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at)
      VALUES ('workspace_01','project_01','P','local-main','ready',1,'${at}','${at}'),
             ('workspace_02','project_01','Q','local-main','ready',1,'${at}','${at}');`);
  applyMigrations(database, 97, at);
  database.exec(`
    INSERT INTO boards(board_id, workspace_id, created_at) VALUES
      ('board_01', 'workspace_01', '${at}'), ('board_02', 'workspace_02', '${at}');`);
  const thread = database.prepare(
    "INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES (?, ?, 'dev', ?)",
  );
  const task = database.prepare(
    "INSERT INTO board_tasks(thread_id, state, revision, created_at, updated_at) VALUES (?, 'ready', 1, ?, ?)",
  );
  [
    ...Array.from({ length: 10 }, (_, index) => `task_${String(index + 1)}`),
    "task_other",
  ].forEach((id) => {
    thread.run(id, id === "task_other" ? "board_02" : "board_01", at);
    task.run(id, at, at);
  });
  return database;
};

/** One needs row: the task, the task it needs, and the position. */
const need = (
  database: DatabaseSync,
  row: readonly [string, string, number],
): void => {
  database
    .prepare(
      "INSERT INTO board_task_needs(task_id, needed_task_id, position) VALUES (?, ?, ?)",
    )
    .run(...row);
};

const assign = (database: DatabaseSync, assignee: string): void => {
  database
    .prepare("UPDATE board_tasks SET assignee = ? WHERE thread_id = 'task_1'")
    .run(assignee);
};

describe("migration 98", () => {
  it("adds the empty needs table and an empty assignee to every task", () => {
    const database = atNinetySeven();
    applyMigrations(database, 98, at);
    expect(
      database.prepare("SELECT count(*) AS n FROM board_task_needs").get(),
    ).toEqual({ n: 0 });
    expect(
      database
        .prepare("SELECT count(*) AS n FROM board_tasks WHERE assignee IS NULL")
        .get(),
    ).toEqual({ n: 11 });
  });

  it("keeps at most 8 needs per task, each once, never itself, on its own board", () => {
    const database = atNinetySeven();
    applyMigrations(database, 98, at);
    Array.from(
      { length: 8 },
      (_, index) => `task_${String(index + 2)}`,
    ).forEach((neededTaskId, position) => {
      need(database, ["task_1", neededTaskId, position]);
    });
    expect(() => {
      need(database, ["task_1", "task_10", 8]);
    }).toThrow(/CHECK/u);
    expect(() => {
      need(database, ["task_1", "task_10", 0]);
    }).toThrow(/UNIQUE/u);
    expect(() => {
      need(database, ["task_1", "task_2", 7]);
    }).toThrow(/UNIQUE|PRIMARY/u);
    expect(() => {
      need(database, ["task_10", "task_10", 0]);
    }).toThrow(/CHECK/u);
    expect(() => {
      need(database, ["task_10", "task_other", 0]);
    }).toThrow(/its own board/u);
    database.exec(
      `INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES ('thread_plain', 'board_01', 'dev', '${at}')`,
    );
    expect(() => {
      need(database, ["task_10", "thread_plain", 0]);
    }).toThrow(/FOREIGN KEY/u);
  });

  it("keeps both ends on one board when a needs row changes", () => {
    const database = atNinetySeven();
    applyMigrations(database, 98, at);
    need(database, ["task_1", "task_2", 0]);
    const change = (assignment: string): void => {
      database
        .prepare(
          `UPDATE board_task_needs SET ${assignment} WHERE task_id = 'task_1'`,
        )
        .run();
    };
    expect(() => {
      change("needed_task_id = 'task_other'");
    }).toThrow(/its own board/u);
    expect(() => {
      change("task_id = 'task_other'");
    }).toThrow(/its own board/u);
    change("needed_task_id = 'task_3'");
    expect(
      database
        .prepare(
          "SELECT task_id AS t, needed_task_id AS n FROM board_task_needs",
        )
        .all()
        .map((row) => ({ ...row })),
    ).toEqual([{ n: "task_3", t: "task_1" }]);
  });

  it("stores an assignee only as an agent name", () => {
    const database = atNinetySeven();
    applyMigrations(database, 98, at);
    assign(database, "reviewer.v2_x-1");
    ["", "Reviewer", "-reviewer", "re viewer", "a".repeat(65)].forEach(
      (assignee) => {
        expect(() => {
          assign(database, assignee);
        }).toThrow(/CHECK/u);
      },
    );
  });
});
