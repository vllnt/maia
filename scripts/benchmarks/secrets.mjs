import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { load1, seriesOf } from "./kpi-result.mjs";
import {
  answerOf,
  cli,
  createSession,
  messageOf,
  readyNode,
  recordTime,
  sendTurn,
  tearDown,
} from "./measure-node.mjs";
import {
  at,
  REPOSITORY_ROOT,
  StoryFailure,
  storyStep,
  withinTime,
} from "./onboarding-drive.mjs";

/**
 * The secrets story (id.secrets), on a set-up Node with the stand-in as the
 * signed-in agent: the Session asks for a secret by name with its own
 * worker tools, a person previews and confirms it for one https origin, and
 * the Session uses it once through a one-use reference. A reused reference,
 * another origin and a confirmation with a changed digest must each be
 * refused with the one code that check produces; the story's verifier then
 * reads the Node's records and state for the outcome and the value.
 *
 * A status from `https://example.com` does not prove the Node put the value
 * in the request, as that origin answers whatever the header holds. The
 * Node's unit test "a request with a secret"
 * (`services/node/src/secret/use.test.ts`) proves it sends the value in the
 * bound header and masks it in the body it returns.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Node needed
 * @typedef {Readonly<{ code?: string; message: string; result?: unknown }>} ToolReply what one worker tool answered: its result, or its error's code and message
 */

const VERIFIER = join(
  REPOSITORY_ROOT,
  "scripts/benchmarks/stories/verifiers/secrets.mjs",
);
const NAME = "fake_token";
const ORIGIN = "https://example.com";
const OTHER_ORIGIN = "https://example.org";
/** A plainly fake value, made of fixed words. */
const VALUE = ["fake", "kumquat", "orchard", "lantern"].join("-");
const COMMANDS = {
  otherOrigin: "secret-story-other-origin",
  request: "secret-story-request",
  reuse: "secret-story-reuse",
  set: "secret-story-set",
  setChanged: "secret-story-set-changed",
  use: "secret-story-use",
};

/**
 * What a worker tool answered, from the stand-in's reply
 * `Called <tool>: <text>`: the tool's JSON result, or, when the text starts
 * with `error: `, the error's code and message; any other reply is
 * `not_called`.
 * @param {string} tool @param {string} reply @returns {ToolReply}
 */
export const toolReply = (tool, reply) => {
  const prefix = `Called ${tool}: `;
  if (!reply.startsWith(prefix))
    return {
      code: "not_called",
      message: `the agent did not call ${tool}: ${reply}`,
    };
  const text = reply.slice(prefix.length);
  const refused = text.startsWith("error: ");
  const json = refused ? text.slice("error: ".length) : text;
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { code: refused ? "unknown" : undefined, message: json };
  }
  if (!refused) return { message: "", result: parsed };
  return {
    code: String(at(parsed, ["error", "code"]) ?? "unknown"),
    message: String(at(parsed, ["error", "message"]) ?? json),
  };
};

/**
 * A step the Node must refuse with the one code the check under test
 * produces: a success fails the story, and so does a refusal with any
 * other code.
 * @param {ToolReply} reply @param {string} code @param {string} what the step, as "a second use of the same reference"
 */
export const refusedWith = (reply, code, what) => {
  if (reply.code === code) return;
  throw new StoryFailure(
    reply.code === undefined
      ? `${what} was sent`
      : `${what} was refused with ${reply.code}, not ${code}: ${reply.message}`,
  );
};

/**
 * One message to the Session; resolves with the agent's answer.
 * @param {Guarded} fixture @param {string} session @param {string} text
 */
const answerTo = async (fixture, session, text) => {
  const turn = await sendTurn(fixture, session, { text });
  /** @type {string[]} */
  const said = [];
  await recordTime(
    fixture,
    session,
    answerOf(turn, (answer) => {
      said.push(answer);
      return true;
    }),
  );
  return said.at(-1) ?? "";
};

/**
 * The Session calls one worker tool, as a model would.
 * @param {Readonly<{ fixture: Guarded; session: string }>} where
 * @param {string} tool @param {Readonly<Record<string, string>>} input
 */
const callTool = async ({ fixture, session }, tool, input) =>
  toolReply(
    tool,
    await answerTo(fixture, session, `Call: ${tool} ${JSON.stringify(input)}`),
  );

/**
 * The Node's refusals that name a missing secret store
 * (`services/node/src/secret/custody.ts` and `application.ts`): the host
 * cannot keep a value, so they block the story rather than fail it.
 */
const STORE_MISSING =
  /has no secret store|secret store cannot hold a secret set by name/u;

/**
 * Whether a reply is the Node's refusal for a missing secret store, and no
 * other refusal with the same code.
 * @param {ToolReply} reply @returns {boolean}
 */
export const storeMissing = (reply) =>
  (reply.code === "configuration_invalid" ||
    reply.code === "command_not_implemented") &&
  STORE_MISSING.test(reply.message);

/**
 * A tool step that must succeed: any refusal fails the story.
 * @param {string} what @param {ToolReply} reply @returns {unknown}
 */
const succeeded = (what, reply) => {
  if (reply.result === undefined)
    throw new StoryFailure(
      `${what} failed: ${reply.code ?? ""} ${reply.message}`,
    );
  return reply.result;
};

/**
 * A confirmation of a preview, with the value on standard input.
 * @param {Guarded} fixture @param {unknown} preview
 * @param {Readonly<{ commandId: string; inputDigest: string }>} confirmed
 */
const confirm = (fixture, preview, { commandId, inputDigest }) =>
  cli(
    fixture,
    ["secret", "set", "--confirm-stdin"],
    JSON.stringify({
      ...(typeof preview === "object" ? preview : {}),
      commandId,
      inputDigest,
      secretValue: VALUE,
    }),
  );

/**
 * A confirmation whose digest differs from the preview's must fail the
 * digest check: a success fails the story, and so does another refusal.
 * @param {Promise<unknown>} confirmation
 */
const changedRefused = (confirmation) =>
  confirmation.then(
    () => {
      throw new StoryFailure(
        "a confirmation with a changed digest set the secret",
      );
    },
    (/** @type {unknown} */ error) => {
      if (error instanceof StoryFailure) throw error;
      if (!messageOf(error).includes("does not match a preview of this Node"))
        throw new StoryFailure(
          `a confirmation with a changed digest failed another check: ${messageOf(error)}`,
        );
    },
  );

/**
 * A person sets the secret as the page says: a preview, then a
 * confirmation with the value on standard input. A confirmation whose
 * digest differs from the preview's goes first, so the digest check alone
 * can refuse it, never a name that already holds a value.
 * @param {Guarded} fixture
 */
const setByPerson = async (fixture) => {
  const preview = await storyStep(
    "the preview",
    cli(fixture, ["secret", "set", NAME, "--origin", ORIGIN, "--dry-run"]),
  );
  const inputDigest = String(at(preview, ["inputDigest"]));
  const changed = inputDigest.replace(/.$/u, (last) =>
    last === "0" ? "1" : "0",
  );
  await changedRefused(
    confirm(fixture, preview, {
      commandId: COMMANDS.setChanged,
      inputDigest: changed,
    }),
  );
  await storyStep(
    "the confirmation",
    confirm(fixture, preview, { commandId: COMMANDS.set, inputDigest }),
  );
};

/**
 * The Session asks for a one-use reference and resolves with it.
 * @param {Readonly<{ fixture: Guarded; session: string }>} where
 */
const reference = async (where) =>
  String(
    at(
      succeeded(
        "secret_reference",
        await callTool(where, "secret_reference", { name: NAME }),
      ),
      ["reference"],
    ),
  );

/**
 * One request with a reference, from the Session.
 * @param {Readonly<{ fixture: Guarded; session: string }>} where
 * @param {Readonly<{ commandId: string; reference: string; url: string }>} use
 */
const send = (where, { commandId, reference: ref, url }) =>
  callTool(where, "secret_http", {
    commandId,
    method: "GET",
    reference: ref,
    url,
  });

/**
 * Whether the runner itself reaches the bound origin, with a 15-second
 * limit: a GET it gets any answer to.
 * @returns {Promise<boolean>}
 */
const originReachable = () =>
  globalThis
    .fetch(`${ORIGIN}/`, { signal: globalThis.AbortSignal.timeout(15_000) })
    .then(
      () => true,
      () => false,
    );

/**
 * Judges the first use of a reference at the bound origin. A reply that
 * reached no origin blocks the story when the runner's own request to the
 * origin fails too (`reachable`, asked in that case alone); with the origin
 * reachable, the Node's failure to reach it fails the story, as does any
 * other refusal and a result without a status.
 * @param {ToolReply} reply @param {() => Promise<boolean>} reachable
 */
export const judgeFirstUse = async (reply, reachable) => {
  const unreached =
    reply.code === "transport_failed" || reply.code === "deadline_exceeded";
  if (unreached && !(await reachable()))
    throw new Error(
      `the first use reached no origin, and neither did the runner's own request to ${ORIGIN}: ${reply.message}`,
    );
  const used = succeeded("the first use", reply);
  if (typeof at(used, ["status"]) !== "number")
    throw new StoryFailure(
      `the first use returned no status: ${JSON.stringify(used)}`,
    );
};

/**
 * The Session uses a reference once at the bound origin.
 * @param {Readonly<{ fixture: Guarded; session: string }>} where @param {string} once
 */
const firstUse = async (where, once) =>
  judgeFirstUse(
    await send(where, {
      commandId: COMMANDS.use,
      reference: once,
      url: `${ORIGIN}/`,
    }),
    originReachable,
  );

/** The second use of a reference, at the bound origin. */
const REUSE = { commandId: COMMANDS.reuse, url: `${ORIGIN}/` };

/**
 * The agent's side: ask by name, wait for the person, use the reference
 * once at the bound origin; the Node then refuses a second use of it and a
 * fresh reference at another origin. A request the Node refuses for a
 * missing secret store blocks the story; any other refusal fails it.
 * @param {Readonly<{ fixture: Guarded; session: string }>} where
 */
const agentSide = async (where) => {
  const asked = await callTool(where, "secret_request", {
    commandId: COMMANDS.request,
    name: NAME,
  });
  if (storeMissing(asked))
    throw new Error(`this host has no usable secret store: ${asked.message}`);
  succeeded("secret_request", asked);
  await setByPerson(where.fixture);
  const once = await reference(where);
  await firstUse(where, once);
  refusedWith(
    await send(where, { ...REUSE, reference: once }),
    "secret_reference_invalid",
    "a second use of the same reference",
  );
  const elsewhere = {
    commandId: COMMANDS.otherOrigin,
    reference: await reference(where),
    url: `${OTHER_ORIGIN}/`,
  };
  refusedWith(
    await send(where, elsewhere),
    "secret_origin_refused",
    "a request to another origin",
  );
};

/**
 * Runs the story's verifier with the run's record: a pass resolves, a
 * failure fails the story, an outcome it cannot judge blocks it.
 * @param {Guarded} fixture @param {string} expected
 */
const verified = async (fixture, expected) => {
  const child = spawn(process.execPath, [VERIFIER], {
    cwd: fixture.repository,
    env: { ...fixture.environment, ["MAIA_BENCH_EXPECTED"]: expected },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const output = child.stdout.toArray();
  /** @type {Promise<number | null>} */
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const code = await withinTime(exited, "the secrets verifier", () =>
    child.kill("SIGKILL"),
  );
  const line =
    Buffer.concat(await output)
      .toString("utf8")
      .trim()
      .split("\n")
      .at(-1) ?? "";
  if (code === 0) return;
  const reason = String(at(JSON.parse(line || "{}"), ["reason"]) ?? line);
  if (code === 1) throw new StoryFailure(`the secrets verifier: ${reason}`);
  throw new Error(`the secrets verifier exited ${String(code)}: ${reason}`);
};

/**
 * Writes the run's record for the verifier beside the fixture's state,
 * outside the folders it searches for the value; resolves with its path.
 * @param {Guarded} fixture @param {string} session
 */
const runRecord = async (fixture, session) => {
  const path = join(fixture.root, "secrets-run.json");
  const record = { commands: COMMANDS, name: NAME, session, value: VALUE };
  await writeFile(path, JSON.stringify(record), { mode: 0o600 });
  return path;
};

/**
 * One run on a fresh, set-up Node: the clock runs from the agent's request
 * to the verifier's pass.
 * @param {Options["product"]} product @returns {Promise<Sample>}
 */
const secretsOnce = async (product) => {
  const ready = await readyNode(product === undefined ? {} : { product });
  try {
    const { session, turn } = await createSession(
      ready,
      "Reply with the single word kumquat.",
    );
    await storyStep(
      "the first answer",
      recordTime(ready.fixture, session, answerOf(turn)),
    );
    const began = Date.now();
    await agentSide({ fixture: ready.fixture, session });
    await verified(ready.fixture, await runRecord(ready.fixture, session));
    return { ms: Date.now() - began, settings: ready.settings };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * The secrets KPI: `runs` runs, each on its own fresh root, so each name is
 * set once.
 * @param {Options} options @returns {Promise<Measured>}
 */
export const secrets = async ({ product, runs }) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await Array.from({ length: runs }).reduce(
    (/** @type {Promise<Sample[]>} */ previous) =>
      previous.then(async (done) => {
        loads.push(load1());
        return [...done, await secretsOnce(product)];
      }),
    Promise.resolve(/** @type {Sample[]} */ ([])),
  );
  return {
    executor: "codex-cli (stand-in agent)",
    loads,
    notes: [
      `the Session asks for ${NAME} with secret_request; a person previews it for ${ORIGIN} and confirms it with a fake value on standard input, after a confirmation with a changed digest, which must be refused with the digest check`,
      `the Session uses a one-use reference once at ${ORIGIN}; a second use of it must be refused with secret_reference_invalid and a fresh reference at ${OTHER_ORIGIN} with secret_origin_refused`,
      "the story's verifier then reads the inbox, the receipts and the transcript, every file under the test's home, temporary, Maia and XDG folders, and the test's processes, for the outcome and the value in any form",
      "a status from the origin does not prove the Node attached the value; services/node/src/secret/use.test.ts (a request with a secret) proves that",
      "the clock runs from the agent's request to the verifier's verdict",
    ],
    series: [
      seriesOf(
        "secrets",
        "ms",
        samples.map(({ ms }) => ms),
      ),
    ],
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
};
