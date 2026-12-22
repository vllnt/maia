import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SESSION } from "../../../../testing/fixture-node.js";
import {
  heldTask,
  LEASE_ENDED,
  LEASE_LATER,
  tasksRead,
} from "../testing/held-task-fixtures.js";

import type { HeldTasks } from "./held-tasks.js";
import { HeldTasksSection, ROW_TASKS, RowTasks } from "./held-tasks-view.js";

const row = (tasks: HeldTasks) =>
  renderToStaticMarkup(<RowTasks sessionId={SESSION} tasks={tasks} />);

const section = (tasks: HeldTasks) =>
  renderToStaticMarkup(<HeldTasksSection sessionId={SESSION} tasks={tasks} />);

const own = (count: number) =>
  Array.from({ length: count }, (_value, index) =>
    heldTask(`task_${String(index + 1)}`, SESSION),
  );

describe("the tasks of a list row", () => {
  it("says a Session holds none", () => {
    const markup = row(tasksRead([heldTask("task_x", "session_02")]));
    expect(markup).toContain("No tasks held");
    expect(markup).not.toContain("task_x");
    expect(markup).not.toContain("Title of");
  });

  it("counts one task and shows its title and state", () => {
    const markup = row(tasksRead(own(1)));
    expect(markup).toContain("1 task held");
    expect(markup).toContain("Title of task_1");
    expect(markup).toContain('data-state="claimed"');
    expect(markup).not.toContain("more");
  });

  it("shows the title and state of up to three tasks and no more line for exactly three", () => {
    const markup = row(tasksRead(own(ROW_TASKS)));
    expect(markup).toContain("3 tasks held");
    expect(markup).toContain("Title of task_3");
    expect(markup).not.toContain("more");
  });

  it("shows three tasks of four or more and counts the rest as +N more", () => {
    const four = row(tasksRead(own(4)));
    expect(four).toContain("4 tasks held");
    expect(four).toContain("Title of task_3");
    expect(four).not.toContain("Title of task_4");
    expect(four).toContain("+1 more");
    expect(row(tasksRead(own(7)))).toContain("+4 more");
  });

  it("shows the state of each task it names", () => {
    const markup = row(
      tasksRead([
        heldTask("task_1", SESSION, { state: "blocked" }),
        heldTask("task_2", SESSION, { state: "completed" }),
      ]),
    );
    expect(markup).toContain('data-state="blocked">blocked<');
    expect(markup).toContain('data-state="completed">completed<');
  });

  it.each([
    ["unavailable", "Tasks: not on this Node yet"],
    ["denied", "Tasks unavailable"],
    ["not_found", "Tasks unavailable"],
    ["offline", "Tasks unavailable"],
  ] as const)(
    "says the read was %s in its own words and shows no task",
    (status, words) => {
      const markup = row({ status });
      expect(markup).toContain(words);
      expect(markup).not.toContain("No tasks held");
      expect(markup).not.toContain("Title of");
    },
  );
});

describe("the held tasks section of a detail", () => {
  it("shows the id, title, state and lease of each task", () => {
    const markup = section(tasksRead(own(2)));
    expect(markup).toContain("<h2>Held tasks</h2>");
    expect(markup).toContain('aria-label="Held tasks"');
    expect(markup).toContain("Title of task_1");
    expect(markup).toContain("Title of task_2");
    expect(markup).toContain("<code>task_1</code>");
    expect(markup).toContain("<code>task_2</code>");
    expect(markup).toContain('data-state="claimed">claimed<');
    expect(markup).toContain("Lease until");
    expect(markup).toContain("2099-01-01 00:05 UTC");
    expect(markup).not.toContain("Lease expired");
  });

  it("does not cap the tasks the way a row does", () => {
    const markup = section(tasksRead(own(5)));
    expect(markup).toContain("Title of task_5");
    expect(markup).not.toContain("more");
  });

  it("says Lease expired for a lease that ended before the read, and keeps the live ones", () => {
    const markup = section(
      tasksRead([
        heldTask("task_old", SESSION, {
          claim: { leaseExpiresAt: LEASE_ENDED },
        }),
        heldTask("task_live", SESSION, {
          claim: { leaseExpiresAt: LEASE_LATER },
        }),
      ]),
    );
    expect(markup.match(/Lease expired/gu)).toHaveLength(1);
    expect(markup).not.toContain("2026-11-23 07:00 UTC");
    expect(markup.match(/Lease until/gu)).toHaveLength(1);
  });

  it("says a claim with no lease holds until its Session ends, never that it expired", () => {
    const markup = section(
      tasksRead([heldTask("task_bound", SESSION, { claim: {} })]),
    );
    expect(markup).toContain("Held until its Session ends");
    expect(markup).not.toContain("Lease expired");
    expect(markup).not.toContain("Lease until");
  });

  it("says a Session holds none", () => {
    const markup = section(tasksRead([heldTask("task_x", "session_02")]));
    expect(markup).toContain("<h2>Held tasks</h2>");
    expect(markup).toContain("No tasks held");
    expect(markup).not.toContain("<ul");
  });

  it.each([
    ["unavailable", "Tasks: not on this Node yet"],
    ["denied", "Tasks unavailable"],
    ["not_found", "Tasks unavailable"],
    ["offline", "Tasks unavailable"],
  ] as const)(
    "says the read was %s in its own words, under the heading, with no task",
    (status, words) => {
      const markup = section({ status });
      expect(markup).toContain("<h2>Held tasks</h2>");
      expect(markup).toContain(words);
      expect(markup).toContain(`data-state="${status}"`);
      expect(markup).not.toContain("No tasks held");
      expect(markup).not.toContain("<ul");
    },
  );
});
