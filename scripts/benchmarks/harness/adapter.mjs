import process from "node:process";

import { runCommand } from "../../lib/process.mjs";

/**
 * The tool-neutral adapter of the experience benchmark (AX-1b). A story
 * runner drives any tool through these 14 verbs; this file ships the Maia
 * adapter, which maps each verb onto the public CLI with `--json`. A verb
 * returns a `Result` and never throws: `ok` with data, `failed` with a reason
 * (the CLI is missing, exits non-zero, prints no JSON or the input is
 * incomplete) or `unsupported` with the capability the tool lacks, which the
 * runner scores. The CLI under test is `MAIA_BENCH_CLI`, `maia` by default,
 * the same one the story verifiers read.
 *
 * @typedef {"capabilities" | "install" | "interrupt" | "list" | "loginCheck" | "read" | "resume" | "schedule" | "send" | "spawn" | "start" | "uninstall" | "version" | "wait"} Verb
 * @typedef {Readonly<{ effort?: string; harness?: string; project?: string; routine?: object; session?: string; text?: string; timeout?: string }>} Input what a verb reads: `start` takes `project`, `text`, `harness` and `effort`; `send` `session` and `text`; `wait` `session` and `timeout`; `schedule` `routine`; `read`, `interrupt` and `resume` `session`
 * @typedef {{ data: unknown; status: "ok" }} Ok `data` holds `{ version }`, `{ loggedIn }`, `{ session }` (start), `{ turn }` (send and interrupt), `{ state, text }` (read), `{ settled }` (wait), `{ session, state }` (resume), `{ sessions }` (list), `{ routine }` (schedule) or the capabilities
 * @typedef {{ reason: string; status: "failed" }} Failed
 * @typedef {{ reason: string; status: "unsupported" }} Unsupported
 * @typedef {Failed | Ok | Unsupported} Result
 * @typedef {Readonly<Record<Verb, (input?: Input) => Result>>} Adapter
 *
 * @typedef {"install" | "spawn" | "uninstall"} Missing a verb Maia has no command for
 * @typedef {Readonly<{ activeTurn?: { id: string }; items: ReadonlyArray<{ id: string; state: string }>; revision: string; routineId: string; satisfied: boolean; sessionId: string; state: string; turn: { responseText?: string; state: string }; turnId: string; version: string }>} Reply every field the adapter reads, whichever command gave it
 * @typedef {Readonly<{ error?: { message: string }; ok: boolean; result: Reply & { result?: Reply } }>} Body
 * @typedef {{ data: Reply; status: "ok" } | Failed} Called what one CLI call gave
 * @typedef {(arguments_: ReadonlyArray<string>, input?: string) => Called} Call runs `maia --json <arguments>` with standard input
 */

/** The verbs, in the order a story uses them. @type {ReadonlyArray<Verb>} */
export const VERBS = [
  "install",
  "version",
  "loginCheck",
  "start",
  "send",
  "read",
  "wait",
  "interrupt",
  "resume",
  "list",
  "spawn",
  "schedule",
  "uninstall",
  "capabilities",
];

/** The verbs Maia has no command for, each with the missing capability. @type {Readonly<Record<Missing, string>>} */
export const UNSUPPORTED = {
  install:
    "no maia command installs Maia: it arrives through the package manager",
  spawn:
    "no maia command spawns a child Session unattended: `session spawn` waits for a person to confirm",
  uninstall:
    "no maia command uninstalls Maia: removal goes through the package manager",
};

/** Reads a variable by name, so the root task needs no environment entry. @param {string} name */
const environment = (name) => process.env[name];

/** @param {unknown} error */
const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

/** @param {unknown} data @returns {Ok} */
const ok = (data) => ({ data, status: "ok" });

/** @param {string} reason @returns {Failed} */
const failed = (reason) => ({ reason, status: "failed" });

/** @param {Missing} verb @returns {Unsupported} */
const unsupported = (verb) => ({
  reason: UNSUPPORTED[verb],
  status: "unsupported",
});

/** An input a verb cannot run without. @template T @param {T | undefined} value @param {string} name @returns {T} */
const need = (value, name) => {
  if (value === undefined || value === "")
    throw new Error(`${name} is missing`);
  return value;
};

/** `--flag value` when the input exists. @param {string} flag @param {string | undefined} value */
const option = (flag, value) => (value === undefined ? [] : [flag, value]);

/** What the CLI read from a call, or its failure. @param {Called} called @param {(reply: Reply) => unknown} read @returns {Result} */
const then = (called, read) =>
  called.status === "ok" ? ok(read(called.data)) : called;

/** Runs the next step with what a call read, and stops at its failure. @param {Called} called @param {(reply: Reply) => Result} next @returns {Result} */
const chain = (called, next) =>
  called.status === "ok" ? next(called.data) : called;

/** The CLI's own message in a failure body, when the body is JSON. @param {string} text */
const detail = (text) => {
  try {
    const { error } = /** @type {Body} */ (JSON.parse(text));
    return error === undefined ? "" : `: ${error.message}`;
  } catch {
    return "";
  }
};

/** @param {string} binary @param {number} timeoutMilliseconds @returns {Call} */
const caller = (binary, timeoutMilliseconds) => (arguments_, input) => {
  const name = `maia ${arguments_.join(" ")}`;
  try {
    const { status, stderr, stdout } = runCommand({
      arguments: ["--json", ...arguments_],
      command: binary,
      cwd: process.cwd(),
      input: input ?? "",
      timeoutMilliseconds,
    });
    if (status !== 0)
      return failed(`${name} exited ${String(status)}${detail(stderr)}`);
    const body = /** @type {Body} */ (JSON.parse(stdout));
    if (!body.ok) return failed(`${name} refused${detail(stdout)}`);
    return { data: body.result.result ?? body.result, status: "ok" };
  } catch (error) {
    return failed(`${name} gave no answer: ${messageOf(error)}`);
  }
};

/** @type {Record<Verb, (call: Call, input: Input) => Result>} */
const RUNNERS = {
  capabilities: () =>
    ok({
      supported: VERBS.filter((verb) => !(verb in UNSUPPORTED)),
      unsupported: UNSUPPORTED,
    }),
  install: () => unsupported("install"),
  interrupt: (call, { session }) => {
    const id = need(session, "session");
    return chain(call(["session", "show", id]), ({ revision }) =>
      chain(call(["session", "turn", "queue", id]), ({ activeTurn }) =>
        activeTurn === undefined
          ? failed(`${id} has no running turn`)
          : then(
              call([
                "session",
                "turn",
                "interrupt",
                activeTurn.id,
                "--expected-session-revision",
                revision,
              ]),
              () => ({ turn: activeTurn.id }),
            ),
      ),
    );
  },
  list: (call) =>
    then(call(["session", "list", "--all", "--limit", "100"]), ({ items }) => ({
      sessions: items.map(({ id, state }) => ({ id, state })),
    })),
  loginCheck: (call) =>
    then(call(["connection", "list"]), ({ items }) => ({
      loggedIn: items.some(({ state }) => state === "enabled"),
    })),
  read: (call, { session }) =>
    then(
      call([
        "session",
        "turn",
        "show",
        "--session",
        need(session, "session"),
        "--latest",
        "--include-content",
      ]),
      ({ turn }) => ({ state: turn.state, text: turn.responseText ?? "" }),
    ),
  resume: (call, { session }) => {
    const id = need(session, "session");
    return chain(call(["session", "show", id]), ({ revision }) =>
      then(
        // The CLI waits for the Session to run; 100 s ends that wait before the default 120 s process timeout.
        call([
          "session",
          "resume",
          id,
          "--expected-revision",
          revision,
          "--timeout",
          "100s",
        ]),
        ({ sessionId, state }) => ({ session: sessionId, state }),
      ),
    );
  },
  schedule: (call, { routine }) =>
    chain(
      call(
        ["routine", "create", "--input-stdin", "--dry-run"],
        JSON.stringify(need(routine, "routine")),
      ),
      (preview) =>
        then(
          call(
            ["routine", "create", "--confirm-stdin"],
            JSON.stringify(preview),
          ),
          () => ({ routine: preview.routineId }),
        ),
    ),
  send: (call, { session, text }) => {
    const id = need(session, "session");
    const prompt = need(text, "text");
    return chain(call(["session", "show", id]), ({ revision }) =>
      then(
        call(
          [
            "session",
            "turn",
            "send",
            "--session",
            id,
            "--prompt-stdin",
            "--expected-revision",
            revision,
          ],
          prompt,
        ),
        ({ turnId }) => ({ turn: turnId }),
      ),
    );
  },
  spawn: () => unsupported("spawn"),
  start: (call, { effort, harness, project, text }) =>
    then(
      call([
        "session",
        "create",
        "--project",
        need(project, "project"),
        ...option("--harness", harness),
        ...option("--effort", effort),
        "--text",
        need(text, "text"),
      ]),
      ({ sessionId }) => ({ session: sessionId }),
    ),
  uninstall: () => unsupported("uninstall"),
  version: (call) => then(call(["version"]), ({ version }) => ({ version })),
  wait: (call, { session, timeout }) =>
    then(
      call([
        "session",
        "wait",
        need(session, "session"),
        "--activity",
        "idle,waiting_approval,stopped",
        ...option("--timeout", timeout),
      ]),
      ({ satisfied }) => ({ settled: satisfied }),
    ),
};

/**
 * @param {{ binary?: string; timeoutMilliseconds?: number }} [options] `binary` is the path of the CLI under test
 * @returns {Adapter}
 */
export const createMaiaAdapter = ({
  binary = environment("MAIA_BENCH_CLI") ?? "maia",
  timeoutMilliseconds = 120_000,
} = {}) => {
  const call = caller(binary, timeoutMilliseconds);
  return /** @type {Adapter} */ (
    Object.fromEntries(
      VERBS.map((verb) => [
        verb,
        (/** @type {Input} */ input = {}) => {
          try {
            return RUNNERS[verb](call, input);
          } catch (error) {
            return failed(`${verb}: ${messageOf(error)}`);
          }
        },
      ]),
    )
  );
};
