import {
  answered,
  changed,
  FIRST,
  OTHER,
  record,
  refusal,
  resultIn,
  resultWith,
  SECOND,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Result} Result
 */

/** Each change of the record that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [
    /the run took the steps .*"send at the revision before the stop"\], not/u,
    [],
    changed((run) => {
      run.steps.pop();
    }),
  ],
  [
    /cancel exited 1 with "internal"/u,
    [],
    answered("cancel", refusal("internal", 1)),
  ],
  [
    /send with no mode answered "running" on the path nothing, not queued/u,
    [],
    resultWith("send with no mode", { state: "running" }),
  ],
  [
    /send with --queue answered "queued" on the path "native", not queued/u,
    [],
    resultWith("send with --queue", { path: "native" }),
  ],
  [
    /the queue list's running turn is "turn_0+" "running", not the held turn/u,
    [],
    resultWith("queue list", { activeTurn: { id: OTHER, state: "running" } }),
  ],
  [
    /the queue list's running turn is "turn_\w+" "dispatching", not the held turn/u,
    [],
    resultWith("queue list", {
      activeTurn: { id: record.held, state: "dispatching" },
    }),
  ],
  [
    /the queue list reads \[\["turn_\w+",1,"Then run the lint\."\],/u,
    [],
    changed((run) => {
      const listed = resultIn(run, "queue list");
      const queue = /** @type {Result[]} */ (listed.queue);
      listed.queue = [
        { ...queue[1], position: 1 },
        { ...queue[0], position: 2 },
      ];
    }),
  ],
  [
    /the edit answered "turn_\w+" "queued" at revision "3", not the second message queued at "1" plus one/u,
    [],
    resultWith("edit", { revision: "3" }),
  ],
  [
    /the edit answered "turn_\w+" "completed" at revision "2"/u,
    [],
    resultWith("edit", { state: "completed" }),
  ],
  [
    new RegExp(`the edit answered "${FIRST}" "queued"`, "u"),
    [],
    resultWith("edit", { turnId: FIRST }),
  ],
  [
    /edit at the old revision exited 0 with "no error", not a refusal with storage_conflict/u,
    [],
    answered("edit at the old revision", { exit: 0, result: {} }),
  ],
  [
    /edit at the old revision exited 0 with "storage_conflict", not a refusal/u,
    [],
    answered("edit at the old revision", refusal("storage_conflict", 0)),
  ],
  [
    /edit at the old revision exited 70 with "turn_not_queued", not a refusal with storage_conflict/u,
    [],
    answered("edit at the old revision", refusal("turn_not_queued", 70)),
  ],
  [
    /the cancel answered "turn_\w+" "already_dispatched", not the first message cancelled/u,
    [],
    resultWith("cancel", { outcome: "already_dispatched" }),
  ],
  [
    new RegExp(`the cancel answered "${SECOND}" "cancelled"`, "u"),
    [],
    resultWith("cancel", { turnId: SECOND }),
  ],
  [
    /after the cancel the queue reads \[\["turn_\w+",1,"Then run the lint\.","2"\]\]/u,
    [],
    changed((run) => {
      const listed = resultIn(run, "queue list after the cancel");
      const [item] = /** @type {Result[]} */ (listed.queue);
      listed.queue = [{ ...item, inputPreview: "Then run the lint." }];
    }),
  ],
  [
    /after the cancel the queue reads \[\["turn_\w+",1,"Then run the fast lint\.","1"\]\]/u,
    [],
    changed((run) => {
      const listed = resultIn(run, "queue list after the cancel");
      const [item] = /** @type {Result[]} */ (listed.queue);
      listed.queue = [{ ...item, revision: "1" }];
    }),
  ],
  [
    /the promote answered "already_dispatched" on the path "native"/u,
    [],
    resultWith("promote", { outcome: "already_dispatched" }),
  ],
  [
    /the promote answered "promoted" on the path "interrupt-restart"/u,
    [],
    resultWith("promote", { path: "interrupt-restart" }),
  ],
  [
    /the promote answered "promoted" on the path "native" into "turn_0+"/u,
    [],
    resultWith("promote", { sourceTurnId: OTHER }),
  ],
  [
    /the promote answered "promoted" on the path "native" into "turn_\w+", "queued"/u,
    [],
    resultWith("promote", { state: "queued" }),
  ],
  [
    /the promote answered "promoted" .*, "completed", not promoted natively/u,
    [],
    resultWith("promote", { turnId: FIRST }),
  ],
  [
    /promote again answered "promoted" for "turn_\w+", not already_dispatched for the promoted message/u,
    [],
    resultWith("promote again", { outcome: "promoted" }),
  ],
  [
    /cancel after it left the queue answered "cancelled" for "turn_\w+", not already_dispatched/u,
    [],
    resultWith("cancel after it left the queue", { outcome: "cancelled" }),
  ],
  [
    /edit after it left the queue exited 0 with "no error", not a refusal with turn_not_queued/u,
    [],
    answered("edit after it left the queue", { exit: 0, result: {} }),
  ],
  [
    /the send with a file took the path "native" into/u,
    [],
    resultWith("send --now with a file", { path: "native" }),
  ],
  [
    /the send with a file took the path "interrupt-restart" into "turn_0+"/u,
    [],
    resultWith("send --now with a file", { sourceTurnId: OTHER }),
  ],
  [
    /the send to the stopped Session answered "running" "new"/u,
    [],
    resultWith("send to the stopped Session", { state: "running" }),
  ],
  [
    /the send to the stopped Session answered "queued" "duplicate"/u,
    [],
    resultWith("send to the stopped Session", { delivery: "duplicate" }),
  ],
  [
    /the repeated send answered "new" "turn_\w+" with the receipt/u,
    [],
    resultWith("send to the stopped Session again", { delivery: "new" }),
  ],
  [
    /the repeated send answered "duplicate" "turn_0+"/u,
    [],
    resultWith("send to the stopped Session again", { turnId: OTHER }),
  ],
  [
    /the repeated send answered "duplicate" "turn_\w+" with the receipt "receipt_0+"/u,
    [],
    resultWith("send to the stopped Session again", {
      receipt: { receiptId: "receipt_00000000000000000000000000000000" },
    }),
  ],
  [
    /send at the revision before the stop exited 0 with "no error", not a refusal with storage_conflict/u,
    [],
    answered("send at the revision before the stop", { exit: 0, result: {} }),
  ],
  [
    /send at the revision before the stop exited 70 with "session_archived"/u,
    [],
    answered(
      "send at the revision before the stop",
      refusal("session_archived", 70),
    ),
  ],
  [
    /the --now send to the idle Session took the path "native", not none/u,
    [],
    resultWith("send --now to the idle Session", { path: "native" }),
  ],
  [
    /the --now send to the idle Session took the path nothing, not none/u,
    [],
    resultWith("send --now to the idle Session", { sourceTurnId: OTHER }),
  ],
];

export { recordFailures };
