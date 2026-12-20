import { describe, expect, it } from "vitest";

import {
  compileProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  type ProcessHostLifecycleNode,
} from "./lifecycle.js";

type EventType = ProcessHostLifecycleEvent["type"];

const everyEvent: readonly ProcessHostLifecycleEvent[] = [
  { type: "cleanup" },
  { type: "exit" },
  { type: "fail" },
  { type: "launch" },
  { type: "lease" },
  { type: "output" },
  { type: "prepared" },
  { type: "snapshot" },
  { type: "start" },
  { type: "started" },
  { type: "stdinClose" },
  { type: "stdinData" },
  { type: "terminalAck" },
  { type: "terminalClose" },
  { type: "terminalControl" },
  { type: "terminate" },
];

const follow = (
  from: ProcessHostLifecycleNode,
  types: readonly EventType[],
): ProcessHostLifecycleNode =>
  types.reduce((node, type) => {
    const next = node.transitions.get(type);
    if (next === undefined) {
      throw new TypeError(`${node.description} does not accept ${type}.`);
    }
    return next;
  }, from);

const run = (types: readonly EventType[]): ProcessHostLifecycleNode =>
  follow(compileProcessHostLifecycle(everyEvent), types);

const accepts = (node: ProcessHostLifecycleNode, type: EventType): boolean =>
  node.transitions.has(type);

/**
 * Every node the lifecycle reaches, numbered in breadth-first order, with the
 * node each accepted event leads to.
 */
const describeGraph = (initial: ProcessHostLifecycleNode): string => {
  const order: ProcessHostLifecycleNode[] = [];
  const visit = (level: readonly ProcessHostLifecycleNode[]): void => {
    const fresh = level.filter(
      (node, index) => !order.includes(node) && level.indexOf(node) === index,
    );
    if (fresh.length === 0) return;
    order.push(...fresh);
    visit(fresh.flatMap((node) => [...node.transitions.values()]));
  };
  visit([initial]);
  return order
    .map((node, id) => {
      const edges = [...node.transitions].map(
        ([type, next]) => `${type}->${String(order.indexOf(next))}`,
      );
      return `${String(id)} ${node.description}: ${edges.join(" ")}`.trim();
    })
    .join("\n");
};

describe("process-host lifecycle", () => {
  it("holds every state and transition of the protocol lifecycle", () => {
    // The graph the earlier XState machine compiled to, node for node.
    expect(describeGraph(compileProcessHostLifecycle(everyEvent))).toBe(
      [
        "0 initial: launch->1",
        "1 launch-sent: fail->2 prepared->3 terminate->4",
        "2 failed: cleanup->5",
        "3 prepared: fail->2 lease->6 start->7 terminate->4",
        "4 terminating: exit->8 fail->2 output->4 snapshot->4 terminalAck->4",
        "5 cleaned:",
        "6 leased: fail->2 start->7 terminate->4",
        "7 start-sent: fail->2 started->9 terminate->4",
        "8 terminal: cleanup->5 terminalAck->8",
        "9 running: exit->8 fail->2 output->9 snapshot->9 stdinClose->10 stdinData->9 terminalAck->9 terminalClose->4 terminalControl->9 terminate->4",
        "10 running: exit->8 fail->2 output->10 snapshot->10 terminalAck->10 terminalClose->4 terminalControl->10 terminate->4",
      ].join("\n"),
    );
  });

  it("owns the complete prepared, running, terminating, and cleanup order", () => {
    const cleaned = run([
      "launch",
      "prepared",
      "start",
      "started",
      "stdinData",
      "stdinClose",
      "output",
      "snapshot",
      "terminate",
      "output",
      "snapshot",
      "exit",
      "cleanup",
    ]);
    expect(cleaned.description).toBe("cleaned");
    expect(cleaned.transitions.size).toBe(0);
  });

  it("rejects input after close and duplicate lifecycle events", () => {
    const running = run([
      "launch",
      "prepared",
      "start",
      "started",
      "stdinClose",
    ]);
    expect(running.description).toBe("running");
    expect(accepts(running, "stdinData")).toBe(false);
    expect(accepts(running, "start")).toBe(false);
    expect(accepts(running, "stdinClose")).toBe(false);
  });

  it("keeps host failure distinct from target exit until cleanup", () => {
    const failed = run(["launch", "fail"]);
    expect(failed.description).toBe("failed");
    expect(accepts(failed, "exit")).toBe(false);
    expect(accepts(failed, "cleanup")).toBe(true);
  });

  it("takes only the cleanup after a Terminal's incomplete output, leaving its close unacknowledged", () => {
    const failed = run([
      "launch",
      "prepared",
      "start",
      "started",
      "terminalControl",
      "terminalClose",
      "fail",
    ]);
    expect(failed.description).toBe("failed");
    // The order the helper used to send: the close acknowledgement after the failure.
    expect(accepts(failed, "terminalAck")).toBe(false);
    expect(follow(failed, ["cleanup"]).description).toBe("cleaned");
  });

  it("grants a lease once, between prepared and start", () => {
    expect(accepts(run(["launch"]), "lease")).toBe(false);
    const leased = run(["launch", "prepared", "lease"]);
    expect(leased.description).toBe("leased");
    expect(accepts(leased, "lease")).toBe(false);
    expect(accepts(leased, "terminate")).toBe(true);
    const running = follow(leased, ["start", "started"]);
    expect(accepts(running, "lease")).toBe(false);
  });

  it("does not admit product start before the stopped target receipt", () => {
    const initial = compileProcessHostLifecycle(everyEvent);
    expect(accepts(initial, "start")).toBe(false);
    const launchSent = follow(initial, ["launch"]);
    expect(accepts(launchSent, "start")).toBe(false);
    expect(accepts(launchSent, "prepared")).toBe(true);
  });

  it("starts at the initial state, which accepts only a launch", () => {
    const initial = compileProcessHostLifecycle(everyEvent);
    expect(initial.description).toBe("initial");
    expect([...initial.transitions.keys()]).toEqual(["launch"]);
  });

  it("keeps a streaming event on its node and splits running by input state", () => {
    const running = run(["launch", "prepared", "start", "started"]);
    expect(running.description).toBe("running");
    expect(running.transitions.get("output")).toBe(running);
    expect(running.transitions.get("stdinData")).toBe(running);

    const inputClosed = running.transitions.get("stdinClose");
    expect(inputClosed?.description).toBe("running");
    expect(inputClosed).not.toBe(running);
    expect(inputClosed?.transitions.has("stdinData")).toBe(false);
    expect(inputClosed?.transitions.get("output")).toBe(inputClosed);
  });

  it("follows only the events it is given", () => {
    const launchOnly = compileProcessHostLifecycle([{ type: "launch" }]);
    const launched = follow(launchOnly, ["launch"]);
    expect(launched.description).toBe("launch-sent");
    expect(launched.transitions.size).toBe(0);
    expect(compileProcessHostLifecycle([]).transitions.size).toBe(0);
  });
});
