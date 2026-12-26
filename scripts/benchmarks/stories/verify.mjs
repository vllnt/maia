import console from "node:console";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { runCommand } from "../../lib/process.mjs";
import { wholeHistory } from "../runs/history-pages.mjs";

/**
 * The shared half of a story verifier. A verifier reads the Node's records
 * through the CLI under test (`MAIA_BENCH_CLI`, `maia` by default) with
 * `--json`, never an agent's own claim. It prints one JSON line and exits 0
 * for a pass, 1 for a failure and 3 for `unsupported`: the outcome cannot be
 * judged yet because the runner reports no fixture (`MAIA_BENCH_FIXTURE`, a
 * folder holding a `check.mjs`) or a fault of the story did not fire
 * (`MAIA_BENCH_FAULTS`, comma-separated).
 *
 * @typedef {Readonly<{ activity?: string; connectionId: string; eventType: string; executor?: { connectionId: string; kind?: string }; id: string; latestTurnState?: string; node?: string; parentSessionId?: string; projectId?: string; commandId?: string; kind?: string; secretName?: string; payload?: { reason?: string; state?: string; turnId?: string }; sessionCursor?: string; state: string }>} Row a row of any list the CLI prints
 * @typedef {Readonly<{ input?: { text: string }; responseText?: string; tokenUsage?: { totalTokens: number } }>} Turn
 * @typedef {Readonly<{ outcome: string; triggerKind: string; turnState?: string }>} Fire
 * @typedef {Readonly<{ role: string; text: string }>} Message one message of a Session's transcript
 * @typedef {Readonly<{ activeTurn?: unknown; fires: ReadonlyArray<Fire>; items: ReadonlyArray<Row>; lifecycle: string; messages: ReadonlyArray<Message>; name: string; nextCursor?: string; nodes?: ReadonlyArray<{ reachability: string }>; nextSessionCursor?: string; ok: boolean; queue: ReadonlyArray<unknown>; turn: Turn; version: string }>} Reply every field a verifier reads, whichever command gave it
 * @typedef {Readonly<{ error?: { code: string; message: string }; ok: boolean; result: Reply & { command: string; result?: Reply } }>} Body
 * @typedef {Readonly<{ actorId?: string; method: string; receiptId: string; state: string; target: Readonly<{ id: string; type: string }> }>} Receipt one receipt as `receipt list` or `receipt show` prints it
 */

export const CODES = { fail: 1, pass: 0, unsupported: 3 };
const UNHEALTHY = new Set([
  "failed",
  "interrupted",
  "recovering",
  "stopped",
  "stopping",
]);

/** Reads a variable by name, so the root task needs no environment entry. @param {string} name */
export const environment = (name) => process.env[name];

/** A verifier's verdict other than a pass, with its reason. */
export class Outcome extends Error {
  /** @param {"fail" | "unsupported"} result @param {string} reason */
  constructor(result, reason) {
    super(reason);
    this.result = result;
  }
}

/** @type {(reason: string) => never} */
export const fail = (reason) => {
  throw new Outcome("fail", reason);
};

/** @type {(reason: string) => never} */
export const unsupported = (reason) => {
  throw new Outcome("unsupported", reason);
};

/** @type {(condition: unknown, reason: string) => asserts condition} */
export const expect = (condition, reason) => {
  if (!condition) fail(reason);
};

/**
 * One `--json` call, with `input` on its standard input. A failed call's
 * body is its error output, or its output when it printed no error output,
 * as a batch `session create` does. Without a body the CLI is missing or
 * gave no JSON. Both streams come back as printed.
 * @typedef {{ body?: Body; missing: boolean; status?: number; stderr: string; stdout: string }} Ran
 * @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Ran}
 */
export const run = (arguments_, input = "") => {
  let ran;
  try {
    ran = runCommand({
      arguments: ["--json", ...arguments_],
      command: environment("MAIA_BENCH_CLI") ?? "maia",
      cwd: process.cwd(),
      input,
      timeoutMilliseconds: 120_000,
    });
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    return { missing: code === "ENOENT", stderr: "", stdout: "" };
  }
  const { status, stderr, stdout } = ran;
  const text = status === 0 || stderr.trim() === "" ? stdout : stderr;
  try {
    return {
      body: /** @type {Body} */ (JSON.parse(text)),
      missing: false,
      status,
      stderr,
      stdout,
    };
  } catch {
    return { missing: false, status, stderr, stdout };
  }
};

/**
 * The value of a call's body that must succeed. @param {string} name
 * @param {Ran} outcome
 */
export const valueOf = (name, { body, missing, status }) => {
  expect(!missing, `${name} is not installed`);
  expect(status === 0 && body?.ok === true, `${name} did not answer`);
  return body.result.result ?? body.result;
};

/** The value of a call that must succeed. @param {ReadonlyArray<string>} arguments_ */
export const read = (...arguments_) =>
  valueOf(`maia ${arguments_.join(" ")}`, run(arguments_));

/** Every Session, and each Node when remote Nodes answer. */
export const listing = () => read("session", "list", "--all", "--limit", "100");

export const sessions = () => listing().items;

/** @param {Row} session */
export const isDone = (session) =>
  session.latestTurnState === "completed" && session.activity === "idle";

/** At least `count` Sessions finished a turn, and none waits for a person. @param {number} count */
export const doneSessions = (count) => {
  const all = sessions();
  const done = all.filter(isDone);
  expect(
    done.length >= count,
    `${String(done.length)} of ${String(count)} sessions done`,
  );
  expect(
    all.every(({ activity }) => activity !== "waiting_approval"),
    "a session waits for a person",
  );
  return done;
};

export const ready = () => {
  expect(read("status").lifecycle === "ready", "the Node is not ready");
};

/** A Session's newest turn, with its text when `content` is true. @param {Row} session @param {boolean} [content] */
export const latestTurn = ({ id }, content = false) =>
  read(
    "session",
    "turn",
    "show",
    "--session",
    id,
    "--latest",
    ...(content ? ["--include-content"] : []),
  ).turn;

/** The count of a Session's first 32 events with a type. @param {Row} session @param {string} type */
export const eventCount = ({ id }, type) =>
  read(
    "session",
    "events",
    "list",
    "--session",
    id,
    "--limit",
    "32",
  ).items.filter((event) => event.eventType === type).length;

const EVENT_PAGE = 32;
const MAX_EVENT_PAGES = 64;

/**
 * The events of Session `id` from `after` on, page by page.
 * @param {string} id @param {string | undefined} after @param {number} page
 * @returns {ReadonlyArray<Row>}
 */
const eventsFrom = (id, after, page) => {
  if (page >= MAX_EVENT_PAGES)
    fail(`${id} has more events than the verifier reads`);
  const result = read(
    "session",
    "events",
    "list",
    "--session",
    id,
    "--limit",
    String(EVENT_PAGE),
    ...(after === undefined ? [] : ["--after", after]),
  );
  return result.nextSessionCursor === undefined ||
    result.items.length < EVENT_PAGE
    ? result.items
    : [...result.items, ...eventsFrom(id, result.nextSessionCursor, page + 1)];
};

/** Every event of a Session. @param {Row} session */
export const allEvents = ({ id }) => eventsFrom(id, undefined, 0);

/**
 * No turn of the Session ended cut: a turn that a stop or an agent's exit cut
 * either continued as itself or failed with an unknown outcome. A person who
 * cancels a queued turn leaves it rejected, which a settled Node may hold.
 * @param {Row} session
 */
const noCutTurn = (session) => {
  const cut = allEvents(session).filter(
    (event) =>
      event.eventType === "turn.failed" &&
      event.payload?.state === "outcome-unknown",
  );
  expect(
    cut.length === 0,
    `${session.id} has ${String(cut.length)} turn(s) cut and never resumed`,
  );
};

/** Every run of every Routine. */
export const fires = () =>
  read("routine", "list").items.flatMap(
    (routine) => read("routine", "show", routine.id).fires,
  );

const RECEIPT_PAGE = 32;

/**
 * Every receipt the Node holds, on one page of the most `receipt list`
 * returns; a Node that holds more fails the check.
 * @returns {ReadonlyArray<Receipt>}
 */
export const allReceipts = () => {
  const { items, nextCursor } = read(
    "receipt",
    "list",
    "--limit",
    String(RECEIPT_PAGE),
  );
  expect(
    nextCursor === undefined,
    "the Node holds more receipts than the verifier reads",
  );
  return /** @type {ReadonlyArray<Receipt>} */ (/** @type {unknown} */ (items));
};

/** The count of receipts the Node holds for a method. @param {string} method */
export const receipts = (method) =>
  read("receipt", "list", "--method", method, "--limit", "32").items.length;

/** The ids of the enabled agent accounts. */
export const accounts = () =>
  read("connection", "list")
    .items.filter((item) => item.state === "enabled")
    .map((item) => item.connectionId);

/**
 * The account holds an active grant scoped to the Project: the grant
 * `maia setup` adds when it registers a repository. `--project` lists the
 * Project's own grants alone, so a grant to the whole Workspace or to
 * another Project neither counts nor shows.
 * @param {unknown} connection @param {string} projectId
 */
export const activeGrant = (connection, projectId) =>
  /** @type {ReadonlyArray<{ connectionId?: unknown; scope?: { id?: unknown; kind?: unknown }; state?: unknown }>} */ (
    read("connection", "grant", "list", "--project", projectId).items
  ).some(
    ({ connectionId, scope, state }) =>
      connectionId === connection &&
      scope?.kind === "project" &&
      scope.id === projectId &&
      state === "active",
  );

/**
 * The Node's one `codex-cli` account, enabled with a system-default
 * config root and the file's Session slots, which are not the default.
 * @param {Readonly<{ defaultSlots: unknown; slots: unknown }>} setup
 */
const setupAccount = ({ defaultSlots, slots }) => {
  expect(
    typeof slots === "number" &&
      typeof defaultSlots === "number" &&
      slots !== defaultSlots,
    "the setup file asks for the default Session slots, so it proves nothing",
  );
  /** @type {ReadonlyArray<{ configRoot?: { kind?: unknown }; connectionId?: unknown; executor?: unknown; maxConcurrentSessions?: unknown; state?: unknown }>} */
  const listed = /** @type {never} */ (read("connection", "list").items);
  const accounts = listed.filter(({ executor }) => executor === "codex-cli");
  expect(accounts.length === 1, "the Node holds no single codex-cli account");
  const [account] = accounts;
  expect(
    account?.state === "enabled" &&
      account.configRoot?.kind === "system-default",
    `the codex-cli account is ${String(account?.state)} with a ${String(account?.configRoot?.kind)} config root, not an enabled system default`,
  );
  expect(
    account.maxConcurrentSessions === slots,
    `the codex-cli account has ${String(account.maxConcurrentSessions)} Session slots, not the file's ${String(slots)}`,
  );
  return account;
};

/**
 * A file's setup holds on the Node (the setup.config stories): its
 * account (`setupAccount`); the plan's Project, by name; the account's
 * active grant to it; and one account creation and one Project
 * registration among the receipts. Resolves with the account's and the
 * Project's IDs.
 * @param {Readonly<{ defaultSlots: unknown; project: unknown; slots: unknown }>} setup
 */
export const setupHeld = ({ defaultSlots, project, slots }) => {
  expect(
    typeof project === "string" && project !== "",
    "the run recorded no Project name of the plan",
  );
  const { connectionId } = setupAccount({ defaultSlots, slots });
  /** @type {ReadonlyArray<{ id?: unknown; name?: unknown }>} */
  const projects = /** @type {never} */ (read("project", "list").items);
  const registered = projects.find(({ name }) => name === project);
  expect(
    typeof registered?.id === "string" && registered.id !== "",
    `the plan's Project ${project} is not registered`,
  );
  expect(
    typeof connectionId === "string" && connectionId !== "",
    "the codex-cli account has no connection ID",
  );
  expect(
    activeGrant(connectionId, registered.id),
    `the codex-cli account holds no active grant to the Project ${project}`,
  );
  expect(
    receipts("connection.create") === 1 && receipts("project.register") === 1,
    "the Node holds no single account and Project creation",
  );
  return { connectionId, projectId: registered.id };
};

/** After a fault: the Node answers, every Session is healthy and finished, no turn waits and no stop cut one for good. */
export const settledNode = () => {
  ready();
  const all = sessions();
  expect(all.length > 0, "no session survived");
  all.forEach((session) => {
    const { activeTurn, queue } = read("session", "turn", "queue", session.id);
    expect(!UNHEALTHY.has(session.state), `${session.id} is ${session.state}`);
    expect(isDone(session), `${session.id} did not finish its turn`);
    expect(
      queue.length === 0 && activeTurn === undefined,
      `${session.id} has a turn waiting`,
    );
    noCutTurn(session);
  });
};

/** The runner's fixture must pass its own acceptance check. */
export const fixture = () => {
  const folder = environment("MAIA_BENCH_FIXTURE");
  if (folder === undefined) unsupported("the runner reports no fixture");
  const { status } = runCommand({
    arguments: [join(folder, "check.mjs")],
    command: process.execPath,
    cwd: folder,
    timeoutMilliseconds: 300_000,
  });
  expect(status === 0, "the fixture check fails");
};

/**
 * Runs a verifier's checks, prints one JSON line and sets the exit code.
 * @param {string} url the verifier's `import.meta.url`; its name is the story id
 * @param {() => void} checks
 */
export const verify = (url, checks) => {
  const file = fileURLToPath(url);
  const id = basename(file, ".mjs");
  const { faults = [] } = /** @type {{ faults?: ReadonlyArray<string> }} */ (
    parse(readFileSync(join(dirname(file), "..", `${id}.yaml`), "utf8"))
  );
  const fired = new Set((environment("MAIA_BENCH_FAULTS") ?? "").split(","));
  /** @type {{ reason?: string; result: "fail" | "pass" | "unsupported" }} */
  let outcome = { result: "pass" };
  try {
    faults.forEach((fault) => {
      if (!fired.has(fault)) unsupported(`the ${fault} fault did not fire`);
    });
    checks();
  } catch (error) {
    outcome = {
      reason: error instanceof Error ? error.message : String(error),
      result: error instanceof Outcome ? error.result : "fail",
    };
  }
  console.info(JSON.stringify({ ...outcome, story: id }));
  process.exitCode = CODES[outcome.result];
};

/**
 * What the source Node held right before its snapshot, when the runner
 * recorded it (`MAIA_BENCH_EXPECTED`, a JSON file): each Session's first
 * events, the turn it finished with its input and answer, and the turn it
 * was still working on.
 * @typedef {Readonly<{ eventType: string; sessionCursor: string; turnId: string }>} Recorded
 * @typedef {Readonly<{ events: ReadonlyArray<Recorded>; id: string; turn: { answer: string; id: string; input: string }; working: string }>} Source
 */

/** @returns {ReadonlyArray<Source>} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported(
      "no record of the source Node names what the restore must hold",
    );
  /** @type {{ sessions?: ReadonlyArray<Source> }} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  const sessions = record.sessions ?? [];
  expect(sessions.length > 0, "the source Node's record holds no Session");
  sessions.forEach(completeSource);
  return sessions;
};

/** A non-empty text. @param {unknown} value */
const filled = (value) => typeof value === "string" && value !== "";

/**
 * A recorded Session that can judge the restore: its events, its working
 * turn and the turn it finished, each present, so a partial record never
 * passes by comparing nothing.
 * @param {Source} source
 */
const completeSource = ({ events, id, turn, working }) => {
  expect(
    Array.isArray(events) && events.length > 0,
    `the source Node's record holds no events for ${id}`,
  );
  expect(
    filled(working),
    `the source Node's record names no working turn for ${id}`,
  );
  expect(
    filled(turn?.id) && filled(turn?.input) && filled(turn?.answer),
    `the source Node's record holds no finished turn for ${id}`,
  );
};

/**
 * The restored Node returns the source Node's events for one Session in the
 * same order, the turn that was working during the snapshot among them.
 * @param {Row} session @param {Source} source
 */
const sameEvents = (session, { events, id, working }) => {
  const restored = allEvents(session);
  events.forEach((event, index) => {
    const found = restored[index];
    const turnId = found?.payload?.turnId ?? "";
    expect(
      found?.eventType === event.eventType &&
        found.sessionCursor === event.sessionCursor &&
        turnId === event.turnId,
      `${id} event ${event.sessionCursor} is ${found?.eventType ?? "missing"} ${turnId}, not ${event.eventType} ${event.turnId} as on the source Node`,
    );
  });
  expect(
    restored.some(({ payload }) => payload?.turnId === working),
    `${id} lost the turn ${working} that was working during the snapshot`,
  );
};

/**
 * The restored Node returns the source Node's finished turn for one
 * Session, its input and answer, in the turn record and the transcript.
 * @param {Source} source
 */
const sameTurn = ({ id, turn }) => {
  const shown = read("session", "turn", "show", turn.id, "--include-content");
  expect(
    shown.turn.input?.text === turn.input &&
      shown.turn.responseText === turn.answer,
    `${id} turn ${turn.id} does not hold the source Node's input and answer`,
  );
  const { messages } = read("session", "history", "read", id);
  expect(
    messages.some(({ role, text }) => role === "user" && text === turn.input) &&
      messages.some(
        ({ role, text }) => role === "assistant" && text === turn.answer,
      ),
    `${id} transcript does not hold the source Node's message and answer`,
  );
};

/**
 * The checks of a Node that restored a snapshot, once a person approved its
 * agent there: every Session it holds kept a finished turn, its events read
 * back, and its transcript reads back with the agent's answer, as the
 * backup and restore page promises. When the runner recorded the source
 * Node, each recorded Session must also return what the source held.
 */
export const restoredNode = () => {
  const restored = sessions();
  expect(restored.length > 0, "no session survived the restore");
  restored.forEach((session) => {
    expect(
      allEvents(session).some(
        ({ eventType }) => eventType === "turn.completed",
      ),
      `${session.id} lost its turn.completed event`,
    );
    const { messages } = read("session", "history", "read", session.id);
    expect(
      messages.some(({ role, text }) => role === "assistant" && text !== ""),
      `${session.id} has no answer in its transcript`,
    );
  });
  recorded().forEach((source) => {
    const session = restored.find(({ id }) => id === source.id);
    expect(session, `${source.id} from the source Node is missing`);
    sameEvents(session, source);
    sameTurn(source);
  });
};

/**
 * One restart run as the runner recorded it right before the stop: what the
 * Node held (each Project, each Session and two transcripts), the cut turn
 * with its input, and the message queued behind it.
 * @typedef {Readonly<{ role: unknown; text: unknown }>} Said
 * @typedef {Readonly<{ histories: Readonly<Record<string, ReadonlyArray<Said>>>; projects: ReadonlyArray<Readonly<{ id: unknown; name: unknown }>>; sessions: ReadonlyArray<unknown> }>} Held
 * @typedef {Readonly<{ before: Held; cut: unknown; queued: unknown; session: unknown; working: unknown }>} RestartRun
 * @typedef {Readonly<{ role: string; text: string; turnId?: string }>} Spoken
 */

/** The note a resumed turn starts with (getting-started/inbox.mdx). */
const RESUMED = "Maia Node restarted, turn resumed";

/**
 * The runs the runner recorded (`MAIA_BENCH_EXPECTED`); without a record
 * the story cannot judge, so it answers unsupported.
 * @template Run @param {string} what the subject of the record, for the unsupported answer
 * @param {string} event what each run recorded, for an empty record
 * @returns {ReadonlyArray<Run>}
 */
const recordedRuns = (what, event) => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported(`no record of the run names ${what}`);
  /** @type {{ runs?: ReadonlyArray<Run> }} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  const runs = record.runs ?? [];
  expect(runs.length > 0, `the run recorded no ${event}`);
  return runs;
};

/** A Session's whole transcript (`wholeHistory`), with each message's turn. @param {string} id @returns {ReadonlyArray<Spoken>} */
const spoken = (id) =>
  /** @type {ReadonlyArray<Spoken>} */ (
    wholeHistory(id, (arguments_) => read(...arguments_))
  );

/**
 * Each recorded Project is still there, with its name.
 * @param {Held["projects"]} projects @param {string} after when, for the failure
 */
const keptProjects = (projects, after) => {
  const now = /** @type {ReadonlyArray<{ id?: unknown; name?: unknown }>} */ (
    read("project", "list").items
  );
  projects.forEach(({ id, name }) => {
    expect(
      filled(id) &&
        filled(name) &&
        now.some((project) => project.id === id && project.name === name),
      `the Project ${String(id)} (${String(name)}) is gone or renamed ${after}`,
    );
  });
};

/**
 * Each recorded Session is still listed, and its transcript starts with
 * the recorded messages, unchanged and in order. A record without a
 * Session's transcript cannot prove the Node kept it, so it fails.
 * @param {Held} before @param {string} after when, for the failure
 */
const keptSessions = ({ histories, sessions: held }, after) => {
  const listed = new Set(sessions().map(({ id }) => id));
  held.forEach((id) => {
    expect(
      listed.has(/** @type {string} */ (id)),
      `the Session ${String(id)} is gone ${after}`,
    );
    const said = histories[/** @type {string} */ (id)] ?? [];
    expect(said.length > 0, `the run recorded no transcript of ${String(id)}`);
    const messages = spoken(/** @type {string} */ (id));
    said.forEach(({ role, text }, index) => {
      expect(
        messages[index]?.role === role && messages[index]?.text === text,
        `${String(id)} lost or changed its message ${String(index)} ${after}`,
      );
    });
  });
};

/**
 * Everything the Node held before the stop is still there: each Project
 * with its name (`keptProjects`), and each Session with its transcript
 * (`keptSessions`).
 * @param {Held} before @param {string} [after] when, for the failure
 */
const keptWhatItHeld = (before, after = "after the restart") => {
  expect(
    before.projects.length > 0 && before.sessions.length > 0,
    "the run recorded no Project or Session",
  );
  keptProjects(before.projects, after);
  keptSessions(before, after);
};

/** The positions of a turn's answers, each with text, in a transcript. @param {ReadonlyArray<Spoken>} messages @param {unknown} turnId */
const answersOf = (messages, turnId) =>
  messages.flatMap(({ role, text, turnId: turn }, position) =>
    role === "assistant" && turn === turnId && text.trim() !== ""
      ? [position]
      : [],
  );

/**
 * The turn completed with its own input.
 * @param {string} id @param {Readonly<{ cut: unknown; what?: string; working: string }>} turn `what` names it in the failure
 */
const completedAsItself = (id, { cut, what = "the cut turn", working }) => {
  const shown = read("session", "turn", "show", working, "--include-content");
  const turn = /** @type {{ input?: { text?: unknown }; state?: unknown }} */ (
    shown.turn
  );
  expect(
    turn.state === "completed" && turn.input?.text === cut,
    `${id}: ${what} ${working} did not complete as itself`,
  );
};

/**
 * The cut turn went on as itself: its ID holds one resume note, after the
 * recorded transcript; the turn completed with its own input
 * (`completedAsItself`) and one answer, after the note; and no other turn
 * redid that input. Positions count messages in the transcript. Returns
 * the answer's position.
 * @param {ReadonlyArray<Spoken>} messages @param {Readonly<{ cut: unknown; id: string; recorded: number; working: string }>} run
 */
const cutResumed = (messages, { cut, id, recorded, working }) => {
  const notes = messages.flatMap(({ role, text, turnId }, position) =>
    role === "user" && turnId === working && text.startsWith(RESUMED)
      ? [position]
      : [],
  );
  const [note = -1] = notes;
  expect(
    notes.length === 1 && note >= recorded,
    `${id}: the cut turn ${working} holds ${String(notes.length)} resume note(s), not one after the recorded transcript`,
  );
  completedAsItself(id, { cut, working });
  const answers = answersOf(messages, working);
  const [answer = -1] = answers;
  expect(
    answers.length === 1 && answer > note,
    `${id}: the cut turn ${working} answered ${String(answers.length)} time(s), not once after its resume note`,
  );
  expect(
    messages.filter(({ role, text }) => role === "user" && text === cut)
      .length === 1,
    `${id}: the cut turn's input was sent again as a new turn`,
  );
  return answer;
};

/**
 * The cut turn went on as itself (`cutResumed`), and the queued message
 * then came once, after the cut turn's answer, in a turn that answered it
 * once, after it: a turn of its own, since the cut turn's one answer came
 * before it.
 * @param {RestartRun} run
 */
const resumedAsItself = ({ before, cut, queued, session, working }) => {
  expect(
    [cut, queued, session, working].every(filled),
    "the run recorded no cut turn and queued message",
  );
  const id = /** @type {string} */ (session);
  const messages = spoken(id);
  const recorded = before.histories[id]?.length ?? Infinity;
  const cutAnswer = cutResumed(messages, {
    cut,
    id,
    recorded,
    working: /** @type {string} */ (working),
  });
  const asked = messages.flatMap(({ role, text }, position) =>
    role === "user" && text === queued ? [position] : [],
  );
  const [question = -1] = asked;
  const { turnId } = messages[question] ?? {};
  const answers = filled(turnId) ? answersOf(messages, turnId) : [];
  expect(
    asked.length === 1 &&
      question > cutAnswer &&
      answers.length === 1 &&
      (answers[0] ?? -1) > question,
    `${id}: the queued message was not answered once, after the cut turn`,
  );
};

/**
 * The checks of a Node that came back from a stop in the middle of a turn,
 * after `settledNode`: for each recorded run, it kept what it held
 * (`keptWhatItHeld`) and resumed the cut turn as itself (`resumedAsItself`).
 * Without the runner's record the story cannot judge, so it answers
 * unsupported.
 */
export const restarted = () => {
  /** @type {ReadonlyArray<RestartRun>} */ (
    recordedRuns("what the Node held before it stopped", "stop")
  ).forEach((run) => {
    keptWhatItHeld(run.before);
    resumedAsItself(run);
  });
};

/**
 * One run of a client that left in the middle of its turn, as the runner
 * recorded it: what the Node held before the send, the turn and its input,
 * how the client ended and the turn's state right after, the state a
 * read saw once the turn ended with no client attached, the Node's PID,
 * and what a later client read then.
 * @typedef {Readonly<{ code: unknown; signal: unknown; state: unknown }>} Gone how the client ended, and its turn's state right after
 * @typedef {Readonly<{ answer: unknown; state: unknown }>} Later what `session turn wait` and `session turn show` told a later client
 * @typedef {Readonly<{ alone: unknown; before: Held; client: Gone; input: unknown; later: Later; nodePid: unknown; session: unknown; turn: unknown }>} ClientRun
 */

/**
 * A run's part of a Session's transcript: the messages after the
 * `recorded` ones, up to the first of a later run's turn in that Session;
 * without a recorded transcript, nothing.
 * @param {string} id @param {number | undefined} recorded @param {ReadonlyArray<unknown>} laterTurns
 */
const runTurn = (id, recorded, laterTurns) => {
  const after = spoken(id).slice(recorded ?? Infinity);
  const end = after.findIndex(({ turnId }) => laterTurns.includes(turnId));
  return end === -1 ? after : after.slice(0, end);
};

/**
 * A run's part of the transcript holds its turn alone: its input first,
 * no other message from the person, and one message from the agent,
 * last, with text. Resolves with that answer.
 * @param {string} id @param {ReadonlyArray<Spoken>} tail @param {Readonly<{ input: unknown; working: string }>} turn
 */
const heldAlone = (id, tail, { input, working }) => {
  const [asked] = tail;
  const [answered] = answersOf(tail, working);
  const by = (/** @type {string} */ role) =>
    tail.filter((message) => message.role === role).length;
  expect(
    asked?.role === "user" &&
      asked.text === input &&
      tail.every(({ turnId }) => turnId === working) &&
      by("user") === 1 &&
      by("assistant") === 1 &&
      answered === tail.length - 1,
    `${id}: after the recorded transcript the history holds ${String(tail.length)} message(s), not the turn ${working} alone, from its input to one answer`,
  );
  return tail.at(-1);
};

/**
 * The turn finished with no client attached, as itself: the Node that
 * ran it still runs; a read with no client attached saw the turn
 * completed; the turn completed with its own input (`completedAsItself`);
 * after the recorded transcript, up to the first message of a later run's
 * turn, the history holds that turn alone (`heldAlone`); and the later
 * client read it completed, with that answer.
 * @param {ClientRun} run @param {ReadonlyArray<unknown>} laterTurns the turns of the later runs in its Session
 */
const finishedAlone = (
  { alone, before, input, later, nodePid, session, turn },
  laterTurns,
) => {
  const id = /** @type {string} */ (session);
  const working = /** @type {string} */ (turn);
  const { pid } = /** @type {{ pid?: unknown }} */ (read("status"));
  expect(
    typeof nodePid === "number" && pid === nodePid,
    `${id}: the Node runs as ${String(pid)}, not ${String(nodePid)}, which ran the turn`,
  );
  expect(
    alone === "completed",
    `${id}: with no client attached the turn ${working} ended ${String(alone)}, not completed`,
  );
  completedAsItself(id, { cut: input, what: "the turn", working });
  const tail = runTurn(id, before.histories[id]?.length, laterTurns);
  const answer = heldAlone(id, tail, { input, working });
  expect(
    later.state === "completed" && later.answer === answer?.text,
    `${id}: a later client read the turn ${String(later.state)}, not completed with its answer`,
  );
};

/**
 * The checks of a Node whose client left in the middle of a turn, after
 * `settledNode`: for each recorded run, the client ended by SIGINT while
 * its turn still ran; the Node kept what it held (`keptWhatItHeld`) and
 * finished the turn alone (`finishedAlone`). Without the runner's record
 * the story cannot judge, so it answers unsupported.
 */
export const clientLeft = () => {
  /** @type {ReadonlyArray<ClientRun>} */ (
    recordedRuns("the turn a client left", "client that left")
  ).forEach((run, index, runs) => {
    expect(
      [run.input, run.session, run.turn].every(filled),
      "the run recorded no turn and its input",
    );
    expect(
      run.client.signal === "SIGINT" && run.client.state === "running",
      `${String(run.session)}: the client ended by ${String(run.client.signal ?? run.client.code)} with its turn ${String(run.client.state)}, not by SIGINT while it ran`,
    );
    keptWhatItHeld(run.before, "after the client left");
    finishedAlone(
      run,
      runs
        .slice(index + 1)
        .filter((later) => later.session === run.session)
        .map(({ turn }) => turn),
    );
  });
};
