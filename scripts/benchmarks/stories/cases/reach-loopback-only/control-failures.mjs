import { copied } from "../../verifier-cases.mjs";

import { answerFailure, answerIn, healthy, recordFailure } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Fields} Fields
 */

/** The methods whose control writes a receipt. */
const RECEIPTED = [
  "connection.gateway.create",
  "connection.github.create",
  "mcp.servers.change.confirm",
  "node.pairing.confirm",
  "node.principal.confirm",
  "node.reach.confirm",
  "secret.set.confirm",
  "session.tools.set.confirm",
];

/** The weaker control's method and its pinned handler code (design section 6). */
const WEAKER = {
  code: "resource_not_found",
  method: "editor.open",
  status: 404,
};

/** The known defect's control, pinned (the trigger secret-store defect). */
const DEFECT = {
  code: "storage_failed",
  known: "the trigger secret-store defect",
  message:
    "The owner-only file store holds gateway keys and GitHub App keys only.",
  method: "routine.trigger.create.confirm",
};

/** A control missing from the record. @param {string} method @returns {Failure} */
const noControl = (method) =>
  recordFailure(
    "to loopback, not each of the 19 loopback-only methods once",
    (run) => {
      run.controls = run.controls.filter((answer) => answer.method !== method);
    },
  );

/**
 * A receipted control's failures: a replay, no receipt of its command and
 * no command at all.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const receiptedFailures = (method) => {
  const { result = {}, sent } = answerIn(copied(healthy), "controls", method);
  const fresh =
    result.delivery === undefined
      ? { replayed: true }
      : { delivery: "duplicate" };
  return [
    answerFailure(
      `loopback answered ${method} with delivery ${String(fresh.delivery)}, replayed ${String(fresh.replayed)}, not a new change`,
      ["controls", method],
      { result: { ...result, ...fresh } },
    ),
    answerFailure(
      `loopback answered ${method} with no succeeded receipt of its command ${String(sent)}`,
      ["controls", method],
      {
        result: {
          ...result,
          receiptCommandId: "listener-other-1",
          receiptId: undefined,
        },
      },
    ),
    answerFailure(
      `the run recorded no command ID for ${method}`,
      ["controls", method],
      { sent: undefined },
    ),
  ];
};

/**
 * One loopback control's failures: no control, the listener's refusal on
 * loopback and a result of another method; then a receipted one's
 * (`receiptedFailures`). The weaker control and the known defect's have
 * their own.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const controlFailures = (method) => {
  if (method === WEAKER.method || method === DEFECT.method)
    return [noControl(method)];
  const { result } = answerIn(copied(healthy), "controls", method);
  const other = method === "editor.list" ? "editor.open" : "editor.list";
  return [
    noControl(method),
    answerFailure(
      `loopback answered ${method} with 403 role_denied, so the request the listener refused was not valid`,
      ["controls", method],
      { code: "role_denied", result: undefined, status: 403 },
    ),
    answerFailure(
      `loopback answered ${method} with a result of ${other}`,
      ["controls", method],
      { result: { ...result, method: other } },
    ),
    ...(RECEIPTED.includes(method) ? receiptedFailures(method) : []),
  ];
};

/** The weaker control's failures (design section 6). @type {ReadonlyArray<Failure>} */
const weakerFailures = [
  [{ code: "role_denied", status: 403 }, "403 role_denied"],
  [{ code: "authentication_failed", status: 401 }, "401 authentication_failed"],
  [{ code: undefined, status: 404 }, "404"],
  [{ code: "internal_error", status: 500 }, "500 internal_error"],
  [{ code: undefined, message: undefined, status: undefined }, "undefined"],
  [{ code: "saturated", status: 503 }, "503 saturated"],
  [{ status: 200 }, "200 resource_not_found"],
  [{ status: 400 }, "400 resource_not_found"],
].map(([fields, shown]) =>
  answerFailure(
    `loopback answered ${WEAKER.method} with ${String(shown)}, not the handler's ${String(WEAKER.status)} ${WEAKER.code}`,
    ["controls", WEAKER.method],
    /** @type {Fields} */ (fields),
  ),
);

/** The weaker control refused in other words. @type {Failure} */
const weakerWordsFailure = answerFailure(
  `loopback refused ${WEAKER.method} saying "No editor other-editor on this machine; maia editor list names them.", not the handler's "No editor fake-listener-editor on this machine; maia editor list names them."`,
  ["controls", WEAKER.method],
  {
    message:
      "No editor other-editor on this machine; maia editor list names them.",
  },
);

/**
 * The known defect's control answered otherwise and not served: the
 * listener's refusal, the bearer's, no code, an unknown code, another
 * status or no answer; and in other words. `servedFailures` checks a
 * served answer.
 * @type {ReadonlyArray<Failure>}
 */
const defectFailures = [
  ...[
    [{ code: "role_denied", status: 403 }, "403 role_denied"],
    [
      { code: "authentication_failed", status: 401 },
      "401 authentication_failed",
    ],
    [{ code: undefined }, "500"],
    [{ code: "internal_error" }, "500 internal_error"],
    [{ status: 503 }, "503 storage_failed"],
    [{ code: undefined, message: undefined, status: undefined }, "undefined"],
  ].map(([fields, shown]) =>
    answerFailure(
      `loopback answered ${DEFECT.method} with ${String(shown)}, neither ${DEFECT.known}'s 500 ${DEFECT.code} nor the served create's 200`,
      ["controls", DEFECT.method],
      /** @type {Fields} */ (fields),
    ),
  ),
  answerFailure(
    `loopback failed ${DEFECT.method} saying "The file store failed.", not ${DEFECT.known}'s "${DEFECT.message}"`,
    ["controls", DEFECT.method],
    { message: "The file store failed." },
  ),
];

/** The gateway's control answered a replay its delivery does not name. @type {Failure} */
const gatewayFailure = answerFailure(
  "loopback answered connection.gateway.create with delivery undefined, replayed false, not a new change",
  ["controls", "connection.gateway.create"],
  {
    result: {
      ...answerIn(copied(healthy), "controls", "connection.gateway.create")
        .result,
      delivery: undefined,
      replayed: false,
    },
  },
);

/** A value the run sent shown in the answer to a method that carries one, on either side. @type {ReadonlyArray<Failure>} */
const valueFailures = [
  "connection.gateway.create",
  "connection.github.create",
  "routine.trigger.create.confirm",
  "secret.set.confirm",
].flatMap((method) => [
  answerFailure(
    `the listener's answer to ${method} showed a value the run sent`,
    ["probes", method],
    { valueShown: true },
  ),
  answerFailure(
    `the loopback's answer to ${method} showed a value the run sent`,
    ["controls", method],
    { valueShown: true },
  ),
]);

export {
  controlFailures,
  DEFECT,
  defectFailures,
  gatewayFailure,
  RECEIPTED,
  valueFailures,
  weakerFailures,
  weakerWordsFailure,
};
