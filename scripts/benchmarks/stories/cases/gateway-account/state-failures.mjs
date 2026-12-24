import { copied } from "../../verifier-cases.mjs";

import {
  answerFailures,
  identityFailures,
  receiptFailures,
} from "./answer-failures.mjs";
import {
  changed,
  ID,
  literally,
  PLANTED,
  REPLAY_KEY,
  resultOf,
  without,
  withResult,
  world,
} from "./fixture.mjs";
import { item } from "./request-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Result} Result
 * @typedef {import("./fixture.mjs").Body} Body
 * @typedef {import("./fixture.mjs").Step} Step
 */

const DISABLED = "maia connection disable gw --expected-revision 1";
const ENABLED = "maia connection enable gw --expected-revision 2";

/** One state change's failures. @param {Step} key @param {Readonly<{ other: string; revision: string; state: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const stateChangeFailures = (key, { other, revision, state, what }) => [
  ...answerFailures(key, what),
  ...identityFailures(key, { id: ID, name: "gw", what }),
  [
    literally(`${what} left gw ${other}, not ${state}`),
    [],
    withResult(key, (result) => {
      result.connection.state = other;
    }),
  ],
  ...receiptFailures(key, {
    commandId: String(resultOf(key).commandId),
    method: "connection.state.set",
    revision,
    what,
  }),
];

/** The state changes' failures. @type {ReadonlyArray<Failure>} */
const stateFailures = [
  ...stateChangeFailures("disabled", {
    other: "enabled",
    revision: "2",
    state: "disabled",
    what: DISABLED,
  }),
  ...stateChangeFailures("enabled", {
    other: "disabled",
    revision: "3",
    state: "enabled",
    what: ENABLED,
  }),
];

/** The world's list with `change` applied to a copy of its result. @param {(result: Result) => void} change @returns {World} */
const listedNow = (change) => {
  const [[, listed] = ["", { body: {} }]] = world;
  const reply = copied(listed);
  change(/** @type {Body} */ (reply.body).result.result);
  return [["connection list", reply]];
};

const FINAL_OTHER = "at the end of the run, not the one created at revision 3";

/** The final read's failures. @type {ReadonlyArray<Failure>} */
const finalFailures = [
  [
    literally("maia connection list shows no enabled gw at the end of the run"),
    listedNow((result) => {
      item(result, "gw").state = "disabled";
    }),
  ],
  [
    literally("maia connection list shows no enabled gw at the end of the run"),
    listedNow((result) => {
      item(result, "gw").name = "other";
    }),
  ],
  [
    literally(
      `maia connection list shows gw as ${ID} at revision 1 ${FINAL_OTHER}`,
    ),
    listedNow((result) => {
      item(result, "gw").revision = "1";
    }),
  ],
  [
    literally(
      `maia connection list shows gw as connection_other at revision 3 ${FINAL_OTHER}`,
    ),
    listedNow((result) => {
      item(result, "gw").connectionId = "connection_other";
    }),
  ],
  [
    literally("maia connection list shows the key at the end of the run"),
    listedNow((result) => {
      result.note = PLANTED;
    }),
  ],
  [
    literally("maia connection list shows the key at the end of the run"),
    listedNow((result) => {
      result.note = REPLAY_KEY;
    }),
  ],
  [
    literally("maia connection list did not answer"),
    [
      [
        "connection list",
        { body: { error: { code: "internal_error" }, ok: false }, status: 70 },
      ],
    ],
  ],
];

const NO_REPLAY_KEY = "the record names no other key the replay sent";

/** The record's own failures. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [
    literally("the record names no planted key"),
    [],
    changed((run) => {
      run.planted = "";
    }),
  ],
  [literally(NO_REPLAY_KEY), [], without("replayKey")],
  [
    literally(NO_REPLAY_KEY),
    [],
    changed((run) => {
      run.replayKey = run.planted;
    }),
  ],
  [
    literally("the record names no stand-in gateway on 127.0.0.1"),
    [],
    without("baseUrl"),
  ],
  [
    literally("the record names no stand-in gateway on 127.0.0.1"),
    [],
    changed((run) => {
      run.baseUrl = "https://gateway.example.com";
    }),
  ],
  [literally("the record holds no refusals"), [], without("refusals")],
];

export { finalFailures, recordFailures, stateFailures };
