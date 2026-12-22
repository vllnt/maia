import type { Fault } from "../../../../host/index.js";
import { Moment } from "../../../../screens/index.js";

import {
  heldBy,
  type HeldTask,
  type HeldTasks,
  leaseExpired,
  type SessionTasks,
} from "./held-tasks.js";

/** The tasks a list row names before it counts the rest as "+N more". */
export const ROW_TASKS = 3;

const FAULT_WORDS: Readonly<Record<Fault, string>> = {
  denied: "Tasks unavailable",
  not_found: "Tasks unavailable",
  offline: "Tasks unavailable",
  unavailable: "Tasks: not on this Node yet",
};

const TaskState = ({ state }: { readonly state: HeldTask["state"] }) => (
  <span className="task-state" data-state={state}>
    {state}
  </span>
);

const count = (tasks: number): string =>
  `${String(tasks)} ${tasks === 1 ? "task" : "tasks"} held`;

/**
 * The tasks a Session holds, as its list row shows them: the count, the title
 * and state of the first `ROW_TASKS`, and the rest as "+N more"; "No tasks
 * held" for none, or why the read gave none. The row stays whatever the read
 * answered.
 */
export const RowTasks = ({
  sessionId,
  tasks,
}: {
  readonly sessionId: string;
  readonly tasks: HeldTasks;
}) => {
  const held = heldBy(tasks, sessionId);
  if (held.status !== "ready")
    return (
      <span className="session-row-fact" data-state={held.status}>
        {FAULT_WORDS[held.status]}
      </span>
    );
  if (held.items.length === 0)
    return <span className="session-row-fact">No tasks held</span>;
  const more = held.items.length - ROW_TASKS;
  return (
    <>
      <span className="session-row-fact">{count(held.items.length)}</span>
      {held.items.slice(0, ROW_TASKS).map(({ id, state, title }) => (
        <span className="session-row-task" key={id}>
          <span className="session-row-task-title">{title}</span>
          <TaskState state={state} />
        </span>
      ))}
      {more > 0 ? <span className="session-row-fact">+{more} more</span> : null}
    </>
  );
};

const Lease = ({
  asOf,
  task,
}: {
  readonly asOf: number;
  readonly task: HeldTask;
}) => {
  const until = task.claim.leaseExpiresAt;
  if (until === undefined) return "Held until its Session ends";
  return leaseExpired(task, asOf) ? (
    "Lease expired"
  ) : (
    <>
      Lease until <Moment iso={until} />
    </>
  );
};

const SectionTasks = ({ tasks }: { readonly tasks: SessionTasks }) => {
  if (tasks.status !== "ready")
    return (
      <p className="notice" data-state={tasks.status} role="status">
        {FAULT_WORDS[tasks.status]}
      </p>
    );
  if (tasks.items.length === 0) return <p className="empty">No tasks held</p>;
  return (
    <ul aria-label="Held tasks" className="task-list">
      {tasks.items.map((task) => (
        <li className="task" key={task.id}>
          <span className="task-title">{task.title}</span>
          <TaskState state={task.state} />
          <span className="task-fact">
            Task <code>{task.id}</code>
          </span>
          <span className="task-fact">
            <Lease asOf={tasks.asOf} task={task} />
          </span>
        </li>
      ))}
    </ul>
  );
};

/**
 * The detail's "Held tasks" section: each task a Session holds with its id,
 * title, state and lease ("Lease expired" once the host's clock passed it);
 * "No tasks held" for none, or why the read gave none. The rest of the
 * detail stays whatever the read answered.
 */
export const HeldTasksSection = ({
  sessionId,
  tasks,
}: {
  readonly sessionId: string;
  readonly tasks: HeldTasks;
}) => (
  <section className="session-tasks">
    <h2>Held tasks</h2>
    <SectionTasks tasks={heldBy(tasks, sessionId)} />
  </section>
);
