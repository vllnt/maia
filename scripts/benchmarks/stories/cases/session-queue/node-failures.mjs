import { changedIn, keyIn } from "../../verifier-cases.mjs";

import {
  changed,
  eventsWith,
  FIRST,
  listedWith,
  OTHER,
  record,
  resultIn,
  resultWith,
  SECOND,
  turnOf,
  turnWith,
  world,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Result} Result
 * @typedef {import("./fixture.mjs").Run} Run
 */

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

export { boundFailures, hardenedFailures, nodeFailures };
