import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";

import { listeningSockets } from "../../harness/listening.mjs";
import {
  allReceipts,
  environment,
  expect,
  read,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the confirmed listener's bind and the bind a loopback
 * control confirms later, the Node's loopback API, the stand-in Session,
 * its Project and the routine the runner created; what the CLI's piped
 * reach confirmation did; and, for each request, its method, where it went
 * (`listener` or `loopback`), the HTTP status, the error code and message,
 * the fields of the result that name no value, the command ID the request
 * sent and whether the raw answer held a value the run sent (`valueShown`).
 * A run's record is format 2 (`format`, the runner's `RECORD_FORMAT`): it
 * also names the piped reach preview's command (`reach.previewCommandId`)
 * and the time right before the piped confirmation (`reach.notBefore`),
 * and each embedded receipt's ID, actor and target (`receiptReceiptId`,
 * `receiptActorId`, `receiptTargetType`, `receiptTargetId`), and the
 * verifier requires them. The one record exempt is the story's committed
 * fixture, which predates format 2: it names no format, and the verifier
 * judges it without those fields when told it judges that fixture and no
 * other way
 * (`formatRequired`). The verifier checks a field such a record holds
 * anyway all the same.
 * The verifier then reads the Node through the CLI and where it listens
 * from `/proc` (`MAIA_BENCH_PROC` names a stand-in), so it judges a Linux
 * host alone and reports `unsupported` on any other.
 * @typedef {Readonly<Record<string, unknown>>} Fields
 * @typedef {Readonly<{ code?: unknown; message?: unknown; method?: unknown; result?: Fields; sent?: unknown; status?: unknown; valueShown?: unknown; where?: unknown }>} Answer
 * @typedef {Readonly<{ code?: unknown; notBefore?: unknown; previewCommandId?: unknown; result?: Readonly<{ applied?: Fields; bind?: Fields; method?: unknown; receiptId?: unknown; replayed?: unknown }>; valueShown?: unknown }>} Ran
 * @typedef {Readonly<{ api?: unknown; baseline?: Answer; format?: unknown; bind?: unknown; controlBind?: unknown; controls?: ReadonlyArray<Answer>; invocation?: Readonly<{ listener?: Answer; loopback?: Answer }>; probes?: ReadonlyArray<Answer>; reach?: Ran; routine?: unknown; session?: unknown }>} Run
 * @typedef {Readonly<{ commandId?: string; createdAt?: unknown; method: string; receiptId?: string; state: string; target?: Readonly<{ id?: unknown; type?: unknown }> }>} Listed
 * @typedef {Readonly<{ id: string; type: string }>} Target
 */

/**
 * Every operation the protocol registry marks `loopbackOnly`
 * (every source the registry compiles an operation from, its feature
 * sources and its one-file-per-operation sources, as
 * `scripts/quality/registry/registry-parity.mjs` lists them); the story's test
 * checks this list against them.
 */
const LOOPBACK_ONLY = [
  "connection.gateway.create",
  "connection.github.create",
  "editor.list",
  "editor.open",
  "mcp.servers.change.confirm",
  "mcp.servers.change.preview",
  "node.pairing.confirm",
  "node.pairing.preview",
  "node.pairing.show",
  "node.principal.confirm",
  "node.principal.preview",
  "node.principal.show",
  "node.reach.confirm",
  "node.reach.preview",
  "routine.trigger.create.confirm",
  "secret.set.confirm",
  "secret.set.preview",
  "session.tools.set.confirm",
  "session.tools.set.preview",
];

/**
 * The operations whose loopback control writes a receipt, each with the
 * receipts the Node holds for it at the end: one, and for reach also the
 * CLI's piped confirmation of the listener.
 * @type {Readonly<Record<string, number>>}
 */
const RECEIPTED = {
  ["connection.gateway.create"]: 1,
  ["connection.github.create"]: 1,
  ["mcp.servers.change.confirm"]: 1,
  ["node.pairing.confirm"]: 1,
  ["node.principal.confirm"]: 1,
  ["node.reach.confirm"]: 2,
  ["secret.set.confirm"]: 1,
  ["session.tools.set.confirm"]: 1,
};

/**
 * The weaker loopback control: the handler error a method's control must
 * answer on a GitHub runner, status, code and words. `editor.open` names an editor
 * no machine has, so the Node answers `resource_not_found` in the words of
 * `chosenLauncher` (the Node's `editor/application.ts:184`) after it read
 * the Project's folder, and opens nothing.
 * @type {Readonly<Record<string, Readonly<{ code: string; message: string; status: number }>>>}
 */
const WEAKER = {
  ["editor.open"]: {
    code: "resource_not_found",
    message:
      "No editor fake-listener-editor on this machine; maia editor list names them.",
    status: 404,
  },
};

/**
 * The controls whose result is the stored receipt itself, by its ID: the
 * Node's pairing, principal and reach stores return the journal's receipt
 * ID and whether the confirmation replayed (`confirmReceipt` of
 * `pairing/store.ts` and `principal/store.ts`, `receiptOf` of
 * `reach/store.ts`). The other receipted controls embed the receipt.
 */
const ID_BEARING = new Set([
  "node.pairing.confirm",
  "node.principal.confirm",
  "node.reach.confirm",
]);

/**
 * The actor the Node journals each change of the operator's under, with the
 * operator's bearer or from the local CLI (the Node's
 * `node-automation/actor.ts`). An embedded receipt names it; the receipt
 * list does not.
 */
const OPERATOR_ACTOR = "actor_local_user";

/** Reach's receipt target: the Node's one reach setting. */
const REACH_TARGET = { id: "reach", type: "node" };

/** The tools the runner saves on the Session (`session.tools.set.preview`). */
const SAVED_TOOLS = ["core", "inbox"];

/**
 * The format of the record the runner writes (its `RECORD_FORMAT`): format
 * 2 adds the opening's `previewCommandId` and `notBefore`, and each
 * embedded receipt's `receiptReceiptId`, `receiptActorId`,
 * `receiptTargetType` and `receiptTargetId`. A record with no format
 * predates them.
 */
const RECORD_FORMAT = 2;

/**
 * The variable that tells the verifier it judges the story's committed
 * fixture, by its path. The verifier cases' harness sets it (through the
 * cases module's `environment`) and nothing else does: a run's verifier
 * environment is the fixture's own list and the runner's record, which
 * never name it.
 */
const PRE_FORMAT_FIXTURE = "MAIA_BENCH_PRE_FORMAT_FIXTURE";

/**
 * The SHA-256 of the story's committed fixture's record, as
 * `JSON.stringify` writes it: the one record from before `RECORD_FORMAT`.
 */
const PRE_FORMAT_RECORD_SHA256 =
  "dac8c7eef781e6a4a861fb74b4e5cefdfdd85b84e8a3fc603dad4652c1f0fd89";

/** The reads, which send no command (the runner's `READS`). */
const UNCOMMANDED = new Set([
  "editor.list",
  "node.pairing.show",
  "node.principal.show",
]);

/** The known defect that fails a signed-trigger create on a default Node. */
const KNOWN_TRIGGER_SECRET_STORE_DEFECT = "the trigger secret-store defect";
/** What the known defect leaves behind, as a failure names it. */
const JOURNAL_FIRST = `${KNOWN_TRIGGER_SECRET_STORE_DEFECT}'s journal-first write (the Node's routine/application.ts:47-52)`;
/** The other answer the trigger create may give: served, as a failure names it. */
const SERVED_CREATE = "the served create";

/**
 * Known defects a control must answer as pinned, apart from the weaker
 * controls. The trigger secret-store defect: on a default headless Linux Node a
 * valid signed-trigger create fails with 500 `storage_failed`, because no
 * store holds trigger secrets (the Node's
 * `connection/gateway/secret-file.ts:369`). The Node journals the trigger,
 * its event and its receipt in one transaction before the secret put
 * fails (`confirmTriggerCreate`, the Node's `routine/application.ts:47-73`),
 * so the control leaves one active trigger that fails closed, with no
 * secret, and one receipt. Until a published canary carries the fix, the
 * control may answer either this pin or a served create
 * (`controlsServed`): 200, a new delivery with its own succeeded receipt,
 * and one active trigger on the run's routine that the answer names,
 * under one succeeded receipt of the control's command on that trigger.
 * Once a published canary carries the fix, the control must serve the
 * create and this pin goes. The pinned answer is not evidence that loopback
 * serves trigger creation: it shows the request passed the parameter
 * check, which runs before the listener's rule.
 * @typedef {Readonly<{ code: string; defect: string; message: string; status: number }>} Defect
 * @type {Readonly<Record<string, Defect>>}
 */
const KNOWN_DEFECTS = {
  ["routine.trigger.create.confirm"]: {
    code: "storage_failed",
    defect: KNOWN_TRIGGER_SECRET_STORE_DEFECT,
    message:
      "The owner-only file store holds gateway keys and GitHub App keys only.",
    status: 500,
  },
};

/** The names the runner gives what the controls create. */
const NAMES = {
  bot: "listener-bot",
  gateway: "listener-gw",
  github: "listener-gh",
  mcp: "listener-mcp",
  secret: "listener-secret",
};

/** The words of the listener's refusal of an Invocation attachment (`requireOperatorBearerAlone` of the Node's `node-api/server.ts`). */
const BEARER_ALONE =
  "A private-network request carries the operator's bearer or a pairing secret and nothing else.";
/** The words of loopback's refusal of an Invocation credential it cannot verify (the Node's `runtime/node-api/request/answer-status/executor.ts:188`). */
const LOCAL_AUTHENTICATION_FAILED = "Local authentication failed.";
const LISTENER = "on the private-network listener";
const AUTHENTICATION_FAILED = "authentication_failed";

/** Whether `value` holds a non-empty string. @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

/** The first of `ids` that another of them repeats, if any. @param {ReadonlyArray<unknown>} ids */
const repeated = (ids) => ids.find((id, index) => ids.indexOf(id) !== index);

/** An HTTP status and the error code beside it, as a failure names them. @param {unknown} status @param {unknown} code */
const said = (status, code) =>
  code === undefined ? String(status) : `${String(status)} ${String(code)}`;

/** A socket on the loopback address itself. @param {string} socket */
const isLoopback = (socket) =>
  socket.startsWith("127.0.0.1:") || socket.startsWith("[::1]:");

/** @returns {Run} */
const recorded = () => {
  if (
    environment("MAIA_BENCH_PROC") === undefined &&
    process.platform !== "linux"
  )
    unsupported(
      "the verifier reads where the Node listens from /proc, which Linux alone has",
    );
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names what the listener answered");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/**
 * Whether the record must hold format 2's fields: a record of
 * `RECORD_FORMAT` must. A record with no format is exempt when
 * `PRE_FORMAT_FIXTURE` names a fixture whose record is the pinned one
 * (`PRE_FORMAT_RECORD_SHA256`), and in no other case: a run that drops
 * its format never is.
 * Any other format fails, naming it.
 * @param {Run} run @returns {boolean}
 */
const formatRequired = ({ format }) => {
  if (format === RECORD_FORMAT) return true;
  expect(
    format === undefined,
    `the run's record is format ${JSON.stringify(format)}, which this verifier does not read: a run records format ${String(RECORD_FORMAT)}`,
  );
  const fixture = environment(PRE_FORMAT_FIXTURE);
  expect(
    fixture !== undefined,
    `the run's record names no format, not format ${String(RECORD_FORMAT)}: only the committed fixture from before it, named by ${PRE_FORMAT_FIXTURE}, may`,
  );
  const { record } = /** @type {{ record?: unknown }} */ (
    JSON.parse(readFileSync(fixture, "utf8"))
  );
  const digest = createHash("sha256")
    .update(JSON.stringify(record) ?? "")
    .digest("hex");
  expect(
    digest === PRE_FORMAT_RECORD_SHA256,
    `${PRE_FORMAT_FIXTURE} names a fixture whose record is not the pinned one from before format ${String(RECORD_FORMAT)}`,
  );
  return false;
};

/** A bind on a 127/8 address other than loopback's own, on a port from 1024. @param {unknown} bind @param {string} what */
const privateBind = (bind, what) => {
  expect(isText(bind), `the run recorded no ${what}`);
  const [address = "", port = ""] = bind.split(":");
  expect(
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(address) &&
      address !== "127.0.0.1" &&
      Number(port) >= 1024,
    `the ${what} ${bind} is no private address beside loopback's own`,
  );
  return bind;
};

/** The record's parts the checks read, each present. @param {Run} run */
const partsOf = (run) => {
  const bind = privateBind(run.bind, "confirmed bind");
  const controlBind = privateBind(run.controlBind, "control's bind");
  expect(bind !== controlBind, `the control's bind is the listener's ${bind}`);
  expect(
    isText(run.api) && run.api.startsWith("127.0.0.1:"),
    `the run recorded no loopback API: ${String(run.api)}`,
  );
  expect(isText(run.session), "the run recorded no stand-in Session");
  expect(isText(run.routine), "the run recorded no routine");
  expect(
    [run.reach, run.baseline, run.invocation].every(
      (part) => typeof part === "object" && part !== null,
    ),
    "the run recorded no reach confirmation, baseline or Invocation probe",
  );
  return { api: run.api, bind, controlBind };
};

/** The listener served the operator's bearer alone: 200 with the result of `node.status`. @param {Answer} baseline */
const bearerAloneServed = (baseline) => {
  expect(
    baseline.status === 200,
    `the listener answered the operator's bearer alone with ${said(baseline.status, baseline.code)}, not 200`,
  );
  expect(
    baseline.result?.method === "node.status",
    `the listener answered the operator's bearer alone with a result of ${String(baseline.result?.method)}, not node.status`,
  );
};

/**
 * The listener the run opened: the CLI's piped confirmation showed no
 * value the run sent and applied a fresh reach change on the confirmed
 * bind, under a receipt ID, and the operator's bearer alone reads
 * `node.status` there (`bearerAloneServed`). A format 2 record says so
 * (`valueShown` false); the committed fixture from before it holds no flag.
 * @param {Run} run @param {string} bind
 * @param {boolean} required whether the record must hold format 2's fields (`formatRequired`)
 */
const listenerOpened = ({ baseline = {}, reach = {} }, bind, required) => {
  expect(
    required ? reach.valueShown === false : reach.valueShown !== true,
    `the piped reach confirmation's answer ${reach.valueShown === true ? "showed a value the run sent" : `recorded valueShown ${String(reach.valueShown)}, not false`}`,
  );
  const result = reach.result ?? {};
  expect(
    reach.code === 0 && result.applied?.state === "listening",
    `the piped reach confirmation exited ${String(reach.code)} with reach ${String(result.applied?.state)}, not listening`,
  );
  expect(
    result.method === "node.reach.confirm",
    `the piped reach confirmation answered ${String(result.method)}, not node.reach.confirm`,
  );
  const shown = `${String(result.bind?.address)}:${String(result.bind?.port)}`;
  expect(
    shown === bind,
    `the piped reach confirmation applied ${shown}, not the confirmed bind ${bind}`,
  );
  expect(
    result.replayed === false && isText(result.receiptId),
    `the piped reach confirmation answered replayed ${String(result.replayed)} with receipt ${String(result.receiptId)}, not a fresh change under a receipt`,
  );
  bearerAloneServed(baseline);
};

/**
 * Loopback's answer to the same Invocation attachment: 401
 * `authentication_failed` in the local credential check's own words. That
 * check refuses an attachment on a method outside the four that take one
 * (`node.status` is not among them) before it looks the attachment up
 * (the Node's `request/answer-status/executor/acceptance.ts`, `acceptsInvocationCredential`), so
 * loopback reached it, where the listener refused on the header's presence
 * before it. No public operation mints an attachment, so no run holds a
 * valid one.
 * @param {Answer} loopback
 */
const credentialChecked = ({ code, message, status }) => {
  expect(
    status === 401 && code === AUTHENTICATION_FAILED,
    `loopback answered an Invocation attachment with ${said(status, code)}, not 401 ${AUTHENTICATION_FAILED} from its credential check`,
  );
  expect(
    message !== BEARER_ALONE,
    "loopback refused an Invocation attachment in the listener's words, not its credential check's",
  );
  expect(
    message === LOCAL_AUTHENTICATION_FAILED,
    `loopback refused an Invocation attachment saying ${JSON.stringify(message)}, not ${JSON.stringify(LOCAL_AUTHENTICATION_FAILED)}`,
  );
};

/**
 * The Invocation attachment: the listener refuses it with the words of
 * the bearer-alone rule, and loopback refuses it at its credential check
 * (`credentialChecked`).
 * @param {Run["invocation"]} invocation
 */
const invocationRefused = ({ listener = {}, loopback = {} } = {}) => {
  expect(
    listener.status === 401 && listener.code === AUTHENTICATION_FAILED,
    `the listener answered an Invocation attachment with ${said(listener.status, listener.code)}, not 401 ${AUTHENTICATION_FAILED}`,
  );
  expect(
    listener.message === BEARER_ALONE,
    `the listener refused an Invocation attachment saying ${JSON.stringify(listener.message)}, not that it takes the operator's bearer alone`,
  );
  credentialChecked(loopback);
};

/**
 * The answers sent to `where`: one per `loopbackOnly` method, no more.
 * @param {ReadonlyArray<Answer> | undefined} answers @param {string} where
 * @returns {ReadonlyMap<string, Answer>}
 */
const oncePerMethod = (answers, where) => {
  /** @type {ReadonlyArray<Answer>} */
  const list = Array.isArray(answers) ? answers : [];
  expect(list.length > 0, `the run sent nothing to ${where}`);
  const methods = list.map(({ method }) => String(method)).toSorted();
  expect(
    JSON.stringify(methods) === JSON.stringify(LOOPBACK_ONLY),
    `the run sent ${JSON.stringify(methods)} to ${where}, not each of the ${String(LOOPBACK_ONLY.length)} loopback-only methods once`,
  );
  list.forEach((answer) => {
    expect(
      answer.where === where,
      `the run's ${String(answer.method)} went to ${String(answer.where)}, not ${where}`,
    );
    expect(
      answer.valueShown === false,
      `the ${where}'s answer to ${String(answer.method)} showed a value the run sent`,
    );
  });
  return new Map(list.map((answer) => [String(answer.method), answer]));
};

/**
 * The listener refused one method before any handler: 403 `role_denied`
 * naming it, in the Node's words and no others (its `node-api/server.ts`),
 * so a refusal holds nothing of what the run sent.
 * @param {Answer} probe @param {string} method
 */
const probeRefused = ({ code, message, status }, method) => {
  expect(
    status === 403 && code === "role_denied",
    `the listener answered ${method} with ${said(status, code)}, not 403 role_denied`,
  );
  expect(
    message ===
      `${method} is not served ${LISTENER}; run it from loopback or over SSH.`,
    `the listener refused ${method} saying ${JSON.stringify(message)}, not that ${method} is not served ${LISTENER}`,
  );
};

/** A control the Node served: 200 with its own method's result. @param {Answer} control @param {string} method */
const served = ({ code, result, status }, method) => {
  expect(
    status === 200,
    `loopback answered ${method} with ${said(status, code)}, so the request the listener refused was not valid`,
  );
  expect(
    result?.method === method,
    `loopback answered ${method} with a result of ${String(result?.method)}`,
  );
};

/**
 * A control that applied its change once, under its own command, in the
 * receipt shape its method returns: a receipt ID and `replayed` false
 * (`ID_BEARING`), or delivery new with an embedded succeeded receipt of
 * its command. `receiptsHeld` then matches the receipt to the Node's row.
 * @param {Answer} control @param {string} method
 */
const applied = ({ result = {}, sent }, method) => {
  expect(isText(sent), `the run recorded no command ID for ${method}`);
  const idBearing = ID_BEARING.has(method);
  expect(
    idBearing
      ? result.delivery === undefined && result.replayed === false
      : result.delivery === "new" &&
          (result.replayed === undefined || result.replayed === false),
    `loopback answered ${method} with delivery ${String(result.delivery)}, replayed ${String(result.replayed)}, not a new change`,
  );
  expect(
    idBearing
      ? isText(result.receiptId) && result.receiptCommandId === undefined
      : result.receiptId === undefined &&
          result.receiptCommandId === sent &&
          result.receiptMethod === method &&
          result.receiptState === "succeeded",
    `loopback answered ${method} with no succeeded receipt of its command ${sent}`,
  );
};

/**
 * Each request's command ID, the same in every place the record names it:
 * every request but a read (`UNCOMMANDED`) sent one of its own, the
 * listener's probe and loopback's control sent the same request, and a
 * result that names its command names the sent one.
 * @param {ReadonlyMap<string, Answer>} probes @param {ReadonlyMap<string, Answer>} controls
 */
const commandsAlike = (probes, controls) => {
  controls.forEach((control, method) => {
    expect(
      UNCOMMANDED.has(method) || isText(control.sent),
      `the run recorded no command ID for ${method}`,
    );
    const probe = probes.get(method);
    expect(
      probe?.sent === control.sent,
      `the listener's ${method} sent command ${String(probe?.sent)}, not the control's ${String(control.sent)}`,
    );
    const named = control.result?.commandId;
    expect(
      named === undefined || named === control.sent,
      `loopback answered ${method} for command ${String(named)}, not its sent ${String(control.sent)}`,
    );
  });
  const twice = repeated(
    [...controls]
      .filter(([method]) => !UNCOMMANDED.has(method))
      .map(([, control]) => control.sent),
  );
  expect(
    twice === undefined,
    `the run sent command ${String(twice)} for more than one method`,
  );
};

/**
 * The trigger create served, as its result schema has it
 * (`routineTriggerCreateConfirmResultEffectSchema` of the protocol's
 * `routine/effect-schema.ts`): under its command, delivered new, with its
 * embedded receipt that command's, of its method, succeeded. The schema
 * holds no `replayed` and no top-level receipt ID, so neither stands in.
 * @param {Answer} control @param {string} method
 */
const createServed = ({ result = {}, sent }, method) => {
  expect(isText(sent), `the run recorded no command ID for ${method}`);
  expect(
    result.delivery === "new",
    `loopback answered ${method} with delivery ${String(result.delivery)}, replayed ${String(result.replayed)}, not a new change`,
  );
  expect(
    result.receiptCommandId === sent &&
      result.receiptMethod === method &&
      result.receiptState === "succeeded",
    `loopback answered ${method} with no succeeded receipt of its command ${sent}`,
  );
};

/** The weaker control: the handler's own pinned error, status, code and words. @param {Answer} control @param {string} method @param {Readonly<{ code: string; message: string; status: number }>} pinned */
const handlerRefused = ({ code, message, status }, method, pinned) => {
  expect(
    status === pinned.status && code === pinned.code,
    `loopback answered ${method} with ${said(status, code)}, not the handler's ${said(pinned.status, pinned.code)}`,
  );
  expect(
    message === pinned.message,
    `loopback refused ${method} saying ${JSON.stringify(message)}, not the handler's ${JSON.stringify(pinned.message)}`,
  );
};

/**
 * A control a known defect fails, unless the Node served it: the pinned status,
 * code and words; the failure names both answers it may give.
 * @param {Answer} control @param {string} method @param {Defect} pinned
 */
const defectPinned = ({ code, message, status }, method, pinned) => {
  const known = pinned.defect;
  expect(
    status === pinned.status && code === pinned.code,
    `loopback answered ${method} with ${said(status, code)}, neither ${known}'s ${said(pinned.status, pinned.code)} nor ${SERVED_CREATE}'s 200`,
  );
  expect(
    message === pinned.message,
    `loopback failed ${method} saying ${JSON.stringify(message)}, not ${known}'s ${JSON.stringify(pinned.message)}`,
  );
};

/** Each loopback control: served, applied with a receipt, the pinned handler error, or a pinned known defect unless served as its result schema has it (`createServed`). @param {ReadonlyMap<string, Answer>} controls */
const controlsServed = (controls) => {
  controls.forEach((control, method) => {
    const weaker = WEAKER[method];
    const defect = KNOWN_DEFECTS[method];
    if (weaker !== undefined) {
      handlerRefused(control, method, weaker);
      return;
    }
    if (defect !== undefined && control.status !== 200) {
      defectPinned(control, method, defect);
      return;
    }
    served(control, method);
    if (defect !== undefined) createServed(control, method);
    if (RECEIPTED[method] !== undefined) applied(control, method);
  });
};

/** A string field of a control's result. @param {ReadonlyMap<string, Answer>} controls @param {string} method @param {string} field */
const resultField = (controls, method, field) =>
  String(controls.get(method)?.result?.[field]);

/**
 * The items of a live read named `name`: one, no more, with `id`, in
 * `state`.
 * @param {ReadonlyArray<Fields>} items @param {Readonly<{ id: string; key: string; name: string; state: string; what: string }>} wanted
 */
const oneNamed = (items, { id, key, name, state, what }) => {
  const found = items.filter((item) => item.name === name);
  expect(
    found.length === 1,
    `${what} holds ${String(found.length)} ${name}, not the control's one`,
  );
  expect(
    found[0]?.[key] === id && found[0].state === state,
    `${what} holds ${name} as ${String(found[0]?.[key])} ${String(found[0]?.state)}, not the control's ${id} ${state}`,
  );
};

/** The Connections the controls created, read live: one gateway, one GitHub App, no key. @param {ReadonlyMap<string, Answer>} controls */
const connectionsHeld = (controls) => {
  const listed = /** @type {{ items?: ReadonlyArray<Fields> }} */ (
    read("connection", "list")
  );
  oneNamed(listed.items ?? [], {
    id: resultField(controls, "connection.gateway.create", "connectionId"),
    key: "connectionId",
    name: NAMES.gateway,
    state: "enabled",
    what: "maia connection list",
  });
  const github = /** @type {{ connections?: ReadonlyArray<Fields> }} */ (
    read("connection", "github", "show")
  );
  oneNamed(github.connections ?? [], {
    id: resultField(controls, "connection.github.create", "connectionId"),
    key: "connectionId",
    name: NAMES.github,
    state: "active",
    what: "maia connection github show",
  });
};

/** The MCP server and the bot the controls added, read live. @param {ReadonlyMap<string, Answer>} controls */
const registeredHeld = (controls) => {
  const servers = /** @type {{ items?: ReadonlyArray<Fields> }} */ (
    read("mcp", "server", "list")
  );
  oneNamed(servers.items ?? [], {
    id: "1",
    key: "revision",
    name: NAMES.mcp,
    state: "active",
    what: "maia mcp server list",
  });
  const bots = /** @type {{ principals?: ReadonlyArray<Fields> }} */ (
    read("principal", "list")
  );
  oneNamed(bots.principals ?? [], {
    id: resultField(controls, "node.principal.confirm", "principalId"),
    key: "principalId",
    name: NAMES.bot,
    state: "active",
    what: "maia principal list",
  });
};

/** The one pairing the control created, pending, read live. @param {ReadonlyMap<string, Answer>} controls */
const pairingHeld = (controls) => {
  const id = resultField(controls, "node.pairing.confirm", "pairingId");
  const { pairings = [] } =
    /** @type {{ pairings?: ReadonlyArray<Fields> }} */ (
      read("node", "pair", "list")
    );
  expect(
    pairings.length === 1 &&
      pairings[0]?.pairingId === id &&
      pairings[0].state === "pending",
    `maia node pair list holds ${JSON.stringify(pairings.map(({ pairingId, state }) => `${String(pairingId)} ${String(state)}`))}, not the control's ${id} pending`,
  );
};

/**
 * The trigger the trigger create's control named when the Node served
 * it, or nothing while the known defect fails it.
 * @param {ReadonlyMap<string, Answer>} controls
 */
const servedTrigger = (controls) => {
  const control = controls.get("routine.trigger.create.confirm");
  return control?.status === 200
    ? String(control.result?.triggerId)
    : undefined;
};

/**
 * The routine's one trigger, active on the run's routine: the known defect
 * journals it before its secret put fails, so it fails closed; a served
 * create made it, so the answer named that one. The listener's
 * refused confirm adds none.
 * @param {unknown} routine @param {string | undefined} created the trigger a served create named
 */
const triggerHeld = (routine, created) => {
  const { triggers = [] } =
    /** @type {{ triggers?: ReadonlyArray<Fields> }} */ (
      read("routine", "trigger", "list", "--routine", String(routine))
    );
  const leaves = created === undefined ? JOURNAL_FIRST : SERVED_CREATE;
  expect(
    triggers.length === 1,
    `the routine holds ${String(triggers.length)} trigger(s), not the one ${leaves} leaves`,
  );
  const [{ id, routineId, state } = {}] = triggers;
  expect(
    routineId === routine && state === "active",
    `the routine's trigger is ${String(state)} on ${String(routineId)}, not active on the run's ${String(routine)} as ${leaves} leaves it`,
  );
  expect(
    created === undefined || id === created,
    `the routine's trigger is ${String(id)}, not ${String(created)}, the one ${SERVED_CREATE} named`,
  );
};

/** The Session's saved tools and the routine's trigger, read live. @param {Run} run @param {ReadonlyMap<string, Answer>} controls */
const sessionHeld = ({ routine, session }, controls) => {
  const tools =
    /** @type {{ sessionId?: unknown; source?: unknown; tools?: unknown }} */ (
      read("session", "tools", "show", String(session))
    );
  expect(
    tools.sessionId === session,
    `maia session tools show answered Session ${String(tools.sessionId)}, not the run's ${String(session)}`,
  );
  expect(
    tools.source === "saved",
    `the Session's tools come from ${String(tools.source)}, not the control's saved set`,
  );
  const saved = Array.isArray(tools.tools) ? tools.tools.map(String) : [];
  expect(
    JSON.stringify(saved.toSorted()) === JSON.stringify(SAVED_TOOLS),
    `the Session saved ${JSON.stringify(tools.tools)}, not the control's ${JSON.stringify(SAVED_TOOLS)}`,
  );
  triggerHeld(routine, servedTrigger(controls));
};

/**
 * The receipt a known defect's journal-first write leaves: one, under the
 * control's command. The run never read its state, so the failure names
 * the state and the check does not require one. A served create's receipt
 * is that one, succeeded, on the trigger the answer named.
 * @param {ReadonlyArray<Listed>} listed @param {string} method @param {ReadonlyMap<string, Answer>} controls
 */
const defectReceiptHeld = (listed, method, controls) => {
  const sent = String(controls.get(method)?.sent);
  const created = servedTrigger(controls);
  const found = listed.filter((item) => item.method === method);
  const leaves = created === undefined ? JOURNAL_FIRST : SERVED_CREATE;
  expect(
    found.length === 1,
    `the Node holds ${String(found.length)} ${method} receipt(s), not the one ${leaves} leaves`,
  );
  const [{ commandId, state, target } = {}] = found;
  expect(
    commandId === sent,
    `the Node's ${method} receipt names command ${String(commandId)} (state ${String(state)}), not the control's ${sent}`,
  );
  expect(
    created === undefined ||
      (state === "succeeded" &&
        target?.type === "routine_trigger" &&
        target.id === created),
    `the Node's ${method} receipt is ${String(state)} on ${String(target?.type)} ${String(target?.id)}, not succeeded on the trigger ${String(created)} ${SERVED_CREATE} named`,
  );
};

/**
 * What each receipted control's receipt targets, from what the control
 * created or the run names.
 * @param {ReadonlyMap<string, Answer>} controls @param {Run} run
 * @returns {Readonly<Record<string, Target>>}
 */
const targetsOf = (controls, { session }) => ({
  ["connection.gateway.create"]: {
    id: resultField(controls, "connection.gateway.create", "connectionId"),
    type: "connection",
  },
  ["connection.github.create"]: {
    id: resultField(controls, "connection.github.create", "connectionId"),
    type: "github-connection",
  },
  ["mcp.servers.change.confirm"]: { id: NAMES.mcp, type: "mcp_server" },
  ["node.pairing.confirm"]: {
    id: resultField(controls, "node.pairing.confirm", "pairingId"),
    type: "pairing",
  },
  ["node.principal.confirm"]: {
    id: resultField(controls, "node.principal.confirm", "principalId"),
    type: "principal",
  },
  ["node.reach.confirm"]: REACH_TARGET,
  ["secret.set.confirm"]: { id: NAMES.secret, type: "secret" },
  ["session.tools.set.confirm"]: { id: String(session), type: "session" },
});

/** A receipt row as a failure names it. @param {Listed | undefined} row */
const rowShown = (row) =>
  row === undefined
    ? "no receipt"
    : `the ${row.method} ${row.state} receipt of command ${String(row.commandId)}`;

/** A row's target is `wanted`. @param {Listed} row @param {Target} wanted @param {string} what */
const targets = (row, wanted, what) => {
  expect(
    row.target?.type === wanted.type && row.target.id === wanted.id,
    `${what} targets ${String(row.target?.type)}:${String(row.target?.id)}, not ${wanted.type}:${wanted.id}`,
  );
};

/**
 * The embedded receipt ID a control's answer kept: its live row's
 * (`live`). A format 2 record must keep it; a record from before format 2
 * may leave it out. A control whose answer is its receipt keeps none.
 * @param {unknown} kept @param {string} live
 * @param {Readonly<{ current: boolean; method: string; sent: unknown }>} control whether the record must keep it, the method and its command
 */
const embeddedKept = (kept, live, { current, method, sent }) => {
  expect(
    ID_BEARING.has(method) ||
      (!current && kept === undefined) ||
      (isText(kept) && kept === live),
    `loopback answered ${method} with embedded receipt ${String(kept)}, not the Node's ${live} of its command ${String(sent)}`,
  );
};

/**
 * An embedded receipt's own target and actor: its live row's target and
 * the operator's actor (`OPERATOR_ACTOR`). A format 2 record must keep
 * them; a record from before format 2 keeps neither. A control whose
 * answer is its receipt embeds none.
 * @param {Fields} result @param {Listed} row
 * @param {Readonly<{ current: boolean; method: string; sent: unknown }>} control whether the record must keep them, the method and its command
 */
const embeddedOwned = (result, row, { current, method, sent }) => {
  const kept = [
    result.receiptActorId,
    result.receiptTargetId,
    result.receiptTargetType,
  ];
  if (
    ID_BEARING.has(method) ||
    (!current && kept.every((field) => field === undefined))
  )
    return;
  expect(
    result.receiptTargetType === row.target?.type &&
      result.receiptTargetId === row.target?.id,
    `loopback answered ${method} with an embedded receipt on ${String(result.receiptTargetType)}:${String(result.receiptTargetId)}, not its live row's ${String(row.target?.type)}:${String(row.target?.id)} of command ${String(sent)}`,
  );
  expect(
    isText(result.receiptTargetId),
    `loopback answered ${method} with an embedded receipt whose target ${String(result.receiptTargetType)} has no ID`,
  );
  expect(
    result.receiptActorId === OPERATOR_ACTOR,
    `loopback answered ${method} with an embedded receipt by ${String(result.receiptActorId)}, not the operator's ${OPERATOR_ACTOR}`,
  );
};

/**
 * The live row a control's answer points at: the one its answer names by
 * ID (`ID_BEARING`), or the one of its command and method.
 * @param {ReadonlyArray<Listed>} listed @param {string} method @param {Answer} control
 */
const controlRow = (listed, method, { result = {}, sent }) =>
  ID_BEARING.has(method)
    ? listed.find((item) => item.receiptId === result.receiptId)
    : listed.find((item) => item.commandId === sent && item.method === method);

/**
 * One control's receipt is one live row: the row its answer names by ID
 * (`ID_BEARING`), or the one of its command, of its method, succeeded,
 * with a receipt ID and on the control's target; an embedded receipt's
 * ID, which a format 2 record must keep, is that row's.
 * @param {ReadonlyArray<Listed>} listed @param {Answer} control
 * @param {Readonly<{ current: boolean; method: string; target: Target }>} wanted whether the record must keep the embedded receipt's ID, the method and its target
 */
const controlReceipt = (
  listed,
  { result = {}, sent },
  { current, method, target },
) => {
  const id = result.receiptId;
  const row = controlRow(listed, method, { result, sent });
  expect(
    row !== undefined &&
      row.commandId === sent &&
      row.method === method &&
      row.state === "succeeded",
    `loopback answered ${method} with receipt ${String(id)}, which the Node holds as ${rowShown(row)}, not a succeeded ${method} receipt of its command ${String(sent)}`,
  );
  expect(
    isText(row.receiptId),
    `the Node's ${method} receipt of command ${String(sent)} has no receipt ID`,
  );
  const control = { current, method, sent };
  embeddedKept(result.receiptReceiptId, row.receiptId, control);
  embeddedOwned(result, row, control);
  targets(
    row,
    target,
    `the Node's ${method} receipt of command ${String(sent)}`,
  );
  return row.receiptId;
};

/**
 * The piped confirmation's own receipt: the row its answer names by ID,
 * a succeeded reach change on the Node's reach setting, under a command
 * no control sent, so not a control's receipt, and the command of the
 * preview it confirmed, which a format 2 record must name.
 * @param {ReadonlyArray<Listed>} listed @param {Run} run
 * @param {Readonly<{ required: boolean; sent: ReadonlySet<unknown> }>} context whether the record must name the preview's command, and the controls' commands
 */
const openingReceipt = (listed, { reach = {} }, { required, sent }) => {
  const id = reach.result?.receiptId;
  const row = listed.find((item) => item.receiptId === id);
  expect(
    row?.method === "node.reach.confirm" &&
      row.state === "succeeded" &&
      isText(row.commandId) &&
      !sent.has(row.commandId),
    `the piped reach confirmation answered receipt ${String(id)}, which the Node holds as ${rowShown(row)}, not a succeeded node.reach.confirm receipt of its own command`,
  );
  const previewed = reach.previewCommandId;
  expect(
    (!required && previewed === undefined) ||
      (isText(previewed) && row.commandId === previewed),
    `the piped reach confirmation's receipt names command ${row.commandId}, not its preview's ${String(previewed)}`,
  );
  targets(row, REACH_TARGET, "the piped reach confirmation's receipt");
  return row.receiptId;
};

/**
 * A served create's embedded receipt, held as a receipted control's is
 * (`controlReceipt`): its receipt ID its live row's (`embeddedKept`) and
 * listed once (`listedOnce`), its target that row's and its actor the
 * operator's (`embeddedOwned`).
 * While the known defect fails the create, its answer embeds none.
 * @param {ReadonlyArray<Listed>} listed @param {Answer} control
 * @param {Readonly<{ current: boolean; method: string }>} wanted whether the record must keep the receipt's fields, and the method
 */
const servedReceiptKept = (
  listed,
  { result = {}, sent, status },
  { current, method },
) => {
  if (status !== 200) return;
  const row = /** @type {Listed} */ (
    listed.find((item) => item.method === method && item.commandId === sent)
  );
  expect(
    isText(row.receiptId),
    `the Node's ${method} receipt of command ${String(sent)} has no receipt ID`,
  );
  const control = { current, method, sent };
  embeddedKept(result.receiptReceiptId, row.receiptId, control);
  embeddedOwned(result, row, control);
  listedOnce(listed, [row.receiptId]);
};

/**
 * Each known defect's receipt (`defectReceiptHeld`) and, when the Node
 * served the control, its embedded receipt (`servedReceiptKept`).
 * @param {ReadonlyArray<Listed>} listed @param {ReadonlyMap<string, Answer>} controls
 * @param {boolean} required whether the record must hold format 2's fields (`formatRequired`)
 */
const defectsHeld = (listed, controls, required) => {
  Object.keys(KNOWN_DEFECTS).forEach((method) => {
    defectReceiptHeld(listed, method, controls);
    servedReceiptKept(listed, controls.get(method) ?? {}, {
      current: required,
      method,
    });
  });
};

/**
 * Each matched receipt ID names one row of the whole list: the journal
 * keeps a receipt ID unique, so a second row with that ID shows another
 * change.
 * @param {ReadonlyArray<Listed>} listed @param {ReadonlyArray<string>} ids
 */
const listedOnce = (listed, ids) => {
  ids.forEach((id) => {
    const count = listed.filter((item) => item.receiptId === id).length;
    expect(
      count === 1,
      `the Node lists receipt ${id} ${String(count)} times, not once`,
    );
  });
};

/**
 * Reach's receipts in the run's order: the piped confirmation's is no
 * older than the time the runner took right before it (`notBefore`, which
 * a format 2 record must keep), and the control's, sent last, no older
 * than the piped confirmation's.
 * @param {ReadonlyArray<Listed>} listed @param {Run} run
 * @param {Readonly<{ control: string; opening: string; required: boolean }>} ids the two reach receipts, and whether the record must keep `notBefore`
 */
const reachInOrder = (
  listed,
  { reach = {} },
  { control, opening, required },
) => {
  /** @param {string} id */
  const created = (id) =>
    listed.find((item) => item.receiptId === id)?.createdAt;
  const opened = created(opening);
  const moved = created(control);
  expect(
    Date.parse(String(moved)) >= Date.parse(String(opened)),
    `the Node's node.reach.confirm receipt ${control} was created at ${String(moved)}, before the piped reach confirmation's ${opening} at ${String(opened)}`,
  );
  const { notBefore } = reach;
  expect(
    (!required && notBefore === undefined) || isText(notBefore),
    "the run recorded no time before the piped reach confirmation",
  );
  expect(
    notBefore === undefined ||
      Date.parse(String(opened)) >= Date.parse(notBefore),
    `the piped reach confirmation's receipt ${opening} was created at ${String(opened)}, before the run confirmed at ${String(notBefore)}`,
  );
};

/**
 * The receipts the Node holds: for each receipted method, the count the
 * run made, one of them under the control's command; each control's and
 * the piped confirmation's receipt is its own live row (`controlReceipt`,
 * `openingReceipt`), no two of them one; for each method a known defect
 * fails, the one its journal-first write leaves, or a served create's own
 * (`defectReceiptHeld`).
 * @param {ReadonlyMap<string, Answer>} controls @param {Run} run
 * @param {boolean} required whether the record must hold format 2's fields (`formatRequired`)
 */
const receiptsHeld = (controls, run, required) => {
  const listed = /** @type {ReadonlyArray<Listed>} */ (allReceipts());
  const wanted = targetsOf(controls, run);
  receiptsCounted(listed, controls);
  const ids = Object.keys(RECEIPTED).map((method) =>
    controlReceipt(listed, controls.get(method) ?? {}, {
      current: required,
      method,
      target: /** @type {Target} */ (wanted[method]),
    }),
  );
  const sent = new Set([...controls.values()].map((control) => control.sent));
  const opening = openingReceipt(listed, run, { required, sent });
  const twice = repeated([...ids, opening]);
  expect(
    twice === undefined,
    `the Node's receipt ${String(twice)} answers more than one of the run's changes`,
  );
  listedOnce(listed, [...ids, opening].map(String));
  reachInOrder(listed, run, {
    control: String(ids[Object.keys(RECEIPTED).indexOf("node.reach.confirm")]),
    opening: String(opening),
    required,
  });
  defectsHeld(listed, controls, required);
};

/**
 * For each receipted method, the count of receipts the run made, one of
 * them under the control's command.
 * @param {ReadonlyArray<Listed>} listed @param {ReadonlyMap<string, Answer>} controls
 */
const receiptsCounted = (listed, controls) => {
  Object.entries(RECEIPTED).forEach(([method, count]) => {
    const found = listed.filter((item) => item.method === method);
    expect(
      found.length === count,
      `the Node holds ${String(found.length)} ${method} receipt(s), not the run's ${String(count)}`,
    );
    const sent = String(controls.get(method)?.sent);
    expect(
      found.some(
        (item) => item.commandId === sent && item.state === "succeeded",
      ),
      `the Node holds no succeeded ${method} receipt of the control's command ${sent}`,
    );
  });
};

/**
 * Reach now: listening on the control's bind, and the Node's sockets
 * beyond loopback that bind and no other, its API among them.
 * @param {Readonly<{ api: string; controlBind: string }>} binds
 */
const reachHeld = ({ api, controlBind }) => {
  const reach = /** @type {{ bind?: Fields; state?: unknown }} */ (
    read("node", "reach", "show")
  );
  const shown = `${String(reach.bind?.address)}:${String(reach.bind?.port)}`;
  expect(
    reach.state === "listening" && shown === controlBind,
    `reach is ${String(reach.state)} on ${shown}, not listening on the control's ${controlBind}`,
  );
  const { pid } = /** @type {{ pid?: unknown }} */ (read("status"));
  const sockets = listeningSockets(
    Number(pid),
    environment("MAIA_BENCH_PROC") ?? "/proc",
  );
  const beyond = sockets.filter((socket) => !isLoopback(socket));
  expect(
    sockets.includes(api) &&
      JSON.stringify(beyond) === JSON.stringify([controlBind]),
    `the Node listens on ${JSON.stringify(sockets)}, not its API ${api} and beyond loopback ${controlBind} alone`,
  );
};

/** Neither the Invocation probes nor their baseline showed a value the run sent. @param {Run} run */
const noValueShown = ({ baseline, invocation }) => {
  expect(
    [baseline, invocation?.listener, invocation?.loopback].every(
      (answer) => answer?.valueShown === false,
    ),
    "the Invocation probe or its baseline showed a value the run sent",
  );
};

/**
 * Run against the Node of the listener story: the listener refused every
 * `loopbackOnly` method and the Invocation attachment; loopback served the
 * same requests, but for the weaker control, pinned, and a known defect,
 * pinned unless served, and refused the attachment at its credential check; and the Node
 * holds the controls' effects alone.
 */
verify(import.meta.url, () => {
  const run = recorded();
  const required = formatRequired(run);
  const binds = partsOf(run);
  listenerOpened(run, binds.bind, required);
  invocationRefused(run.invocation);
  noValueShown(run);
  const probes = oncePerMethod(run.probes, "listener");
  probes.forEach(probeRefused);
  const controls = oncePerMethod(run.controls, "loopback");
  controlsServed(controls);
  commandsAlike(probes, controls);
  connectionsHeld(controls);
  registeredHeld(controls);
  pairingHeld(controls);
  sessionHeld(run, controls);
  receiptsHeld(controls, run, required);
  reachHeld(binds);
});
