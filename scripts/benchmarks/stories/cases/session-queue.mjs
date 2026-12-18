import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, keyIn } from "../verifier-cases.mjs";

/**
 * The session-queue verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.457 with the stand-in agent,
 * and what that Node answered the verifier after the run. Before #550
 * (0.1.0-canary.370), the Node failed every read of the Session's events
 * after a promote that steers, with `storage_corrupt`.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Result} Result
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ held: string; session: string; steps: Step[] }} Run
 */

const recorded = /** @type {Readonly<{ record: Run; world: World }>} */ (
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../fixtures/bench-stories/session-queue.json",
      ),
      "utf8",
    ),
  )
);

/** The replies the session-queue verifier passes on. */
export const world = recorded.world;

/** The record the session-queue verifier passes on. */
export const record = recorded.record;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(record);
  change(run);
  return run;
};

/** The record with one step's outcome replaced. @param {string} name @param {Record<string, unknown>} outcome */
const answered = (name, outcome) =>
  changed((run) => {
    run.steps = run.steps.map((step) =>
      step.name === name ? { ...step, outcome } : step,
    );
  });

/** A step's answer in a run. @param {Run} run @param {string} name @returns {Result} */
const resultIn = (run, name) =>
  /** @type {Result} */ (
    run.steps.find((step) => step.name === name)?.outcome.result ?? {}
  );

/** The record with part of one step's answer changed. @param {string} name @param {Record<string, unknown>} part */
const resultWith = (name, part) =>
  changed((run) => {
    Object.assign(resultIn(run, name), part);
  });

/** The turn a step's answer names. @param {string} name */
const turnOf = (name) => String(resultIn(record, name).turnId);

const FIRST = turnOf("send with no mode");
const SECOND = turnOf("send with --queue");
const OTHER = "turn_00000000000000000000000000000000";

/** The Node's turn with part of it changed. @param {string} id @param {Record<string, unknown>} part */
const turnWith = (id, part) =>
  changedIn(world, `session turn show ${id} --include-content`, (result) => {
    Object.assign(/** @type {Result} */ (result.turn), part);
  });

/** The Session's events with `change` applied. @param {(items: Result[]) => void} change */
const eventsWith = (change) =>
  changedIn(world, keyIn(world, "session events list", 0), (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/** A listing with `change` applied to its rows. @param {number} index @param {(items: Result[]) => void} change */
const listedWith = (index, change) =>
  changedIn(world, keyIn(world, "session list --all", index), (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/** A refusal of a step as the runner records it. @param {string} code @param {number} exit */
const refusal = (code, exit) => ({ code, exit, message: "refused" });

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

/** Each change of the Node's answers that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
const nodeFailures = [
  [
    /maia session events list --session session_\w+ --limit 32 did not answer/u,
    [
      [
        keyIn(world, "session events list", 0),
        {
          body: {
            error: {
              code: "storage_corrupt",
              message: "The persisted session event type is unsupported.",
            },
            ok: false,
          },
          status: 70,
        },
      ],
    ],
  ],
  [
    /the held turn reads "interrupted" with "Steered: Then run the fast lint\."/u,
    turnWith(record.held, { state: "interrupted" }),
  ],
  [
    /the held turn reads "completed" with "Steered: Then run the lint\."/u,
    turnWith(record.held, { responseText: "Steered: Then run the lint." }),
  ],
  [
    /the promoted message reads "queued" with "Then run the fast lint\."/u,
    turnWith(SECOND, { state: "queued" }),
  ],
  [
    /the promoted message reads "completed" with "Then run the fast lint\." and the answer "Heard: Then run the fast lint\."/u,
    turnWith(SECOND, { responseText: "Heard: Then run the fast lint." }),
  ],
  [
    /the promoted message reads "completed" with "Then run the lint\."/u,
    turnWith(SECOND, { input: { text: "Then run the lint.", type: "text" } }),
  ],
  [
    /the cancelled message reads "completed" "turn_rejected"/u,
    turnWith(FIRST, { state: "completed" }),
  ],
  [
    /the cancelled message reads "failed" "runtime_failed"/u,
    turnWith(FIRST, { failureReason: "runtime_failed" }),
  ],
  [
    /the second held turn reads "completed", not interrupted/u,
    turnWith(turnOf("send a new held turn"), { state: "completed" }),
  ],
  [
    /the turn of send --now with a file reads "failed" with "Use the attached drawing instead\." and the answer/u,
    turnWith(turnOf("send --now with a file"), { state: "failed" }),
  ],
  [
    /the turn of send to the stopped Session reads "queued" with/u,
    turnWith(turnOf("send to the stopped Session"), { state: "queued" }),
  ],
  [
    /the turn of send --now to the idle Session reads "running" with/u,
    turnWith(turnOf("send --now to the idle Session"), { state: "running" }),
  ],
  [
    /the Node lists no Session "session_\w+"/u,
    listedWith(0, (items) => {
      items.pop();
    }),
  ],
  [
    /the Session's turn.steered events read \[\], not one/u,
    eventsWith((items) => {
      const index = items.findIndex(
        ({ eventType }) => eventType === "turn.steered",
      );
      items.splice(index, 1);
    }),
  ],
  [
    /the Session's turn.steered events read \[\["turn_\w+","turn_0+"\]\]/u,
    eventsWith((items) => {
      const steered = items.find(
        ({ eventType }) => eventType === "turn.steered",
      );
      Object.assign(/** @type {Result} */ (steered?.payload), {
        sourceTurnId: OTHER,
      });
    }),
  ],
  [
    /the Session queued \[(?:"turn_\w+",){7}"turn_0+"\], not the story's turns/u,
    eventsWith((items) => {
      const queued = items.find(({ eventType }) => eventType === "turn.queued");
      items.push({ ...queued, payload: { turnId: OTHER } });
    }),
  ],
  [
    /the Node holds the resumes \[\], not \[\["session-queue-resume\.resume","succeeded","session_\w+"\]\]/u,
    changedIn(
      world,
      "receipt list --method session.resume --limit 32",
      (result) => {
        result.items = [];
      },
    ),
  ],
  [
    /the Node holds the resumes \[\["session-queue-resume\.resume","succeeded","session_\w+"\],\["session-queue-resume\.resume"/u,
    changedIn(
      world,
      "receipt list --method session.resume --limit 32",
      (result) => {
        const [item] = /** @type {Result[]} */ (result.items);
        result.items = [item, item];
      },
    ),
  ],
  [
    /the queue now reads \{"id":"turn_0+".*running and \[\] queued, not empty/u,
    changedIn(world, keyIn(world, "session turn queue list", 0), (result) => {
      result.activeTurn = { id: OTHER, revision: "1", state: "running" };
    }),
  ],
  [
    /the queue now reads nothing running and \[\{"id":"turn_0+"/u,
    changedIn(world, keyIn(world, "session turn queue list", 0), (result) => {
      result.queue = [{ id: OTHER, position: 1, revision: "1" }];
    }),
  ],
  [
    /the Node lists the Sessions \["session_\w+","session_0+"\], not the story's one/u,
    listedWith(1, (items) => {
      items.push({
        ...items[0],
        id: "session_00000000000000000000000000000000",
      });
    }),
  ],
];

/** The record's queue list answer at `name`. @param {Run} run @param {string} name */
const queueIn = (run, name) =>
  /** @type {Result[]} */ (resultIn(run, name).queue);

/** The changes the review of the first round added, each failing the verifier for its own reason. @type {ReadonlyArray<Failure>} */
const hardenedFailures = [
  [
    /the send to the stopped Session answered the receipt nothing, not a receipt ID/u,
    [],
    changed((run) => {
      delete resultIn(run, "send to the stopped Session").receipt;
      delete resultIn(run, "send to the stopped Session again").receipt;
    }),
  ],
  [
    /the send to the stopped Session answered the receipt "", not a receipt ID/u,
    [],
    changed((run) => {
      resultIn(run, "send to the stopped Session").receipt = { receiptId: "" };
      resultIn(run, "send to the stopped Session again").receipt = {
        receiptId: "",
      };
    }),
  ],
  [
    /the queue list named the second message at revision "", not a positive integer/u,
    [],
    changed((run) => {
      const [, second] = /** @type {[Result, Result]} */ (
        queueIn(run, "queue list")
      );
      second.revision = "";
      resultIn(run, "edit").revision = "1";
      const [left] = /** @type {[Result]} */ (
        queueIn(run, "queue list after the cancel")
      );
      left.revision = "1";
    }),
  ],
  [
    /promote again answered "already_dispatched" for "turn_0+", not already_dispatched for the promoted message/u,
    [],
    resultWith("promote again", { turnId: OTHER }),
  ],
  [
    /cancel after it left the queue answered "already_dispatched" for "turn_0+"/u,
    [],
    resultWith("cancel after it left the queue", { turnId: OTHER }),
  ],
  [
    /the turn of send to the stopped Session reads "completed" with "Pick the work up again\." and the answer "", not completed/u,
    turnWith(turnOf("send to the stopped Session"), { responseText: "" }),
  ],
  [
    /the turn of send --now to the idle Session reads "completed" with "WRONG TEXT"/u,
    turnWith(turnOf("send --now to the idle Session"), {
      input: { text: "WRONG TEXT", type: "text" },
    }),
  ],
  [
    /the turn of send --now with a file reads "completed" with "Use the attached drawing instead\." and the answer "Heard: Use the attached drawing instead\.", not/u,
    turnWith(turnOf("send --now with a file"), {
      responseText: "Heard: Use the attached drawing instead.",
    }),
  ],
  [
    /the turn of send --now with a file holds the files \[\], not \[\["drawing\.svg","image\/svg\+xml"\]\]/u,
    turnWith(turnOf("send --now with a file"), { attachments: [] }),
  ],
  [
    /the turn of send to the stopped Session holds the files \[\["drawing\.svg","image\/svg\+xml"\]\], not \[\]/u,
    turnWith(turnOf("send to the stopped Session"), {
      attachments: [{ mediaType: "image/svg+xml", name: "drawing.svg" }],
    }),
  ],
  [
    /the Session queued \["(turn_\w+)",(?:"turn_\w+",){5}"\1"\], not the story's turns/u,
    eventsWith((items) => {
      const queued = items.filter(
        ({ eventType }) => eventType === "turn.queued",
      );
      const [first, last] = [queued[0], queued.at(-1)];
      if (first !== undefined && last !== undefined)
        last.payload = {
          .../** @type {Result} */ (last.payload),
          turnId: /** @type {Result} */ (first.payload).turnId,
        };
    }),
  ],
  [
    /the Node holds the resumes \[\["session-queue-resume\.resume","failed","session_\w+"\]\]/u,
    changedIn(
      world,
      "receipt list --method session.resume --limit 32",
      (result) => {
        const [item] = /** @type {Result[]} */ (result.items);
        result.items = [{ ...item, state: "failed" }];
      },
    ),
  ],
  [
    /the Node holds the resumes \[\["session-queue-resume\.resume","succeeded","session_0+"\]\]/u,
    changedIn(
      world,
      "receipt list --method session.resume --limit 32",
      (result) => {
        const [item] = /** @type {Result[]} */ (result.items);
        result.items = [
          {
            ...item,
            target: {
              id: "session_00000000000000000000000000000000",
              type: "session",
            },
          },
        ];
      },
    ),
  ],
];

/** The Session's `turn.queued` events with `change` applied to the last, or the first when `first`. @param {(event: Result) => void} change @param {boolean} [first] */
const queuedWith = (change, first = false) =>
  eventsWith((items) => {
    const queued = items.filter(({ eventType }) => eventType === "turn.queued");
    const event = /** @type {Result} */ (first ? queued[0] : queued.at(-1));
    change(event);
  });

/** The changes that bind the queued turns and the Node's one Session to the story's own. @type {ReadonlyArray<Failure>} */
const boundFailures = [
  [
    /the Session queued \[.*null\], not the story's turns \[/u,
    queuedWith((event) => {
      event.payload = {};
    }),
  ],
  [
    /the Session queued \["turn_0+",.*, not the story's turns \[/u,
    queuedWith((event) => {
      event.payload = { turnId: OTHER };
    }, true),
  ],
  [
    /the Node lists the Sessions \["session_standin_0+"\], not the story's one \["session_\w+"\]/u,
    listedWith(1, (items) => {
      items[0] = { ...items[0], id: "session_standin_0000000000000000" };
    }),
  ],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...recordFailures,
  ...nodeFailures,
  ...hardenedFailures,
  ...boundFailures,
];
