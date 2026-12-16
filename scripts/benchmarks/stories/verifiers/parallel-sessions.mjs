import { environment, expect, read, run, verify } from "../verify.mjs";

/**
 * Three Sessions at once on the set-up Project, through the public CLI and
 * the stand-in agent, which answers "Heard: " and the message, and keeps a
 * "Hold:" turn running until an interrupt ends it.
 *
 * 1. Two Sessions start, each with a held first turn. On an account with
 *    the default cap of 2, the Node refuses a third `saturated`, naming
 *    `maia connection capacity set`, which the person then runs to give
 *    the account 3; the third Session starts with its own held turn.
 * 2. One `session list` reads the three Sessions, each its own ID, each
 *    working on its held turn at the same moment.
 * 3. A message queues behind the first Session's held turn; the person
 *    then interrupts the three held turns, and sends the second and third
 *    Sessions a message each.
 * 4. `session turn wait` returns the held turns interrupted and every other
 *    turn completed, and `session turn show` reads each one back in its
 *    own Session, a completed one answering its own message's word alone.
 * 5. The person archives the second Session, which then refuses a message
 *    with `session_archived`; `session unarchive` brings it back stopped
 *    and `session resume` runs it, so it answers a new message.
 *
 * @typedef {Readonly<{ held: string; session: string; word: string }>} Started a Session, its held first turn and its word
 * @typedef {Readonly<{ id: string; of: Started; state: string; word: string }>} Expected a turn, its Session, the state it ends in and the word its answer holds
 * @typedef {Readonly<{ id: string; state: string }>} Waited one turn as `session turn wait` returns it
 * @typedef {Readonly<{ responseText?: string; sessionId: string; state: string }>} Turn one turn as `session turn show` reads it back
 * @typedef {Readonly<{ activity?: string; id: string; latestTurnId?: string; latestTurnState?: string }>} Row one Session as `session list` reads it
 * @typedef {Readonly<{ connectionId: string; maxConcurrentSessions: number; revision: string }>} Connection
 */

const WORDS = ["apricot", "basil", "cedar"];
const DEFAULT_CAP = 2;
const WAIT = ["--timeout", "3m"];

/** A reply in the shape the caller names. @template T @param {ReadonlyArray<string>} arguments_ @param {string} [input] @returns {T} */
const reply = (arguments_, input) => {
  if (input === undefined)
    return /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));
  const { body, status } = run(arguments_, input);
  expect(
    status === 0 && body?.ok === true,
    `maia ${arguments_.join(" ")} failed: ${String(body?.error?.code)}`,
  );
  return /** @type {T} */ (body?.result?.result ?? body?.result);
};

/** The Session's revision. @param {string} session */
const revisionOf = (session) => {
  /** @type {{ session: { revision: string } }} */
  const shown = reply(["session", "show", session]);
  return shown.session.revision;
};

/** A message to `session`, with `flags`; resolves with its turn. @param {string} session @param {string} text @param {ReadonlyArray<string>} [flags] */
const send = (session, text, flags = []) => {
  /** @type {{ turnId: string }} */
  const sent = reply(
    [
      "session",
      "turn",
      "send",
      "--session",
      session,
      "--prompt-stdin",
      ...flags,
    ],
    text,
  );
  return sent.turnId;
};

/** Where the runner set the Sessions up: the Project and the placement flags. */
const where = () => [
  "--project",
  environment("MAIA_BENCH_PROJECT") ?? "",
  ...(environment("MAIA_BENCH_PLACEMENT") ?? "").split(" "),
];

/** `session create` with a held first turn. @param {string} word */
const create = (word) =>
  run(
    [
      "session",
      "create",
      ...where(),
      "--harness",
      "codex-cli",
      "--prompt-stdin",
    ],
    `Hold: ${word} keeps working.`,
  );

/** A Session that must start. @param {string} word @returns {Started} */
const started = (word) => {
  const { body, status } = create(word);
  const [item] =
    /** @type {ReadonlyArray<{ sessionId?: string; turnId?: string }>} */ (
      body?.result?.result?.items ?? []
    );
  expect(
    status === 0 && item?.sessionId !== undefined && item.turnId !== undefined,
    `the ${word} Session did not start: ${String(body?.error?.code)}`,
  );
  return { held: item.turnId, session: item.sessionId, word };
};

/** The account that runs `session`. @param {string} session @returns {Connection} */
const accountOf = (session) => {
  /** @type {{ session: { executor: { connectionId: string } } }} */
  const shown = reply(["session", "show", session]);
  /** @type {{ items: ReadonlyArray<Connection> }} */
  const { items } = reply(["connection", "list"]);
  const found = items.find(
    ({ connectionId }) => connectionId === shown.session.executor.connectionId,
  );
  expect(found !== undefined, `no account runs ${session}`);
  return found;
};

/**
 * On an account with the default cap, the Node refuses a third Session
 * until the person raises the cap to 3 with the command the refusal names.
 * @param {Connection} account
 */
const raisedPastDefault = (account) => {
  const { body, status } = create(WORDS[2] ?? "");
  expect(
    status !== 0 &&
      body?.error?.code === "saturated" &&
      body.error.message.includes("maia connection capacity set"),
    `a third Session on an account capped at ${String(DEFAULT_CAP)} was not refused saturated: exit ${String(status)}, ${String(body?.error?.code)}`,
  );
  reply([
    "connection",
    "capacity",
    "set",
    account.connectionId,
    "--max-sessions",
    "3",
    "--expected-revision",
    account.revision,
  ]);
};

/**
 * Two Sessions, then the third past the account's cap: the default 2, or
 * the cap the runner gave the account (`MAIA_BENCH_ACCOUNT_CAP`) in test
 * mode, where the third starts at once.
 * @returns {ReadonlyArray<Started>}
 */
const startThree = () => {
  const two = WORDS.slice(0, 2).map((word) => started(word));
  const account = accountOf(two[0]?.session ?? "");
  const cap = Number(environment("MAIA_BENCH_ACCOUNT_CAP") ?? DEFAULT_CAP);
  expect(
    account.maxConcurrentSessions === cap,
    `the account may run ${String(account.maxConcurrentSessions)} Sessions, not ${String(cap)}`,
  );
  if (cap === DEFAULT_CAP) raisedPastDefault(account);
  return [...two, started(WORDS[2] ?? "")];
};

/**
 * The three Sessions are three, and one `session list` reads each working
 * on its held turn at the same moment. @param {ReadonlyArray<Started>} three
 */
const workingTogether = (three) => {
  expect(
    new Set(three.map(({ session }) => session)).size === 3,
    `the three Sessions are ${three.map(({ session }) => session).join(", ")}`,
  );
  three.forEach(({ session }) => {
    /** @type {{ satisfied: boolean }} */
    const working = reply([
      "session",
      "wait",
      session,
      "--activity",
      "working",
      ...WAIT,
    ]);
    expect(working.satisfied, `${session} never worked`);
  });
  /** @type {{ items: ReadonlyArray<Row> }} */
  const { items } = reply(["session", "list", ...where().slice(0, 2)]);
  const idle = three.filter(({ held, session }) => {
    const row = items.find(({ id }) => id === session);
    return !(
      row?.activity === "working" &&
      row.latestTurnId === held &&
      row.latestTurnState === "running"
    );
  });
  expect(
    idle.length === 0,
    `the ${idle.map(({ word }) => word).join(", ")} Sessions were not working on their held turns with the others`,
  );
};

/**
 * `session turn wait` on `turns` returns every one of them, each in the
 * state `expected` names.
 * @param {ReadonlyArray<Expected>} turns @param {string} what
 */
const waited = (turns, what) => {
  /** @type {{ satisfied: boolean; turns: ReadonlyArray<Waited> }} */
  const result = reply([
    "session",
    "turn",
    "wait",
    ...turns.map(({ id }) => id),
    ...WAIT,
  ]);
  const states = turns.map(
    ({ id }) => result.turns.find((turn) => turn.id === id)?.state ?? "missing",
  );
  const expected = turns.map(({ state }) => state);
  expect(
    result.satisfied && states.join(",") === expected.join(","),
    `${what}: the wait returned ${states.join(", ")}, not ${expected.join(", ")}`,
  );
};

/**
 * Each turn as `session turn show` reads it back: in its state, of its
 * Session, and, when completed, answering its own message's word and no
 * other Session's word. @param {ReadonlyArray<Expected>} turns
 */
const shownTurns = (turns) => {
  turns.forEach(({ id, of: { session, word: own }, state, word }) => {
    /** @type {{ turn: Turn }} */
    const { turn } = reply([
      "session",
      "turn",
      "show",
      id,
      "--include-content",
    ]);
    const answer = turn.responseText ?? "";
    const others = WORDS.filter(
      (other) => other !== own && answer.includes(other),
    );
    expect(
      turn.sessionId === session && turn.state === state,
      `${id} is ${turn.state} in ${turn.sessionId}, not ${state} in ${session}`,
    );
    expect(
      state !== "completed" || (answer.includes(word) && others.length === 0),
      `the ${own} Session's turn ${id} answered "${answer}", not ${word}`,
    );
  });
};

/**
 * A message queues behind the first Session's held turn, then the person
 * interrupts every held turn. @param {ReadonlyArray<Started>} three
 * @returns {string} the queued turn
 */
const queueAndInterrupt = (three) => {
  const [{ held, session, word }] = /** @type {[Started]} */ (three);
  const queued = send(session, `Reply with ${word}-queued.`, ["--queue"]);
  /** @type {{ activeTurn?: { id: string }; queue: ReadonlyArray<{ id: string }> }} */
  const line = reply(["session", "turn", "queue", session]);
  expect(
    line.activeTurn?.id === held && line.queue.some(({ id }) => id === queued),
    `the ${word} Session does not run ${held} with ${queued} queued behind it`,
  );
  three.forEach((each) => {
    reply([
      "session",
      "turn",
      "interrupt",
      each.held,
      "--expected-session-revision",
      revisionOf(each.session),
    ]);
  });
  return queued;
};

/**
 * The person archives `second`, which then refuses a message with
 * `session_archived`; `session unarchive` brings it back stopped and
 * `session resume` runs it, so it takes a new message. @param {Started} second
 */
const archiveAndResume = ({ session, word }) => {
  const revised = (/** @type {string} */ verb) =>
    /** @type {{ state: string }} */ (
      reply([
        "session",
        verb,
        session,
        "--expected-revision",
        revisionOf(session),
      ])
    );
  revised("archive");
  const refused = run(
    ["session", "turn", "send", "--session", session, "--prompt-stdin"],
    `Reply with ${word}-archived.`,
  );
  expect(
    refused.status !== 0 && refused.body?.error?.code === "session_archived",
    `the archived ${word} Session took a message: exit ${String(refused.status)}, ${String(refused.body?.error?.code)}`,
  );
  const back = revised("unarchive").state;
  const resumed = revised("resume").state;
  expect(
    back === "stopped" && resumed === "running",
    `the ${word} Session came back ${back} and resumed ${resumed}, not stopped, then running`,
  );
  return send(session, `Reply with ${word}-resumed.`);
};

/** A completed turn of `of` answering `word`. @param {string} id @param {Started} of @param {string} word @returns {Expected} */
const answered = (id, of, word) => ({ id, of, state: "completed", word });

/**
 * Each group of turns ends as it should, waited on together and read back
 * one by one. @param {ReadonlyArray<Readonly<[string, ReadonlyArray<Expected>]>>} groups
 */
const settled = (groups) => {
  groups.forEach(([what, turns]) => {
    waited(turns, what);
  });
  groups.forEach(([, turns]) => {
    shownTurns(turns);
  });
};

/**
 * The queued turn and a new message each to the second and third
 * Sessions, each answering its own word.
 * @param {ReadonlyArray<Started>} three @param {string} queued @returns {ReadonlyArray<Expected>}
 */
const answeredTurns = (three, queued) => {
  const [first, ...others] = /** @type {[Started, Started, Started]} */ (three);
  return [
    answered(queued, first, `${first.word}-queued`),
    ...others.map((of) =>
      answered(
        send(of.session, `Reply with ${of.word}-sent.`),
        of,
        `${of.word}-sent`,
      ),
    ),
  ];
};

verify(import.meta.url, () => {
  const three = startThree();
  workingTogether(three);
  const queued = queueAndInterrupt(three);
  settled([
    [
      "the held turns",
      three.map((of) => ({ id: of.held, of, state: "interrupted", word: "" })),
    ],
    ["the answered turns", answeredTurns(three, queued)],
  ]);
  const second = /** @type {Started} */ (three[1]);
  settled([
    [
      "the resumed turn",
      [answered(archiveAndResume(second), second, `${second.word}-resumed`)],
    ],
  ]);
});
