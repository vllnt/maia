import { DatabaseSync } from "node:sqlite";

import {
  BOARD_TASK_STATE_OF_LEDGER_STATE,
  boardMessageSchema,
  boardSchema,
  boardThreadSchema,
  MAX_BOARD_LABELS,
  MAX_BOARD_LINKS,
  MAX_BOARD_MESSAGE_BYTES,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeRunLedgerStore,
  type RunLedgerStore,
} from "../../../../run-ledger/index.js";
import { checkTurnText } from "../../../../session/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-18T09:00:00.000Z";
const workspaces = ["workspace_01", "workspace_02", "workspace_03"] as const;

type Row = readonly [
  taskId: string,
  key: string,
  objective: string,
  dependsOn: readonly string[],
];
/** Representative Runs: the diamond a -> (b, c) -> d with an independent e, a Run in another Workspace holding the largest task text, and a second Run in the first Workspace. */
const runs: readonly {
  readonly runId: string;
  readonly tasks: readonly Row[];
  readonly workspaceId: string;
}[] = [
  {
    runId: "run_alpha",
    tasks: [
      ["task_a", "a", "Plan the work.", []],
      ["task_b", "b", "Build the left half.", ["task_a"]],
      ["task_c", "c", "Build the right half.", ["task_a"]],
      ["task_d", "d", "Join both halves.", ["task_b", "task_c"]],
      ["task_e", "e", "Retry a flaky step.", []],
    ],
    workspaceId: "workspace_01",
  },
  {
    runId: "run_beta",
    tasks: [["task_f", "f", "é".repeat(2048), []]],
    workspaceId: "workspace_02",
  },
  {
    runId: "run_gamma",
    tasks: [["task_g", "g", "Check the logs.", []]],
    workspaceId: "workspace_01",
  },
];

type LedgerResult = Effect.Success<ReturnType<RunLedgerStore["read"]>>;
type LedgerReadRequest = Parameters<RunLedgerStore["read"]>[0];
type LedgerMutation = Parameters<RunLedgerStore["mutate"]>[0];
const ledgerStore = (database: DatabaseSync) =>
  makeRunLedgerStore({
    database,
    semaphore: Effect.runSync(Semaphore.make(1)),
  });
/** One Run ledger read through the Node's own store, narrowed to its method. */
const readLedger = <TMethod extends LedgerReadRequest["method"]>(
  database: DatabaseSync,
  request: Extract<LedgerReadRequest, { readonly method: TMethod }>,
) =>
  Effect.runSync(ledgerStore(database).read(request)) as Extract<
    LedgerResult,
    { readonly method: TMethod }
  >;
const listRunLedgers = (
  database: DatabaseSync,
  parameters: { readonly limit: number; readonly workspaceId: string },
) => readLedger(database, { method: "run.ledger.list", parameters });
const listRunLedgerTasks = (
  database: DatabaseSync,
  parameters: { readonly runId: string },
) => readLedger(database, { method: "run.ledger.task.list", parameters });
const showRunLedgerTask = (
  database: DatabaseSync,
  parameters: { readonly runId: string; readonly taskId: string },
) => readLedger(database, { method: "run.ledger.task.show", parameters });

const run = (
  database: DatabaseSync,
  sql: string,
  ...values: readonly (number | string)[]
) => database.prepare(sql).run(...values);

const insertTurn = (
  database: DatabaseSync,
  turn: {
    readonly sequence: number;
    readonly sessionId: string;
    readonly turnId: string;
  },
) => {
  const commandId = `command_${turn.turnId}`;
  run(
    database,
    `INSERT INTO command_receipts(
       command_id, receipt_id, method, request_digest, result_json,
       event_cursor, created_at, actor_id, target_type, target_id
     ) VALUES (?, ?, 'turn.send', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
    commandId,
    `receipt_${turn.turnId}`,
    at,
    turn.sessionId,
  );
  return run(
    database,
    `INSERT INTO session_turns(
       sequence, turn_id, session_id, command_id, state, input_text, revision,
       session_revision, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'queued', 'Brief.', 1, 2, ?, ?)`,
    turn.sequence,
    turn.turnId,
    turn.sessionId,
    commandId,
    at,
    at,
  );
};

/** One dispatch of a task on a Session's turn. An outcome, when present, settles it. */
const dispatch = (
  database: DatabaseSync,
  input: {
    readonly ordinal: number;
    readonly outcome?: "failed" | "succeeded";
    readonly sessionId: string;
    readonly taskId: string;
    readonly turnId: string;
  },
) => {
  const runId =
    runs.find((candidate) =>
      candidate.tasks.some(([id]) => id === input.taskId),
    )?.runId ?? "";
  run(
    database,
    `INSERT INTO run_ledger_dispatches(
       dispatch_id, run_id, task_id, ordinal, session_id, turn_id, state,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    `dispatch_${input.taskId}_${String(input.ordinal)}`,
    runId,
    input.taskId,
    input.ordinal,
    input.sessionId,
    input.turnId,
    at,
    at,
  );
  if (input.outcome !== undefined)
    run(
      database,
      `UPDATE run_ledger_dispatches
       SET state = ?, settled_turn_id = ?, evidence = 'Evidence.'
       WHERE task_id = ? AND ordinal = ?`,
      input.outcome,
      input.turnId,
      input.taskId,
      input.ordinal,
    );
};

/** A Node at schema 86 holding the Runs above: every derived task state occurs at least once. */
const recordedLedger = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  workspaces.forEach((workspaceId, index) => {
    const projectId = `project_0${String(index + 1)}`;
    database.exec(`
      INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES ('${projectId}','P',1,'${at}','${at}');
      INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at)
        VALUES ('${workspaceId}','${projectId}','P','local-main','ready',1,'${at}','${at}');`);
  });
  ["session_01", "session_02"].forEach((sessionId) => {
    run(
      database,
      `INSERT INTO sessions(session_id,workspace_id,workspace_revision,runtime,profile,state,revision,created_at,updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      sessionId,
      at,
      at,
    );
  });
  applyMigrations(database, 86, at);
  runs.forEach(({ runId, tasks, workspaceId }) => {
    run(
      database,
      "INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at) VALUES (?, ?, ?, ?)",
      runId,
      workspaceId,
      tasks.length,
      at,
    );
    tasks.forEach(([taskId, key, objective, dependsOn]) => {
      run(
        database,
        `INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        taskId,
        runId,
        key,
        objective,
        at,
        at,
      );
      dependsOn.forEach((dependency, position) => {
        run(
          database,
          "INSERT INTO run_ledger_task_dependencies(run_id, task_id, dependency_task_id, position) VALUES (?, ?, ?, ?)",
          runId,
          taskId,
          dependency,
          position,
        );
      });
    });
  });
  ["turn_1", "turn_2", "turn_3", "turn_4", "turn_5"].forEach(
    (turnId, index) => {
      insertTurn(database, {
        sequence: index + 1,
        sessionId: index < 2 ? "session_01" : "session_02",
        turnId,
      });
    },
  );
  dispatch(database, {
    ordinal: 1,
    outcome: "succeeded",
    sessionId: "session_01",
    taskId: "task_a",
    turnId: "turn_1",
  });
  dispatch(database, {
    ordinal: 1,
    sessionId: "session_01",
    taskId: "task_b",
    turnId: "turn_2",
  });
  [3, 4, 5].forEach((turn, index) => {
    dispatch(database, {
      ordinal: index + 1,
      outcome: "failed",
      sessionId: "session_02",
      taskId: "task_e",
      turnId: `turn_${String(turn)}`,
    });
  });
  return database;
};

/** Every Run ledger read a coordinator has, over every Workspace. */
const ledgerReads = (database: DatabaseSync) =>
  workspaces.flatMap((workspaceId) => {
    const listed = listRunLedgers(database, { limit: 100, workspaceId });
    return [
      listed,
      ...listed.items.flatMap((item) => {
        const tasks = listRunLedgerTasks(database, { runId: item.id });
        return [
          tasks,
          ...tasks.items.map((task) =>
            showRunLedgerTask(database, { runId: item.id, taskId: task.id }),
          ),
        ];
      }),
    ];
  });

/** Every task with its Workspace and derived state, read through the ledger's own operations. */
const ledgerTasks = (database: DatabaseSync) =>
  workspaces.flatMap((workspaceId) =>
    listRunLedgers(database, { limit: 100, workspaceId }).items.flatMap(
      (item) =>
        listRunLedgerTasks(database, { runId: item.id }).items.map((task) => ({
          ...task,
          workspaceId,
        })),
    ),
  );

const ledgerTables = (database: DatabaseSync) =>
  [
    "run_ledgers",
    "run_ledger_tasks",
    "run_ledger_task_dependencies",
    "run_ledger_dispatches",
  ].map((table) =>
    database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all(),
  );

const rows = (database: DatabaseSync, sql: string) =>
  database.prepare(sql).all();
const nil = JSON.parse("null") as null;

describe("migration 87: the agent work board over the Run ledger", () => {
  it("leaves every recorded Run ledger read and row as it was", () => {
    const database = recordedLedger();
    const reads = ledgerReads(database);
    const tables = ledgerTables(database);
    expect(new Set(ledgerTasks(database).map((task) => task.state))).toEqual(
      new Set(["active", "blocked", "ready", "stopped", "succeeded"]),
    );
    applyMigrations(database, 87, at);
    expect(ledgerReads(database)).toEqual(reads);
    expect(ledgerTables(database)).toEqual(tables);
  });

  it("makes 100% of the recorded tasks board threads in their Workspace's board, with the ledger state mapped", () => {
    const database = recordedLedger();
    const tasks = ledgerTasks(database);
    expect(tasks).toHaveLength(7);
    applyMigrations(database, 87, at);

    const boards = rows(
      database,
      "SELECT board_id AS id, workspace_id AS workspaceId, created_at AS createdAt FROM boards ORDER BY sequence",
    );
    expect(boards.map((board) => board.workspaceId)).toEqual([
      "workspace_01",
      "workspace_02",
    ]);
    boards.forEach((board) => {
      expect(
        boardSchema.parse({ ...board, schemaVersion: "maia.board/v1" }),
      ).toMatchObject({ createdAt: at });
    });

    const found = tasks.map((task) => {
      const thread = rows(
        database,
        `SELECT thread_id AS id, board_id AS boardId, path, created_at AS createdAt FROM board_threads WHERE ledger_task_id = '${task.id}'`,
      );
      expect(thread).toHaveLength(1);
      const state = BOARD_TASK_STATE_OF_LEDGER_STATE[task.state];
      const parsed = boardThreadSchema.parse({
        ...thread[0],
        schemaVersion: "maia.board/v1",
        state,
      });
      expect(parsed).toMatchObject({ id: task.id, path: "runs", state });
      expect(
        boards.find((board) => board.id === parsed.boardId)?.workspaceId,
      ).toBe(task.workspaceId);
      const messages = rows(
        database,
        `SELECT message_id AS id, thread_id AS threadId, body AS text, labels, links, author, created_at AS createdAt FROM board_messages WHERE thread_id = '${task.id}'`,
      );
      expect(messages).toHaveLength(1);
      const [message] = messages;
      expect(message).toMatchObject({
        author: nil,
        id: task.id,
        labels: "[]",
        links: "[]",
      });
      expect(
        boardMessageSchema.parse({
          ...message,
          author: undefined,
          labels: [],
          links: [],
          schemaVersion: "maia.board/v1",
        }).text,
      ).toBe(
        showRunLedgerTask(database, { runId: task.runId, taskId: task.id }).task
          .objective,
      );
      return state;
    });
    expect(new Set(found)).toEqual(
      new Set(["claimed", "completed", "failed", "ready", "waiting"]),
    );
    expect(
      rows(database, "SELECT count(*) AS count FROM board_threads"),
    ).toEqual([{ count: 7 }]);
    expect(
      rows(database, "SELECT count(*) AS count FROM board_messages"),
    ).toEqual([{ count: 7 }]);
  });

  it("puts the tasks of a Run created after it on the board, creating the Workspace's board when it has none", () => {
    const database = recordedLedger();
    applyMigrations(database, 87, at);
    const created: LedgerMutation = {
      actorId: "actor_local_user",
      ids: {
        dispatchId: "dispatch_unused_01",
        runId: "run_after",
        taskIds: ["task_x_after", "task_y_after"],
      },
      request: {
        method: "run.ledger.create",
        parameters: {
          commandId: "command_after",
          tasks: [
            { clientKey: "x", dependsOn: [], objective: "Start here." },
            { clientKey: "y", dependsOn: ["x"], objective: "Then this." },
          ],
          workspaceId: "workspace_03",
        },
      },
      turnText: (_kind, text) => checkTurnText(undefined, undefined, text),
    };
    Effect.runSync(ledgerStore(database).mutate(created));
    expect(
      rows(
        database,
        "SELECT workspace_id AS workspaceId FROM boards ORDER BY sequence",
      ),
    ).toEqual([
      { workspaceId: "workspace_01" },
      { workspaceId: "workspace_02" },
      { workspaceId: "workspace_03" },
    ]);
    expect(
      rows(
        database,
        `SELECT t.thread_id AS id, t.path, m.body FROM board_threads t JOIN board_messages m ON m.message_id = t.thread_id
         JOIN boards b ON b.board_id = t.board_id WHERE b.workspace_id = 'workspace_03' ORDER BY t.sequence`,
      ),
    ).toEqual([
      { body: "Start here.", id: "task_x_after", path: "runs" },
      { body: "Then this.", id: "task_y_after", path: "runs" },
    ]);
  });

  it("migrates a Node with no Run ledger to an empty board", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 87, at);
    expect(rows(database, "SELECT count(*) AS count FROM boards")).toEqual([
      { count: 0 },
    ]);
    expect(
      rows(database, "SELECT count(*) AS count FROM board_threads"),
    ).toEqual([{ count: 0 }]);
  });
});

const migrated = () => {
  const database = recordedLedger();
  applyMigrations(database, 87, at);
  return database;
};
const array = (count: number) =>
  JSON.stringify(Array.from({ length: count }, (_, index) => index));

describe("board storage limits", () => {
  let messages = 0;
  const post = (
    database: DatabaseSync,
    fields: {
      readonly body?: string;
      readonly labels?: string;
      readonly links?: string;
    },
  ) =>
    run(
      database,
      "INSERT INTO board_messages(message_id, thread_id, body, labels, links, created_at) VALUES (?, 'task_a', ?, ?, ?, ?)",
      `message_reply_${String((messages += 1))}`,
      fields.body ?? "Note.",
      fields.labels ?? "[]",
      fields.links ?? "[]",
      at,
    );

  it("admits a reply at each ceiling and refuses one past it, naming the ceiling", () => {
    const database = migrated();
    expect(() =>
      post(database, {
        body: "x".repeat(MAX_BOARD_MESSAGE_BYTES),
        labels: array(MAX_BOARD_LABELS),
        links: array(MAX_BOARD_LINKS),
      }),
    ).not.toThrow();
    expect(() =>
      post(database, { body: "x".repeat(MAX_BOARD_MESSAGE_BYTES + 1) }),
    ).toThrow(
      new RegExp(
        `CHECK constraint failed:.*${String(MAX_BOARD_MESSAGE_BYTES)}`,
        "su",
      ),
    );
    expect(() =>
      post(database, { body: "é".repeat(MAX_BOARD_MESSAGE_BYTES / 2 + 1) }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      post(database, { labels: array(MAX_BOARD_LABELS + 1) }),
    ).toThrow(
      new RegExp(`CHECK constraint failed:.*${String(MAX_BOARD_LABELS)}`, "su"),
    );
    expect(() => post(database, { links: array(MAX_BOARD_LINKS + 1) })).toThrow(
      new RegExp(`CHECK constraint failed:.*${String(MAX_BOARD_LINKS)}`, "su"),
    );
  });

  it("refuses an empty body, a labels value that is not an array and a thread path off the grammar", () => {
    const database = migrated();
    expect(() => post(database, { body: "" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => post(database, { labels: "{}" })).toThrow(
      /CHECK constraint failed/u,
    );
    ["", "Runs", "/runs", "runs/", "a//b", `a${"b".repeat(128)}`].forEach(
      (path) => {
        expect(() =>
          run(
            database,
            "INSERT INTO board_threads(thread_id, board_id, path, created_at) SELECT 'thread_x', board_id, ?, ? FROM boards LIMIT 1",
            path,
            at,
          ),
        ).toThrow(/CHECK constraint failed/u);
      },
    );
  });
});
