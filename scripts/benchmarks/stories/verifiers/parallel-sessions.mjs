import { environment, expect, read, run, verify } from "../verify.mjs";

/**
 * Three Sessions at once on the set-up Project, through the public CLI and
 * the stand-in agent, which answers "Heard: <the message>" and keeps a
 * "Hold:" turn running until an interrupt ends it.
 *
 * 1. Two Sessions start, each with its own word. On an account with the
 *    default cap of 2, the Node refuses a third `saturated`, naming `maia
 *    connection capacity set`, which the person then runs to give the
 *    account 3; the third Session starts.
 * 2. `session turn wait` on the three first turns returns them completed,
 *    and each answer names its own Session's word and no other.
 * 3. On the first Session, a held turn runs, a second message queues
 *    behind it, and the person interrupts the held turn.
 * 4. The person archives the second Session, which then refuses a
 *    message with `session_archived`; `session unarchive` brings it back stopped and
 *    `session resume` runs it, so it takes a new message.
 * 5. The third Session takes a new message, and `session turn wait` on the
 *    held, queued and new turns returns each one's final state: the held
 *    turn interrupted, every other turn completed with its own word, as
 *    `session turn show` reads each one back.
 *
 * @typedef {Readonly<{ session: string; turn: string; word: string }>} Started a Session, its first turn and its word
 * @typedef {Readonly<{ id: string; state: string }>} Waited one turn as `session turn wait` returns it
 * @typedef {Readonly<{ responseText?: string; sessionId: string; state: string }>} Turn one turn as `session turn show` reads it back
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

/** `session create` with its word's message. @param {string} word */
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
    `Reply with ${word}.`,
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
  return { session: item.sessionId, turn: item.turnId, word };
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
  return /** @type {Connection} */ (found);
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

/** Two Sessions, then the third past the account's cap. @returns {ReadonlyArray<Started>} */
const startThree = () => {
  const two = WORDS.slice(0, 2).map((word) => started(word));
  const account = accountOf(two[0]?.session ?? "");
  if (account.maxConcurrentSessions === DEFAULT_CAP) raisedPastDefault(account);
  return [...two, started(WORDS[2] ?? "")];
};

/**
 * `session turn wait` on `turns` returns every one of them, each in the
 * state `expected` names.
 * @param {ReadonlyArray<string>} turns @param {ReadonlyArray<string>} expected @param {string} what
 */
const waited = (turns, expected, what) => {
  /** @type {{ satisfied: boolean; turns: ReadonlyArray<Waited> }} */
  const result = reply(["session", "turn", "wait", ...turns, ...WAIT]);
  const states = turns.map(
    (id) => result.turns.find((turn) => turn.id === id)?.state ?? "missing",
  );
  expect(
    result.satisfied && states.join(",") === expected.join(","),
    `${what}: the wait returned ${states.join(", ")}, not ${expected.join(", ")}`,
  );
};

/**
 * The turn as `session turn show` reads it back: in `state`, of `session`,
 * and, when completed, answering with its own word and no other.
 * @param {string} id @param {Readonly<{ session: string; state: string; word: string }>} expected
 */
const shownTurn = (id, { session, state, word }) => {
  /** @type {{ turn: Turn }} */
  const { turn } = reply(["session", "turn", "show", id, "--include-content"]);
  const answer = turn.responseText ?? "";
  const others = WORDS.filter(
    (other) => other !== word && answer.includes(other),
  );
  expect(
    turn.sessionId === session && turn.state === state,
    `${id} is ${turn.state} in ${turn.sessionId}, not ${state} in ${session}`,
  );
  expect(
    state !== "completed" || (answer.includes(word) && others.length === 0),
    `the ${word} Session's turn ${id} answered "${answer}"`,
  );
};

/**
 * On `first`, a held turn runs, a message queues behind it, and the person
 * interrupts the held turn. @param {Started} first
 */
const queueAndInterrupt = ({ session, word }) => {
  const held = send(session, `Hold: ${word} keeps working.`);
  reply(["session", "wait", session, "--activity", "working", ...WAIT]);
  const queued = send(session, `Reply with ${word} after the interrupt.`, [
    "--queue",
  ]);
  /** @type {{ activeTurn?: { id: string }; queue: ReadonlyArray<{ id: string }> }} */
  const line = reply(["session", "turn", "queue", session]);
  expect(
    line.activeTurn?.id === held && line.queue.some(({ id }) => id === queued),
    `the ${word} Session does not run ${held} with ${queued} queued behind it`,
  );
  reply([
    "session",
    "turn",
    "interrupt",
    held,
    "--expected-session-revision",
    revisionOf(session),
  ]);
  return { held, queued };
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
    `Reply with ${word} while archived.`,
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
  return send(session, `Reply with ${word} again.`);
};

/**
 * The three first turns complete, each answering its own word.
 * @param {ReadonlyArray<Started>} three
 */
const firstTurns = (three) => {
  waited(
    three.map(({ turn }) => turn),
    ["completed", "completed", "completed"],
    "the first turns",
  );
  three.forEach(({ session, turn, word }) => {
    shownTurn(turn, { session, state: "completed", word });
  });
};

/**
 * The held, queued and new turns each end in their own state.
 * @param {ReadonlyArray<Readonly<{ id: string; of: Started; state: string }>>} later
 */
const laterTurns = (later) => {
  waited(
    later.map(({ id }) => id),
    later.map(({ state }) => state),
    "the later turns",
  );
  later.forEach(({ id, of: { session, word }, state }) => {
    shownTurn(id, { session, state, word });
  });
};

verify(import.meta.url, () => {
  const three = startThree();
  firstTurns(three);
  const [first, second, third] = /** @type {[Started, Started, Started]} */ (
    three
  );
  const { held, queued } = queueAndInterrupt(first);
  laterTurns([
    { id: held, of: first, state: "interrupted" },
    { id: queued, of: first, state: "completed" },
    { id: archiveAndResume(second), of: second, state: "completed" },
    {
      id: send(third.session, `Reply with ${third.word} again.`),
      of: third,
      state: "completed",
    },
  ]);
});
