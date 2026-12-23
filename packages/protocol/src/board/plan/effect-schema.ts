import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import { MAX_NODE_API_BODY_BYTES } from "../../local-node/node-api/index.js";
import { validateTaskDependencyGraph } from "../../orchestration/effect-schema.js";
import { MAX_ORCHESTRATION_TASKS_PER_RUN } from "../../orchestration/index.js";
import { boardPathEffectSchema } from "../model/effect-schema.js";
import {
  asField,
  boardTaskTextEffectSchema,
  labelsEffectSchema,
  needsEffectSchema,
  request,
} from "../task/effect-schema.js";

/** A plan creates at most 32 tasks, a Run ledger graph's bound. */
export const MAX_BOARD_PLAN_TASKS = MAX_ORCHESTRATION_TASKS_PER_RUN;
/** Every text of a plan together; the texts are part of the total `MAX_BOARD_PLAN_JSON_BYTES`. */
export const MAX_BOARD_PLAN_TEXT_BYTES = 128 * 1024;
/**
 * What the request around a plan's tasks takes of the Node API body: the
 * envelope (kind, message id, correlation id, protocol version), the method
 * and the plan's other parameters (`as`, command id, Workspace id). All at
 * their longest they take under 1 KiB, and a test keeps a plan at the bound
 * within the body limit.
 */
const PLAN_REQUEST_ROOM_BYTES = 4 * 1024;
/**
 * The most UTF-8 bytes the `tasks` of a plan take as compact JSON, the way
 * the transport writes them: the Node API body limit less the room of the
 * rest of the request. The per-field limits alone allow a plan of about 1.9
 * MB, which no request carries; the schema refuses a plan over this bound at
 * validation, not the transport at send.
 */
export const MAX_BOARD_PLAN_JSON_BYTES =
  MAX_NODE_API_BODY_BYTES - PLAN_REQUEST_ROOM_BYTES;
const MAX_PLAN_KEY_LENGTH = 64;
/** Receipts of plans name this target type and the board's id. */
export const BOARD_AGGREGATE_TYPE = "board";

const utf8 = new TextEncoder();

/** A plan task's name within its plan, as a Run ledger task's client key. */
const planKeyEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_PLAN_KEY_LENGTH),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u),
);

/**
 * One task of a plan. A `needs` entry that is a key of the plan names that
 * task; any other entry is the id of a task already on the board.
 */
export const boardPlanTaskEffectSchema = Schema.Struct({
  /** The one Agent whose Sessions may claim the task. */
  assignee: Schema.optional(agentIdentifierEffectSchema),
  key: planKeyEffectSchema,
  labels: Schema.optional(labelsEffectSchema),
  needs: Schema.optional(needsEffectSchema),
  path: boardPathEffectSchema,
  text: boardTaskTextEffectSchema,
});
type PlanTask = typeof boardPlanTaskEffectSchema.Type;

/**
 * The refusal for a plan whose keys or needs among its own tasks do not form
 * a graph, naming the problem: a key given twice, a cycle, or a bound of the
 * Run ledger's graph check, which a plan shares. Undefined when it fits; the
 * Node then checks the entries that name tasks already on the board.
 */
export const boardPlanRefusal = (
  tasks: readonly Pick<PlanTask, "key" | "needs">[],
): string | undefined => {
  const keys = new Set(tasks.map(({ key }) => key));
  try {
    validateTaskDependencyGraph(
      tasks.map(({ key, needs = [] }) => ({
        clientKey: key,
        dependsOn: needs.filter((need) => keys.has(need)),
      })),
    );
    return undefined;
  } catch (error) {
    return error instanceof TypeError
      ? error.message.replace("The Task graph", "The plan")
      : "The plan is not a task graph.";
  }
};

const textBytes = (tasks: readonly PlanTask[]): number =>
  tasks.reduce((total, task) => total + utf8.encode(task.text).byteLength, 0);

/** The tasks as the transport writes them in a request body. */
const jsonBytes = (tasks: readonly PlanTask[]): number =>
  utf8.encode(JSON.stringify(tasks)).byteLength;

/**
 * Up to 32 tasks under one command id: a replay creates none and answers as
 * the first time; the Node writes nothing when it refuses any task.
 */
export const boardTaskPlanParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  tasks: Schema.Array(boardPlanTaskEffectSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_BOARD_PLAN_TASKS),
    Schema.makeFilter(
      (tasks) => textBytes(tasks) <= MAX_BOARD_PLAN_TEXT_BYTES,
      {
        expected: `plan texts of at most ${String(MAX_BOARD_PLAN_TEXT_BYTES)} UTF-8 bytes in all`,
      },
    ),
    Schema.makeFilter(
      (tasks) => jsonBytes(tasks) <= MAX_BOARD_PLAN_JSON_BYTES,
      {
        expected: `plan tasks of at most ${String(MAX_BOARD_PLAN_JSON_BYTES)} UTF-8 bytes as compact JSON`,
      },
    ),
  ),
  workspaceId: id,
});

/** A created task as the plan named it: enough to show, claim or wait on it. */
const boardPlannedTaskEffectSchema = Schema.Struct({
  id,
  key: planKeyEffectSchema,
  path: boardPathEffectSchema,
  revision: Schema.Literal("1"),
  state: Schema.Literals(["ready", "waiting"]),
});

/** The tasks in plan order, with the receipt of the plan on the board. */
export const boardTaskPlanResultEffectSchema = Schema.Struct({
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("board.task.plan"),
  receipt: commandReceiptEffectSchema,
  tasks: Schema.Array(boardPlannedTaskEffectSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_BOARD_PLAN_TASKS),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === BOARD_AGGREGATE_TYPE &&
      new Set(value.tasks.map(({ key }) => key)).size === value.tasks.length &&
      new Set(value.tasks.map((task) => task.id)).size === value.tasks.length,
    { expected: "a plan's tasks, each once, bound to its board receipt" },
  ),
);

export const boardPlanRequestEffectSchema = request(
  "board.task.plan",
  boardTaskPlanParametersEffectSchema,
);
