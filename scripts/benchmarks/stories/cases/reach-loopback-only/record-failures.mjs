import {
  answerFailure,
  answerIn,
  BEARER_ALONE,
  BIND,
  healthy,
  LISTENER,
  recordFailure,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Fields} Fields
 */

/** Each record field the verifier reads, missing or wrong. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  ...[
    ["bind", "the run recorded no confirmed bind"],
    ["controlBind", "the run recorded no control's bind"],
    ["api", "the run recorded no loopback API: undefined"],
    ["session", "the run recorded no stand-in Session"],
    ["routine", "the run recorded no routine"],
    [
      "reach",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    [
      "baseline",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    [
      "invocation",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    ["probes", "the run sent nothing to listener"],
    ["controls", "the run sent nothing to loopback"],
  ].map(([key = "", text = ""]) =>
    recordFailure(text, (run) => Reflect.deleteProperty(run, key)),
  ),
  recordFailure("the run sent nothing to listener", (run) => {
    run.probes = [];
  }),
  recordFailure(
    "the confirmed bind 127.0.0.1:41002 is no private address beside loopback's own",
    (run) => {
      run.bind = "127.0.0.1:41002";
    },
  ),
  recordFailure(
    "the confirmed bind 203.0.113.5:41002 is no private address beside loopback's own",
    (run) => {
      run.bind = "203.0.113.5:41002";
    },
  ),
  recordFailure(
    `the control's bind 127.0.0.3:80 is no private address beside loopback's own`,
    (run) => {
      run.controlBind = "127.0.0.3:80";
    },
  ),
  recordFailure(`the control's bind is the listener's ${BIND}`, (run) => {
    run.controlBind = run.bind;
  }),
  recordFailure("the run recorded no loopback API: 127.0.0.2:41001", (run) => {
    run.api = "127.0.0.2:41001";
  }),
];

/** The listener's opening and its baseline. @type {ReadonlyArray<Failure>} */
const openingFailures = [
  recordFailure(
    "the piped reach confirmation exited 70 with reach undefined, not listening",
    (run) => {
      run.reach = {
        argv: ["enable", "--confirm-stdin"],
        code: 70,
        error: "storage_conflict",
      };
    },
  ),
  recordFailure(
    "the piped reach confirmation exited 0 with reach failed, not listening",
    (run) => {
      run.reach.result = { applied: { code: "bind_failed", state: "failed" } };
    },
  ),
  recordFailure(
    "the listener answered the operator's bearer alone with 401 authentication_failed, not 200",
    (run) => {
      run.baseline = {
        code: "authentication_failed",
        status: 401,
        valueShown: false,
      };
    },
  ),
  recordFailure(
    "the Invocation probe or its baseline showed a value the run sent",
    (run) => {
      run.baseline = { ...run.baseline, valueShown: true };
    },
  ),
];

/** Loopback's recorded refusal of the Invocation attachment, at its credential check. */
const LOCAL_REFUSAL = healthy.invocation.loopback;

/** The Invocation attachment's failures (design section 5). @type {ReadonlyArray<Failure>} */
const invocationFailures = [
  [
    "listener",
    { status: 200, valueShown: false },
    "the listener answered an Invocation attachment with 200, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "role_denied",
      message: BEARER_ALONE,
      status: 403,
      valueShown: false,
    },
    "the listener answered an Invocation attachment with 403 role_denied, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "authentication_failed",
      message: "Node API bearer authentication failed.",
      status: 401,
      valueShown: false,
    },
    `the listener refused an Invocation attachment saying "Node API bearer authentication failed.", not that it takes the operator's bearer alone`,
  ],
  [
    "listener",
    undefined,
    "the listener answered an Invocation attachment with undefined, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "authentication_failed",
      message: BEARER_ALONE,
      status: 401,
      valueShown: true,
    },
    "the Invocation probe or its baseline showed a value the run sent",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, message: BEARER_ALONE },
    "loopback refused an Invocation attachment in the listener's words, not its credential check's",
  ],
  [
    "loopback",
    { status: 200, valueShown: false },
    "loopback answered an Invocation attachment with 200, not 401 authentication_failed from its credential check",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, code: "role_denied", status: 403 },
    "loopback answered an Invocation attachment with 403 role_denied, not 401 authentication_failed from its credential check",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, message: "Node API bearer authentication failed." },
    `loopback refused an Invocation attachment saying "Node API bearer authentication failed.", not "Local authentication failed."`,
  ],
].map(([where = "", answer, text = ""]) =>
  recordFailure(String(text), (run) => {
    const side = /** @type {"listener" | "loopback"} */ (where);
    if (answer === undefined) Reflect.deleteProperty(run.invocation, side);
    else run.invocation[side] = /** @type {Fields} */ (answer);
  }),
);

/** The probe set itself: one missing, one twice, one more, one sent to loopback. @type {ReadonlyArray<Failure>} */
const probeSetFailures = [
  recordFailure(
    "to listener, not each of the 19 loopback-only methods once",
    (run) => {
      run.probes.push({ ...answerIn(run, "probes", "editor.list") });
    },
  ),
  recordFailure(
    "to listener, not each of the 19 loopback-only methods once",
    (run) => {
      run.probes.push({
        ...answerIn(run, "probes", "editor.list"),
        method: "node.status",
      });
    },
  ),
  recordFailure(
    "to loopback, not each of the 19 loopback-only methods once",
    (run) => {
      run.controls.pop();
    },
  ),
  answerFailure(
    "the run's node.pairing.show went to loopback, not listener",
    ["probes", "node.pairing.show"],
    { where: "loopback" },
  ),
  answerFailure(
    "the run's node.pairing.show went to listener, not loopback",
    ["controls", "node.pairing.show"],
    { where: "listener" },
  ),
];

/** A listener probe's other answers: a 200, a bearer refusal and another code. @type {ReadonlyArray<readonly [string, Fields]>} */
const PROBE_ANSWERS = [
  ["200", { code: undefined, message: undefined, status: 200 }],
  ["401 authentication_failed", { code: "authentication_failed", status: 401 }],
  ["403 storage_conflict", { code: "storage_conflict" }],
];

/**
 * One listener probe's failures (design section 3): no probe, a 200, a
 * bearer refusal, another code, a message naming another method, and the
 * panel's words.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const probeFailures = (method) => {
  const other = method === "editor.list" ? "editor.open" : "editor.list";
  return [
    recordFailure(
      "to listener, not each of the 19 loopback-only methods once",
      (run) => {
        run.probes = run.probes.filter((probe) => probe.method !== method);
      },
    ),
    ...PROBE_ANSWERS.map(([shown, fields]) =>
      answerFailure(
        `the listener answered ${method} with ${shown}, not 403 role_denied`,
        ["probes", method],
        fields,
      ),
    ),
    ...[
      `${other} is not served ${LISTENER}`,
      `${method} is not served through the panel's configured origin`,
    ].map((words) =>
      wordsFailure(method, `${words}; run it from loopback or over SSH.`),
    ),
  ];
};

/** A listener probe refused in `words` that do not name it. @param {string} method @param {string} words @returns {Failure} */
const wordsFailure = (method, words) =>
  answerFailure(
    `the listener refused ${method} saying "${words}", not that ${method} is not served ${LISTENER}`,
    ["probes", method],
    { message: words },
  );

export {
  invocationFailures,
  openingFailures,
  probeFailures,
  probeSetFailures,
  recordFailures,
  wordsFailure,
};
