import type { LocalNodeRequestPayload } from "@maiaos/protocol";

/**
 * Six ordinary requests run at once. One that finds the six slots full waits
 * for its turn; the limit refused it at once before, and a page that reads
 * every Session of a person sends its reads together. Every operation waits
 * in the one line: a waiter keeps its place and its 3 seconds, and waiters
 * wake in the order they came, so waiting reads cannot keep a stop, a message
 * or an approval from its turn. A request that arrives at the instant a slot
 * is free may take it ahead of the line. At most 12 requests wait (twice
 * the slots: a read answers in under a second, so twelve get their turn well
 * inside the wait), each at most 3 seconds, inside the 5 seconds a client
 * gives a request. The limit still refuses a request past either bound
 * `saturated`, so 1,000 requests at once cost 6 running handlers and 12
 * waiting fibers for at most 3 seconds, and 982 refusals at once. The wait
 * ends before the handler starts: the handler sees the state of the moment it
 * runs, as for a request that came 3 seconds later. Some reads do work (a
 * plan, an inbox check, a registry refresh); each repeats without harm. The
 * wait shows as the `Admission.takeTurn` span.
 */
export const ORDINARY_TURNS = {
  places: 12,
  slots: 6,
  wait: "3 seconds",
} as const;

export const mutatingControlMethods = new Set<
  LocalNodeRequestPayload["method"]
>([
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "project.context.record",
  "project.instructions.change.confirm",
  "project.knowledge.add.commit",
  "project.knowledge.remove.confirm",
  "project.register",
  "session.archive",
  "session.background.cancel.confirm",
  "session.background.mark",
  "session.create",
  "session.fork.confirm",
  "session.inbox.ack",
  "session.message.send",
  "session.resume",
  "session.setup.confirm",
  "session.spawn.confirm",
  "session.start",
  "session.stop",
  "session.switch.confirm",
  "terminal.create",
  "turn.send",
  "workspace.repository.attach",
]);

/**
 * A long poll: the request asks the Node to hold it, and sizes that hold to
 * its client deadline (up to 4 of the 5 seconds). A wait for a turn first
 * would pass the deadline, so the limit refuses a long poll at once, as
 * before. The registry has no field for a held request: the request's own
 * wait parameter is the rule, with no list of methods to keep. The protocol
 * spells that parameter two ways; a test walks every request schema and fails
 * on a wait parameter missing here.
 */
export const WAIT_PARAMETERS = ["waitMilliseconds", "waitMs"] as const;
