import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the two
 * coding Sessions, what each `maia --json session setup apply` printed,
 * scrubbed (the first Session's preview and its piped confirm, the second's
 * preview and its `--yes`), and how each resume ended: "answered" or the
 * words of its refusal. The verifier checks each preview shows the setup,
 * dev and teardown scripts unconfirmed under a digest, the second's other
 * than the first's; each confirm exited 0 with a succeeded receipt for its
 * own Session and digest, under a command and receipt ID of its own; each
 * Session answered; and, reading the Node,
 * that the piped confirm's receipt names its preview's command, and that
 * the public event read holds one succeeded setup outcome for each
 * Session under the digest confirmed for it, `session show` holds each
 * setup succeeded, and `receipt show` of each confirm's command holds the
 * receipt the confirm printed and the confirm's Session and digest.
 * @typedef {Readonly<{ code?: unknown; stderr?: unknown; stdout?: unknown }>} Printed
 * @typedef {Readonly<Record<string, unknown>>} Fields
 * @typedef {Readonly<{ command?: unknown; files?: unknown }>} Script
 * @typedef {Fields & Readonly<{ approved?: unknown; delivery?: unknown; dev?: Script; method?: unknown; receipt?: Fields & Readonly<{ target?: Fields }>; sessionId?: unknown; setup?: Script; setupDigest?: unknown; teardown?: Script }>} Reading
 * @typedef {Readonly<{ a?: unknown; b?: unknown; confirmedA?: Printed; confirmedB?: Printed; previewA?: Printed; previewB?: Printed; resumedA?: unknown; resumedB?: unknown }>} Run
 * @typedef {Readonly<{ kind?: unknown; payload?: Fields }>} Outcome one event of the public read
 * @typedef {Readonly<{ id: string; what: string }>} Coder a coding Session and how a failure names it
 */

const PREVIEW = "session.setup.preview";
const CONFIRM = "session.setup.confirm";
/** A script digest (`sha256HexEffectSchema` of the protocol's `session/effect-schema.ts`). */
const DIGEST = /^[a-f0-9]{64}$/u;
/** The script file each command of the Project names, as the runner commits it. */
const SCRIPTS = /** @type {const} */ ([
  ["setup", "scripts/setup.sh"],
  ["dev", "scripts/dev.sh"],
  ["teardown", "scripts/teardown.sh"],
]);

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("the runner recorded no setup-confirm-scripts run");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A CLI body, or nothing when the text holds none. @param {unknown} text @returns {Fields | undefined} */
const bodyOf = (text) => {
  try {
    const body = /** @type {Fields} */ (JSON.parse(String(text)));
    return body;
  } catch {
    return;
  }
};

/** What a CLI body reports, inside the command's own result. @param {Fields | undefined} body @returns {Reading} */
const readingOf = (body) => {
  const outer = /** @type {Fields | undefined} */ (body?.result);
  return /** @type {Reading} */ (outer?.result ?? outer ?? {});
};

/** A string with at least one character. @param {unknown} value @returns {value is string} */
const named = (value) => typeof value === "string" && value !== "";

/** The recorded run of one command. @param {Printed | undefined} printed @param {string} what @returns {Printed} */
const runOf = (printed, what) => {
  expect(
    printed !== undefined && typeof printed === "object",
    `the record holds no run of ${what}`,
  );
  return printed;
};

/**
 * The error a failed command printed on standard error, as a failure
 * names it: its code and message, or nothing when it printed none.
 * @param {Printed} printed
 */
const refusalOf = (printed) => {
  const error = /** @type {Fields | undefined} */ (
    bodyOf(printed.stderr)?.error
  );
  return error === undefined
    ? ""
    : `: ${String(error.code)} ${String(error.message)}`;
};

/** A command that exited 0 with an answer on standard output, and what it reports. @param {Printed} printed @param {string} what */
const answered = (printed, what) => {
  expect(
    printed.code === 0,
    `${what} exited ${String(printed.code)}, not 0${refusalOf(printed)}`,
  );
  const body = bodyOf(printed.stdout);
  expect(
    body?.ok === true,
    `${what} printed no answer on standard output (ok is not true)`,
  );
  return readingOf(body);
};

/**
 * A script of the preview: a command that names its file, and that file
 * among the files it lists with a digest. A setup's script must hold the
 * worktree file the command names (`session-worktrees.mdx`), relative to the
 * worktree (`relative` in the Node's `session/worktree/setup.ts`).
 * @param {Script | undefined} script @param {Readonly<{ key: string; path: string; what: string }>} expected
 */
const expectScript = (script, { key, path, what }) => {
  expect(
    Array.isArray(script?.command) && script.command.includes(path),
    `${what} shows no ${key} command naming ${path}`,
  );
  const files = Array.isArray(script.files) ? script.files : [];
  expect(
    files.some(
      (/** @type {Fields} */ file) =>
        file.path === path && DIGEST.test(String(file.sha256)),
    ),
    `${what} lists no digest of ${path} for its ${key} command`,
  );
};

/**
 * A preview of a Session's setup (`sessionSetupPreviewResultEffectSchema`):
 * its method and Session, unconfirmed, the setup, dev and teardown scripts,
 * and a digest, which it returns.
 * @param {Printed} printed @param {Coder} coder
 */
const checkPreview = (printed, { id, what }) => {
  const reading = answered(printed, what);
  expect(
    reading.method === PREVIEW && reading.sessionId === id,
    `${what} answered ${String(reading.method)} of ${String(reading.sessionId)}, not ${PREVIEW} of ${id}`,
  );
  expect(
    reading.approved === false,
    `${what} shows the setup approved (${String(reading.approved)}) before a person confirmed it`,
  );
  SCRIPTS.forEach(([key, path]) => {
    expectScript(reading[key], { key, path, what });
  });
  expect(
    typeof reading.setupDigest === "string" && DIGEST.test(reading.setupDigest),
    `${what} shows no setup digest: ${String(reading.setupDigest)}`,
  );
  return reading.setupDigest;
};

/**
 * A confirm's receipt (`commandReceiptEffectSchema`): succeeded, of
 * `session.setup.confirm`, for the Session, naming its command, its own
 * ID, its actor and its creation and update times, each of which the
 * schema requires.
 * @param {Reading} reading @param {Coder} coder
 */
const expectReceipt = ({ receipt }, { id, what }) => {
  expect(receipt !== undefined, `${what} answered with no receipt`);
  expect(
    receipt.state === "succeeded",
    `${what}'s receipt is ${String(receipt.state)}, not succeeded`,
  );
  expect(
    receipt.method === CONFIRM,
    `${what}'s receipt names ${String(receipt.method)}, not ${CONFIRM}`,
  );
  expect(
    receipt.target?.type === "session" && receipt.target.id === id,
    `${what}'s receipt targets ${String(receipt.target?.type)}:${String(receipt.target?.id)}, not session:${id}`,
  );
  expect(named(receipt.commandId), `${what}'s receipt names no command`);
  expect(named(receipt.receiptId), `${what}'s receipt has no receipt ID`);
  expect(named(receipt.actorId), `${what}'s receipt names no actor`);
  expect(named(receipt.createdAt), `${what}'s receipt has no creation time`);
  expect(named(receipt.updatedAt), `${what}'s receipt has no update time`);
};

/**
 * A confirm of a Session's setup (`sessionSetupConfirmResultEffectSchema`):
 * exit 0, nothing on standard error, the Session and the digest its
 * preview showed, delivered new, under its receipt.
 * @param {Printed} printed @param {Coder & Readonly<{ digest: string }>} expected
 */
const checkConfirm = (printed, { digest, id, what }) => {
  const reading = answered(printed, what);
  expect(
    printed.stderr === "",
    `${what} printed ${JSON.stringify(String(printed.stderr).slice(0, 200))} on standard error`,
  );
  expect(
    reading.method === CONFIRM,
    `${what} answered ${String(reading.method)}, not ${CONFIRM}`,
  );
  expect(
    reading.sessionId === id,
    `${what} confirmed Session ${String(reading.sessionId)}, not ${id}`,
  );
  expect(
    reading.setupDigest === digest,
    `${what} confirmed digest ${String(reading.setupDigest)}, not the previewed ${digest}`,
  );
  expect(
    reading.delivery === "new",
    `${what} answered delivery ${String(reading.delivery)}, not new`,
  );
  expectReceipt(reading, { id, what });
};

/**
 * The piped confirm applied the preview it read: its receipt names the
 * command the preview named (`commandId` of the protocol's
 * `sessionSetupPreviewResultEffectSchema`). `--yes` previews again under a
 * command of its own that it never prints, so the second Session's
 * recorded `--dry-run` names another command and this check holds the
 * piped confirm alone.
 * @param {Readonly<{ confirmed?: Printed; preview?: Printed }>} steps @param {string} what
 */
const pipedCommand = ({ confirmed, preview }, what) => {
  const previewed = readingOf(bodyOf(preview?.stdout)).commandId;
  const { receipt } = readingOf(bodyOf(confirmed?.stdout));
  expect(
    named(previewed) && receipt?.commandId === previewed,
    `${what}'s receipt names command ${String(receipt?.commandId)}, not the piped preview's ${String(previewed)}`,
  );
};

/**
 * The two confirms are two approvals: the second's receipt names neither
 * the first's command nor the first's receipt ID. The Node keys a command
 * by its ID, so a shared command ID would be one approval told twice.
 * @param {Run} run @param {string} what how a failure names the second
 */
const distinctReceipts = ({ confirmedA, confirmedB }, what) => {
  const first = readingOf(bodyOf(confirmedA?.stdout)).receipt;
  const second = readingOf(bodyOf(confirmedB?.stdout)).receipt;
  expect(
    second?.commandId !== first?.commandId,
    `${what}'s receipt names the first's command ${String(first?.commandId)}`,
  );
  expect(
    second?.receiptId !== first?.receiptId,
    `${what}'s receipt is the first's receipt ${String(first?.receiptId)}`,
  );
};

/** The fields of a printed receipt the Node's stored receipt must hold as printed. */
const STORED = /** @type {const} */ ([
  "receiptId",
  "commandId",
  "actorId",
  "createdAt",
  "updatedAt",
  "method",
  "state",
]);

/**
 * The receipt the Node stores under a confirm's command (`receipt show`,
 * as `verifiers/audit-trail.mjs` reads it) is the one the confirm
 * printed: the same ID, command, actor, timestamps, method, state and
 * target, and its stored result the confirm's Session and digest. A
 * printed receipt that names another change's ID or command, or another
 * actor or time, disagrees with the Node's.
 * @param {Printed | undefined} printed @param {Coder & Readonly<{ digest: string }>} expected
 */
const storedReceipt = (printed, { digest, id, what }) => {
  const shown = readingOf(bodyOf(printed?.stdout)).receipt ?? {};
  const command = String(shown.commandId);
  const { receipt = {}, result = {} } =
    /** @type {{ receipt?: Reading["receipt"] & {}; result?: Fields }} */ (
      /** @type {unknown} */ (read("receipt", "show", command))
    );
  STORED.forEach((field) => {
    expect(
      receipt[field] === shown[field],
      `the Node's receipt of command ${command} holds ${field} ${String(receipt[field])}, not ${what}'s ${String(shown[field])}`,
    );
  });
  expect(
    receipt.target?.type === shown.target?.type &&
      receipt.target?.id === shown.target?.id,
    `the Node's receipt of command ${command} targets ${String(receipt.target?.type)}:${String(receipt.target?.id)}, not ${what}'s ${String(shown.target?.type)}:${String(shown.target?.id)}`,
  );
  expect(
    result.sessionId === id && result.setupDigest === digest,
    `the Node's receipt of command ${command} stores Session ${String(result.sessionId)} under digest ${String(result.setupDigest)}, not ${what}'s ${id} under ${digest}`,
  );
};

/** The record's two coding Sessions, each named and not the same. @param {Run} run */
const sessionsOf = ({ a, b }) => {
  expect(named(a), "the record names no first coding Session");
  expect(named(b), "the record names no second coding Session");
  expect(a !== b, `the record names one Session twice: ${a}`);
  return { a, b };
};

/** A resume that answered. @param {unknown} resumed @param {string} what */
const expectAnswered = (resumed, what) => {
  expect(resumed !== undefined, `the record holds no resume of ${what}`);
  expect(
    resumed === "answered",
    `${what} did not answer once resumed: ${String(resumed).slice(0, 300)}`,
  );
};

/**
 * A Session's one setup outcome in the public event read (`setupOutcome`
 * of `verifiers/session-worktrees.mjs`): succeeded, under the digest
 * confirmed for it.
 * @param {ReadonlyArray<Outcome>} events @param {Coder & Readonly<{ digest: string }>} expected
 */
const setupOutcome = (events, { digest, id, what }) => {
  const setups = events.filter(
    ({ kind, payload }) =>
      kind === "session.setup.completed" && payload?.sessionId === id,
  );
  expect(
    setups.length === 1,
    `the event read holds ${String(setups.length)} setup outcomes of ${what}, not 1`,
  );
  const [{ payload = {} } = {}] = setups;
  expect(
    payload.state === "succeeded",
    `${what}'s setup outcome is ${String(payload.state)}, not succeeded`,
  );
  expect(
    payload.setupDigest === digest,
    `${what}'s setup outcome holds digest ${String(payload.setupDigest)}, not the confirmed ${digest}`,
  );
};

/**
 * The public event read of the setup outcomes, one page of events, and
 * each coding Session's one outcome in it (`setupOutcome`).
 * @param {ReadonlyArray<Coder & Readonly<{ digest: string }>>} coders
 */
const outcomesRead = (coders) => {
  /** @type {{ events?: ReadonlyArray<Outcome>; status?: unknown }} */
  const page = /** @type {never} */ (
    read(
      "events",
      "read",
      "--kind",
      "session.setup.completed",
      "--limit",
      "100",
    )
  );
  expect(
    page.status === "ok" && Array.isArray(page.events),
    `the event read answered ${String(page.status)}, not a page of events`,
  );
  const events = page.events ?? [];
  coders.forEach((coder) => {
    setupOutcome(events, coder);
  });
};

/** The Node's own word on a Session's setup: `session show` holds it succeeded. @param {Coder} coder */
const shownSetUp = ({ id, what }) => {
  const { session } = /** @type {{ session?: { worktree?: Fields } }} */ (
    /** @type {unknown} */ (read("session", "show", id))
  );
  expect(session?.worktree !== undefined, `${what} has no worktree`);
  expect(
    session.worktree.setup === "succeeded",
    `${what}'s setup is ${String(session.worktree.setup)}, not succeeded`,
  );
};

/**
 * One coding Session's preview and confirm, each in its own way, and its
 * resume; resolves with the digest it confirmed.
 * @param {Readonly<{ confirmed?: Printed; preview?: Printed; resumed?: unknown }>} steps @param {Coder & Readonly<{ how: string }>} coder
 */
const checkSession = ({ confirmed, preview, resumed }, { how, id, what }) => {
  const digest = checkPreview(runOf(preview, `${what}'s preview`), {
    id,
    what: `the preview of ${what}`,
  });
  checkConfirm(runOf(confirmed, `${what}'s confirm`), {
    digest,
    id,
    what: `${how} of ${what}`,
  });
  expectAnswered(resumed, what);
  return digest;
};

/**
 * Run against the Node of the setup-confirm-scripts story: each preview
 * showed the three scripts unconfirmed, the piped confirm and `--yes` each
 * confirmed their own Session's digest, the changed script changed the
 * digest, each Session answered, and the Node holds each setup succeeded
 * under the digest confirmed for it and each confirm's receipt as printed.
 */
verify(import.meta.url, () => {
  const run = recorded();
  const { a, b } = sessionsOf(run);
  const first = { id: a, what: "the first coding Session" };
  const second = { id: b, what: "the second coding Session" };
  const piped = `the piped confirm (--confirm-stdin) of ${first.what}`;
  const yes = `--yes of ${second.what}`;
  const digestA = checkSession(
    { confirmed: run.confirmedA, preview: run.previewA, resumed: run.resumedA },
    { ...first, how: "the piped confirm (--confirm-stdin)" },
  );
  pipedCommand({ confirmed: run.confirmedA, preview: run.previewA }, piped);
  const digestB = checkSession(
    { confirmed: run.confirmedB, preview: run.previewB, resumed: run.resumedB },
    { ...second, how: "--yes" },
  );
  distinctReceipts(run, yes);
  expect(
    digestB !== digestA,
    `the second coding Session's preview shows the first's digest ${digestA}, though its setup script changed`,
  );
  outcomesRead([
    { ...first, digest: digestA },
    { ...second, digest: digestB },
  ]);
  shownSetUp(first);
  shownSetUp(second);
  storedReceipt(run.confirmedA, { ...first, digest: digestA, what: piped });
  storedReceipt(run.confirmedB, { ...second, digest: digestB, what: yes });
});
