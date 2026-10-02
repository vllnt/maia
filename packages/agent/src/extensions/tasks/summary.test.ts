import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTasksSection,
  formatTasks,
  openTasks,
  type TaskRow,
  TASKS_SECTION_MAXIMUM_BYTES,
} from "./summary.js";

const task = (id: string, status: string, subject = `Task ${id}`): TaskRow => ({
  id,
  status,
  subject,
});

const payload = (text: string | undefined): unknown =>
  JSON.parse(text?.split("\n").at(-1) ?? "null");

const board = [
  task("1", "completed"),
  task("2", "pending"),
  task("3", "in_progress"),
  task("4", "pending"),
  task("5", "pending"),
  task("6", "in_progress"),
];

void test("orders open tasks with work in progress first", () => {
  assert.deepEqual(
    openTasks(board).map(({ id }) => id),
    ["3", "6", "2", "4", "5"],
  );
});

void test("projects counts and at most three open tasks", () => {
  const section = buildTasksSection(board);
  assert.match(section?.text ?? "", /^\[TASKS\] v1 sha256:[0-9a-f]{64}\n/u);
  assert.deepEqual(payload(section?.text), {
    completed: 1,
    open: 5,
    rows: [
      { id: "3", status: "in_progress", subject: "Task 3" },
      { id: "6", status: "in_progress", subject: "Task 6" },
      { id: "2", status: "pending", subject: "Task 2" },
    ],
    trust: "untrusted",
  });
  assert.equal(buildTasksSection([task("1", "completed")]), undefined);
  assert.equal(buildTasksSection([]), undefined);
});

void test("drops rows to stay within the byte limit", () => {
  const wide = ["1", "2", "3"].map((id) =>
    task(id, "pending", "<".repeat(240)),
  );
  const section = buildTasksSection(wide);
  assert.ok((section?.bytes ?? Infinity) <= TASKS_SECTION_MAXIMUM_BYTES);
  assert.equal(section?.text.includes("<"), false);
  const rows = Reflect.get(
    payload(section?.text) as object,
    "rows",
  ) as unknown[];
  assert.equal(rows.length < 3, true);
});

void test("lists open tasks or every task for /tasks", () => {
  assert.equal(
    formatTasks(board.slice(0, 3), false),
    "#3 [in_progress] Task 3\n#2 [pending] Task 2",
  );
  assert.equal(
    formatTasks(board.slice(0, 2), true),
    "#1 [completed] Task 1\n#2 [pending] Task 2",
  );
  assert.equal(formatTasks([], false), "No open session tasks.");
  assert.equal(formatTasks([], true), "No session tasks.");
});
