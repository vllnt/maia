import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../../envelope/index.js";
import {
  MAX_NODE_API_BODY_BYTES,
  nodeApiHttpRequestSchema,
} from "../../local-node/index.js";
import {
  BOARD_AGGREGATE_TYPE,
  boardPlanRefusal,
  boardTaskCreateParametersSchema,
  boardTaskCreateResultSchema,
  boardTaskPlanParametersSchema,
  boardTaskPlanResultSchema,
  boardTaskReopenResultSchema,
  boardTaskSchema,
  MAX_BOARD_PLAN_JSON_BYTES,
  MAX_BOARD_PLAN_TASKS,
  MAX_BOARD_PLAN_TEXT_BYTES,
  MAX_BOARD_TASK_NEEDS,
} from "../index.js";

const at = "2026-11-23T10:00:00.000Z";
/** An Agent id: the one shape an assignee takes. */
const AGENT = `agent_${"a".repeat(32)}`;

const planTask = (key: string, needs?: readonly string[]) => ({
  key,
  ...(needs === undefined ? {} : { needs }),
  path: "dev",
  text: `Do ${key}.`,
});

const plan = (tasks: readonly unknown[]) => ({
  commandId: "command_plan",
  tasks,
  workspaceId: "workspace_01",
});

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;

const receipt = (method: string, type: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_plan",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "board_01", type },
  updatedAt: at,
});

/** The text of the refusal, or nothing when the plan passes. */
const refusalOf = (value: unknown): string | undefined => {
  const result = boardTaskPlanParametersSchema.safeParse(value);
  return result.success ? undefined : String(result.error);
};

const utf8 = new TextEncoder();
const compactBytes = (tasks: readonly unknown[]): number =>
  utf8.encode(JSON.stringify(tasks)).byteLength;
const longId = (prefix: string): string => prefix.padEnd(128, "0");

/** 32 tasks of 150 labels with the longest key and value, and `text` in the first. */
const longTasks = (text: string) =>
  Array.from({ length: MAX_BOARD_PLAN_TASKS }, (_, index) => ({
    key: `t${String(index)}`,
    labels: Array.from({ length: 150 }, (_label, label) => ({
      key: `k${String(label)}`.padEnd(64, "k"),
      value: "v".repeat(128),
    })),
    path: "dev",
    text: index === 0 ? text : "x",
  }));
/** The first text that sizes `longTasks` to `bytes` as compact JSON, no more or less. */
const paddingFor = (bytes: number): string =>
  "x".repeat(1 + bytes - compactBytes(longTasks("x")));

const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `task_${String(index)}`);

describe("board task needs", () => {
  it("lets a create name up to 8 distinct tasks it needs", () => {
    const create = {
      commandId: "command_01",
      path: "dev",
      text: "Ship it.",
      workspaceId: "workspace_01",
    };
    expect(MAX_BOARD_TASK_NEEDS).toBe(8);
    expect(
      accepts(boardTaskCreateParametersSchema, { ...create, needs: ids(8) }),
    ).toBe(true);
    expect(
      accepts(boardTaskCreateParametersSchema, { ...create, needs: ids(9) }),
    ).toBe(false);
    expect(
      accepts(boardTaskCreateParametersSchema, {
        ...create,
        needs: ["task_1", "task_1"],
      }),
    ).toBe(false);
  });

  it("reads a waiting task with its needs and assignee, and a create or reopen that leaves it waiting", () => {
    const waiting = {
      assignee: AGENT,
      createdAt: at,
      id: "task_02",
      labels: [],
      needs: ["task_01"],
      ownedBy: "board",
      path: "dev",
      priority: "normal",
      revision: "1",
      schemaVersion: "maia.board/v1",
      state: "waiting",
      text: "Review.",
      title: "Review.",
      updatedAt: at,
      workspaceId: "workspace_01",
    } as const;
    expect(boardTaskSchema.parse(waiting)).toEqual(waiting);
    expect(accepts(boardTaskSchema, { ...waiting, needs: [] })).toBe(false);
    expect(
      accepts(boardTaskSchema, { ...waiting, assignee: "Not An Agent" }),
    ).toBe(false);
    expect(accepts(boardTaskSchema, { ...waiting, assignee: "reviewer" })).toBe(
      false,
    );
    const result = (method: string, revision: string) => ({
      commandId: "command_plan",
      delivery: "new",
      method,
      receipt: {
        ...receipt(method, "board_task"),
        aggregateRevision: revision,
        target: { id: "task_02", type: "board_task" },
      },
      task: { ...waiting, revision },
    });
    expect(
      accepts(boardTaskCreateResultSchema, result("board.task.create", "1")),
    ).toBe(true);
    expect(
      accepts(boardTaskReopenResultSchema, result("board.task.reopen", "1")),
    ).toBe(true);
  });
});

describe("board task plans", () => {
  it("accepts a plan of 1 to 32 tasks and refuses an unknown field such as `need`", () => {
    expect(MAX_BOARD_PLAN_TASKS).toBe(32);
    expect(accepts(boardTaskPlanParametersSchema, plan([planTask("a")]))).toBe(
      true,
    );
    expect(accepts(boardTaskPlanParametersSchema, plan([]))).toBe(false);
    expect(
      accepts(
        boardTaskPlanParametersSchema,
        plan([{ ...planTask("a"), text: "   " }]),
      ),
    ).toBe(false);
    const many = Array.from({ length: 33 }, (_, index) =>
      planTask(`t${String(index)}`),
    );
    expect(accepts(boardTaskPlanParametersSchema, plan(many))).toBe(false);
    expect(
      accepts(
        boardTaskPlanParametersSchema,
        plan([{ ...planTask("a"), need: ["b"] }]),
      ),
    ).toBe(false);
    expect(
      accepts(
        boardTaskPlanParametersSchema,
        plan([{ ...planTask("a"), assignee: AGENT, labels: [] }]),
      ),
    ).toBe(true);
    expect(
      accepts(
        boardTaskPlanParametersSchema,
        plan([{ ...planTask("a"), assignee: "reviewer" }]),
      ),
    ).toBe(false);
  });

  it("bounds the texts of a plan together", () => {
    const text = "x".repeat(60 * 1024);
    const big = (key: string) => ({ ...planTask(key), text });
    expect(MAX_BOARD_PLAN_TEXT_BYTES).toBe(128 * 1024);
    expect(
      accepts(boardTaskPlanParametersSchema, plan([big("a"), big("b")])),
    ).toBe(true);
    expect(
      accepts(
        boardTaskPlanParametersSchema,
        plan([big("a"), big("b"), big("c")]),
      ),
    ).toBe(false);
  });

  it("bounds the tasks of a plan as compact JSON, in bytes, by what a request carries", () => {
    expect(MAX_BOARD_PLAN_JSON_BYTES).toBe(MAX_NODE_API_BODY_BYTES - 4 * 1024);
    const padding = paddingFor(MAX_BOARD_PLAN_JSON_BYTES);
    const atBound = longTasks(padding);
    expect(compactBytes(atBound)).toBe(MAX_BOARD_PLAN_JSON_BYTES);
    expect(refusalOf(plan(atBound))).toBeUndefined();
    const over = longTasks(`${padding}x`);
    expect(compactBytes(over)).toBe(MAX_BOARD_PLAN_JSON_BYTES + 1);
    expect(refusalOf(plan(over))).toContain(
      `plan tasks of at most ${String(MAX_BOARD_PLAN_JSON_BYTES)} UTF-8 bytes as compact JSON`,
    );
    // One 2-byte character for an "x": the same character count, one byte more.
    const wider = longTasks(`é${padding.slice(1)}`);
    expect(compactBytes(wider)).toBe(MAX_BOARD_PLAN_JSON_BYTES + 1);
    expect(refusalOf(plan(wider))).toContain("as compact JSON");
  });

  it("refuses by the total bound a plan whose every field is within its own limit", () => {
    const maximum = Array.from(
      { length: MAX_BOARD_PLAN_TASKS },
      (_, index) => ({
        assignee: AGENT,
        key: `k${String(index)}_`.padEnd(64, "0"),
        labels: Array.from({ length: 256 }, (_label, label) => ({
          key: `l${String(label)}_`.padEnd(64, "0"),
          value: "v".repeat(128),
        })),
        needs: Array.from({ length: MAX_BOARD_TASK_NEEDS }, (_need, need) =>
          longId(`task_${String(index)}_${String(need)}_`),
        ),
        path: "a".repeat(128),
        text: "A".repeat(4096),
      }),
    );
    expect(maximum.length * 4096).toBe(MAX_BOARD_PLAN_TEXT_BYTES);
    expect(compactBytes(maximum)).toBeGreaterThan(MAX_NODE_API_BODY_BYTES);
    expect(refusalOf(plan(maximum.slice(0, 16)))).toBeUndefined();
    const refusal = refusalOf(plan(maximum));
    expect(refusal).toContain("as compact JSON");
    expect(refusal).not.toContain("plan texts");
  });

  it("fits a plan at the bound, with the longest ids around it, in a request within the Node API body limit", () => {
    const request = nodeApiHttpRequestSchema.parse({
      correlationId: longId("correlation_"),
      kind: "request",
      messageId: longId("message_"),
      payload: {
        method: "board.task.plan",
        parameters: {
          as: "a".repeat(64),
          commandId: longId("command_"),
          tasks: longTasks(paddingFor(MAX_BOARD_PLAN_JSON_BYTES)),
          workspaceId: longId("workspace_"),
        },
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
    expect(utf8.encode(JSON.stringify(request)).byteLength).toBeLessThanOrEqual(
      MAX_NODE_API_BODY_BYTES,
    );
  });

  it("names a cycle, a self need and a key given twice; an entry that is no key passes to the Node", () => {
    expect(
      boardPlanRefusal([
        planTask("a"),
        planTask("b", ["a", "task_01"]),
        planTask("c", ["a"]),
        planTask("d", ["b", "c"]),
      ]),
    ).toBeUndefined();
    expect(
      boardPlanRefusal([
        planTask("a", ["c"]),
        planTask("b", ["a"]),
        planTask("c", ["b"]),
      ]),
    ).toMatch(/^The plan contains a cycle through `[abc]`\.$/u);
    expect(boardPlanRefusal([planTask("a", ["a"])])).toBe(
      "The plan contains a self dependency: `a`.",
    );
    expect(boardPlanRefusal([planTask("a"), planTask("a")])).toBe(
      "The plan contains duplicate client keys: `a`.",
    );
  });

  it("binds a plan result to its board receipt, each task once", () => {
    const result = {
      commandId: "command_plan",
      delivery: "new",
      method: "board.task.plan",
      receipt: receipt("board.task.plan", BOARD_AGGREGATE_TYPE),
      tasks: [
        { id: "task_01", key: "a", path: "dev", revision: "1", state: "ready" },
        {
          id: "task_02",
          key: "b",
          path: "dev",
          revision: "1",
          state: "waiting",
        },
      ],
    };
    expect(accepts(boardTaskPlanResultSchema, result)).toBe(true);
    expect(
      accepts(boardTaskPlanResultSchema, {
        ...result,
        receipt: receipt("board.task.plan", "board_task"),
      }),
    ).toBe(false);
    const [first] = result.tasks;
    expect(
      accepts(boardTaskPlanResultSchema, {
        ...result,
        tasks: [first, { ...first, id: "task_03" }],
      }),
    ).toBe(false);
    expect(
      accepts(boardTaskPlanResultSchema, {
        ...result,
        tasks: [first, { ...first, key: "c" }],
      }),
    ).toBe(false);
  });
});
