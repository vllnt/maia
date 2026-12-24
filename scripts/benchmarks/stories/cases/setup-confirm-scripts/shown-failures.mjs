import { copied } from "../../verifier-cases.mjs";

import { RECEIPT_A } from "./confirm-failures.mjs";
import {
  A,
  B,
  changed,
  DIGEST_A,
  DIGEST_B,
  FIRST,
  literally,
  OTHER_DIGEST,
  PIPED,
  resultOf,
  SECOND,
  storedOf,
  storedReply,
  world,
  YES,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Result} Result
 */

/** The world's `session show` of `id` with `change` applied to a copy of its Session. @param {string} id @param {(session: Record<string, unknown> & { worktree: Record<string, unknown> }) => void} change @returns {World} */
const shownNow = (id, change) => {
  const key = `session show ${id}`;
  const [, reply] = world.find(([recorded]) => recorded === key) ?? [
    "",
    { body: {} },
  ];
  const copy = copied(reply);
  change(
    /** @type {{ result: { result: { session: Record<string, unknown> & { worktree: Record<string, unknown> } } } }} */ (
      copy.body
    ).result.result.session,
  );
  return [[key, copy]];
};

/** The live `session show` failures. @type {ReadonlyArray<Failure>} */
const shownFailures = [
  [
    literally(`${FIRST}'s setup is pending, not succeeded`),
    shownNow(A, (session) => {
      session.worktree.setup = "pending";
    }),
  ],
  [
    literally(`${FIRST}'s setup is failed, not succeeded`),
    shownNow(A, (session) => {
      session.worktree.setup = "failed";
    }),
  ],
  [
    literally(`${SECOND}'s setup is pending, not succeeded`),
    shownNow(B, (session) => {
      session.worktree.setup = "pending";
    }),
  ],
  [
    literally(`${SECOND} has no worktree`),
    shownNow(B, (session) => Reflect.deleteProperty(session, "worktree")),
  ],
  [
    literally(`maia session show ${A} did not answer`),
    [
      [
        `session show ${A}`,
        {
          body: { error: { code: "resource_not_found" }, ok: false },
          status: 66,
        },
      ],
    ],
  ],
];

const RECEIPT_B = resultOf("confirmedB").receipt;
const COMMAND_B = String(RECEIPT_B.commandId);
/**
 * Another change's receipt, written by hand from the reach story's
 * recorded list row of its control (ID, command, method, state, target and
 * time); the revision and event cursor hold made-up values.
 */
const REACH = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: "listener-reach-1",
  createdAt: "2026-12-18T05:40:35.847Z",
  eventCursor: "40",
  method: "node.reach.confirm",
  receiptId: "receipt_dfad4006c2e3496c8493595c5ce2e9b7",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "reach", type: "node" },
  updatedAt: "2026-12-18T05:40:35.847Z",
};
const BEFORE = "2026-12-17T00:00:00.000Z";

/** The Node's stored receipt of `--yes`'s command, against a printed one changed. @param {string} text @param {(receipt: Record<string, unknown>) => void} change @param {World} [replies] @returns {Failure} */
const printedFailure = (text, change, replies = []) => [
  literally(text),
  replies,
  changed((run) => {
    const body = /** @type {{ result: { result: Result } }} */ (
      JSON.parse(String(run.confirmedB.stdout))
    );
    change(body.result.result.receipt);
    run.confirmedB.stdout = JSON.stringify(body);
  }),
];

/**
 * A printed receipt the Node does not hold under its command: another
 * change's receipt ID or command, another actor or older timestamps,
 * each with the stored reply as the Node holds it; then a stored receipt
 * under another command, of another method or in another state, on
 * another target or with another stored result; a receipt with no actor
 * or no creation or update time on both sides; and none at all.
 * @type {ReadonlyArray<Failure>}
 */
const storedFailures = [
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds receiptId ${String(RECEIPT_B.receiptId)}, not ${YES}'s ${REACH.receiptId}`,
    (receipt) => {
      receipt.receiptId = REACH.receiptId;
    },
  ),
  printedFailure(
    `the Node's receipt of command ${REACH.commandId} holds receiptId ${REACH.receiptId}, not ${YES}'s ${String(RECEIPT_B.receiptId)}`,
    (receipt) => {
      receipt.commandId = REACH.commandId;
    },
    [storedReply(REACH, { delivery: "new" })],
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds actorId actor_local_user, not ${YES}'s actor_other`,
    (receipt) => {
      receipt.actorId = "actor_other";
    },
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds createdAt ${String(RECEIPT_B.createdAt)}, not ${YES}'s ${BEFORE}`,
    (receipt) => {
      receipt.createdAt = BEFORE;
      receipt.updatedAt = BEFORE;
    },
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds updatedAt ${String(RECEIPT_B.updatedAt)}, not ${YES}'s ${BEFORE}`,
    (receipt) => {
      receipt.updatedAt = BEFORE;
    },
  ),
  [
    literally(
      `the Node's receipt of command ${String(RECEIPT_A.commandId)} stores Session ${A} under digest ${OTHER_DIGEST}, not ${PIPED}'s ${A} under ${DIGEST_A}`,
    ),
    [storedOf("confirmedA", { sessionId: A, setupDigest: OTHER_DIGEST })],
  ],
  [
    literally(
      `the Node's receipt of command ${COMMAND_B} stores Session ${A} under digest ${DIGEST_B}, not ${YES}'s ${B} under ${DIGEST_B}`,
    ),
    [storedOf("confirmedB", { sessionId: A, setupDigest: DIGEST_B })],
  ],
  [
    literally(
      `the Node's receipt of command ${String(RECEIPT_A.commandId)} targets session:${B}, not ${PIPED}'s session:${A}`,
    ),
    [
      storedReply(
        { ...RECEIPT_A, target: { id: B, type: "session" } },
        { sessionId: A, setupDigest: DIGEST_A },
      ),
    ],
  ],
  ...[
    ["commandId", "command_other", COMMAND_B],
    ["method", "session.setup.preview", "session.setup.confirm"],
    ["state", "failed", "succeeded"],
  ].map(
    ([field = "", stored = "", printed = ""]) =>
      /** @type {Failure} */ ([
        literally(
          `the Node's receipt of command ${COMMAND_B} holds ${field} ${stored}, not ${YES}'s ${printed}`,
        ),
        [
          [
            `receipt show ${COMMAND_B}`,
            storedReply(
              { ...RECEIPT_B, [field]: stored },
              { sessionId: B, setupDigest: DIGEST_B },
            )[1],
          ],
        ],
      ]),
  ),
  ...[
    ["actorId", "names no actor"],
    ["createdAt", "has no creation time"],
    ["updatedAt", "has no update time"],
  ].map(
    ([field = "", words = ""]) =>
      /** @type {Failure} */ ([
        literally(`${YES}'s receipt ${words}`),
        [
          storedReply(
            Object.fromEntries(
              Object.entries(RECEIPT_B).filter(([key]) => key !== field),
            ),
            { sessionId: B, setupDigest: DIGEST_B },
          ),
        ],
        changed((run) => {
          const body = /** @type {{ result: { result: Result } }} */ (
            JSON.parse(String(run.confirmedB.stdout))
          );
          Reflect.deleteProperty(body.result.result.receipt, field);
          run.confirmedB.stdout = JSON.stringify(body);
        }),
      ]),
  ),
  [
    literally(`maia receipt show ${COMMAND_B} did not answer`),
    [
      [
        `receipt show ${COMMAND_B}`,
        {
          body: { error: { code: "resource_not_found" }, ok: false },
          status: 66,
        },
      ],
    ],
  ],
];

export { shownFailures, storedFailures };
