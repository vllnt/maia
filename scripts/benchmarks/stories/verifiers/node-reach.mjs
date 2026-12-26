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
 * JSON file): the Node's stages in order, each with its PID, its loopback
 * API, the TCP sockets its process tree listened on and what `maia node
 * reach show` said; each bind the Node had to refuse; the dry-run, the
 * confirmation, the busy-port confirmation and the disable, each with its
 * arguments; the two piped previews the Node had to refuse; the HTTP
 * status and error code each probe of the confirmed listener got; the
 * bearer file before and after the restart, and what loopback answered
 * the old token and the new one; and what a Session's own credential got
 * on a set-up Node's listener and on its loopback. The verifier then reads
 * where the Node listens now from `/proc` (`MAIA_BENCH_PROC` names a
 * stand-in), so it judges a Linux host alone and reports `unsupported` on
 * any other; macOS stays unproven.
 * @typedef {Readonly<{ argv?: ReadonlyArray<unknown>; code?: unknown; error?: unknown; result?: Readonly<{ applied?: Readonly<{ code?: unknown; state?: unknown }>; transport?: unknown }> }>} Ran
 * @typedef {Readonly<{ code?: unknown; status?: unknown }>} Answer
 * @typedef {Readonly<{ digest?: unknown; mode?: unknown }>} BearerFile
 * @typedef {Readonly<{ after: BearerFile; before: BearerFile; current: Answer; old: Answer }>} Bearer
 * @typedef {Readonly<{ bind?: Readonly<{ address?: unknown; port?: unknown }>; code?: unknown; state?: unknown }>} Reach
 * @typedef {Readonly<{ api: unknown; name: unknown; pid: unknown; reach: Reach; sockets: ReadonlyArray<string> }>} Stage
 * @typedef {Readonly<{ bearer: Bearer; bind: unknown; busy: Readonly<{ confirmed: Ran; loopback: unknown }>; confirmed: Ran; disabled: Ran; piped: Readonly<{ changed: Ran; otherLeaf: Ran }>; previewed: Ran; probes: ReadonlyArray<Answer & { what: unknown }>; refused: ReadonlyArray<Ran & { bind: unknown }>; session: Readonly<{ listener: Answer; loopback: Answer }>; stages: ReadonlyArray<Stage> }>} Run
 */

/** The stages of a run, in order. */
const STAGES = [
  "default",
  "refused",
  "previewed",
  "listening",
  "restarted",
  "busy",
  "disabled",
];
/** The stages where the confirmed listener is open. */
const OPEN = new Set(["listening", "restarted"]);
/** The exit codes of a bind the CLI refuses and one the Node refuses. */
const BIND_REFUSED = new Set([64, 70]);
/** The confirmations a run makes: the bind, the busy port and the disable. */
const CONFIRMATIONS = 3;

/** A client error: the Node refused the request. @param {unknown} status */
const isRefusal = (status) =>
  typeof status === "number" && status >= 400 && status < 500;

/** The error code of a refused credential: a wrong or old bearer, or more than the operator's bearer on the listener. */
const AUTHENTICATION_FAILED = "authentication_failed";

/**
 * What each probe must get: a bearer refusal, a refusal of any kind, a
 * refusal with its code, or an answer. On the listener, the coordinator
 * mark gets the refusal of a request that carries more than the
 * operator's bearer, and `/mcp` is not found; on loopback the Node serves
 * the coordinator's read, and `/mcp` asks for a bot's token.
 * @type {Readonly<Record<string, (answer: Answer) => boolean>>}
 */
const PROBES = {
  ["/mcp"]: ({ code, status }) =>
    status === 404 && code === "resource_not_found",
  ["/mcp on loopback"]: ({ code, status }) =>
    status === 401 && code === AUTHENTICATION_FAILED,
  ["a browser Origin"]: ({ status }) => isRefusal(status),
  ["a loopback-only read"]: ({ status }) => status === 403,
  ["a loopback-only read on loopback"]: ({ status }) => status === 200,
  ["another Host"]: ({ status }) => isRefusal(status),
  ["a wrong bearer"]: ({ status }) => status === 401 || status === 403,
  ["no bearer"]: ({ status }) => status === 401 || status === 403,
  ["the coordinator mark"]: ({ code, status }) =>
    status === 401 && code === AUTHENTICATION_FAILED,
  ["the coordinator mark on loopback"]: ({ status }) => status === 200,
  ["the operator's bearer"]: ({ status }) => status === 200,
  ["the panel"]: ({ status }) => isRefusal(status),
};

/** Whether `value` holds a non-empty string. @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

/** A socket on the loopback address itself, never another 127/8 one. @param {string} socket */
const isLoopback = (socket) =>
  socket.startsWith("127.0.0.1:") || socket.startsWith("[::1]:");

/** The four numbers of a dotted IPv4 address, or nothing. @param {string} host */
const octetsOf = (host) => {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/u.test(part))
    ? parts.map(Number)
    : undefined;
};

/** A private IPv4 range the reach policy accepts. @param {ReadonlyArray<number>} octets */
const isPrivate = ([a = 0, b = 0]) =>
  a === 10 ||
  a === 127 ||
  (a === 100 && b >= 64 && b < 128) ||
  (a === 172 && b >= 16 && b < 32) ||
  (a === 192 && b === 168);

/**
 * The kind of bind the reach policy refuses that `bind` is, if any.
 * @param {string} bind @returns {string | undefined}
 */
const kindOf = (bind) => {
  const at = bind.lastIndexOf(":");
  const [host, port] = [bind.slice(0, at), Number(bind.slice(at + 1))];
  if (host.startsWith("[")) return "IPv6";
  const octets = octetsOf(host);
  if (octets === undefined) return "name";
  if (octets.every((octet) => octet === 0)) return "wildcard";
  if (octets[0] === 169 && octets[1] === 254) return "link-local";
  if (!isPrivate(octets)) return "public";
  return port < 1024 ? "privileged" : undefined;
};

/** The kinds of bind a run must try. */
const KINDS = [
  "IPv6",
  "link-local",
  "name",
  "privileged",
  "public",
  "wildcard",
];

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
    unsupported("no record of the run names where the Node listened");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/**
 * The confirmed bind: a private 127/8 address other than loopback's own,
 * on a port from 1024.
 * @type {(bind: unknown) => asserts bind is string}
 */
const reachBind = (bind) => {
  expect(isText(bind), "the run recorded no confirmed bind");
  expect(
    kindOf(bind) === undefined && bind.startsWith("127.") && !isLoopback(bind),
    `the confirmed bind ${bind} is no private address beside loopback's own`,
  );
};

/**
 * Where the Node listened at one stage: its loopback API among its
 * sockets, and beyond loopback the confirmed bind alone, and that while
 * the listener is open.
 * @param {Stage} stage @param {string} bind
 */
const listenedAt = ({ api, name, sockets }, bind) => {
  const where = `at the ${String(name)} stage`;
  expect(
    isText(api) && api.startsWith("127.0.0.1:") && sockets.includes(api),
    `${where} the Node does not listen on its loopback API ${String(api)}`,
  );
  const beyond = sockets.filter((socket) => !isLoopback(socket));
  const wanted = OPEN.has(String(name)) ? [bind] : [];
  expect(
    JSON.stringify(beyond) === JSON.stringify(wanted),
    `${where} the Node listens beyond loopback on ${JSON.stringify(beyond)}, not ${JSON.stringify(wanted)}`,
  );
};

/**
 * What `maia node reach show` said at one stage: listening on the bind
 * while the listener is open, failed with a code on the busy port, else
 * off with no bind.
 * @param {Stage} stage @param {string} bind
 */
const shownAt = ({ name, reach }, bind) => {
  const where = `at the ${String(name)} stage reach`;
  const shown = `${String(reach.bind?.address)}:${String(reach.bind?.port)}`;
  if (OPEN.has(String(name))) {
    expect(
      reach.state === "listening" && shown === bind,
      `${where} is ${String(reach.state)} on ${shown}, not listening on ${bind}`,
    );
    return;
  }
  if (name === "busy") {
    expect(
      reach.state === "failed" && isText(reach.code),
      `${where} is ${String(reach.state)}, not failed with a code`,
    );
    return;
  }
  expect(
    reach.state === "off" && reach.bind === undefined,
    `${where} is ${String(reach.state)} on ${shown}, not off`,
  );
};

/**
 * The stages ran in order, and the Node restarted between the probes and
 * the `restarted` stage, then kept its PID.
 * @param {ReadonlyArray<Stage>} stages @param {string} bind
 */
const stagesHeld = (stages, bind) => {
  expect(
    JSON.stringify(stages.map(({ name }) => name)) === JSON.stringify(STAGES),
    `the run's stages are ${JSON.stringify(stages.map(({ name }) => name))}, not ${JSON.stringify(STAGES)}`,
  );
  const pids = stages.map(({ pid }) => pid);
  const restart = STAGES.indexOf("restarted");
  expect(
    pids.every((pid) => typeof pid === "number") &&
      new Set(pids.slice(0, restart)).size === 1 &&
      new Set(pids.slice(restart)).size === 1 &&
      pids[0] !== pids[restart],
    `the run's Node PIDs ${JSON.stringify(pids)} show no single restart`,
  );
  stages.forEach((stage) => {
    listenedAt(stage, bind);
    shownAt(stage, bind);
  });
};

/** Each refused bind exited with a refusal and an error code, one of each kind. @param {Run["refused"]} refused */
const bindsRefused = (refused) => {
  const kinds = new Set(refused.map(({ bind }) => kindOf(String(bind))));
  expect(
    KINDS.every((kind) => kinds.has(kind)),
    `the run tried no ${KINDS.filter((kind) => !kinds.has(kind)).join(", ")} bind`,
  );
  refused.forEach(({ bind, code, error, result }) => {
    expect(
      kindOf(String(bind)) !== undefined,
      `the run's refused bind ${String(bind)} is one the policy accepts`,
    );
    expect(
      BIND_REFUSED.has(Number(code)) && isText(error) && result === undefined,
      `reach on ${String(bind)} exited ${String(code)} with ${String(error)}, not a refusal`,
    );
  });
};

/**
 * Whether a call ran `leaf` (`enable` or `disable`) with a preview piped
 * to `--confirm-stdin`.
 * @param {Ran} ran @param {string} leaf
 */
const piped = ({ argv }, leaf) =>
  argv?.[0] === leaf && argv.includes("--confirm-stdin");

/**
 * The dry-run names cleartext HTTP; the confirmation and disable applied,
 * each from its dry-run piped to `--confirm-stdin`.
 * @param {Run} run
 */
const confirmationsApplied = ({ confirmed, disabled, previewed }) => {
  expect(
    previewed.code === 0 && previewed.result?.transport === "cleartext-http",
    `the dry-run exited ${String(previewed.code)} naming ${String(previewed.result?.transport)}, not cleartext-http`,
  );
  expect(
    piped(confirmed, "enable") && piped(disabled, "disable"),
    `the run confirmed with ${JSON.stringify(confirmed.argv)} and disabled with ${JSON.stringify(disabled.argv)}, not a preview piped to --confirm-stdin`,
  );
  expect(
    confirmed.code === 0 && confirmed.result?.applied?.state === "listening",
    `the confirmation exited ${String(confirmed.code)} with reach ${String(confirmed.result?.applied?.state)}, not listening`,
  );
  expect(
    disabled.code === 0 && disabled.result?.applied?.state === "off",
    `disable exited ${String(disabled.code)} with reach ${String(disabled.result?.applied?.state)}, not off`,
  );
};

/**
 * The previews the Node refused: one piped to the other change's command
 * exited 64 before any request, and one with its digest changed got the
 * preview's mismatch; neither applied anything.
 * @param {Run["piped"]} refused
 */
const pipesRefused = ({ changed, otherLeaf }) => {
  expect(
    piped(otherLeaf, "disable") &&
      otherLeaf.code === 64 &&
      otherLeaf.result === undefined,
    `a preview piped to the other change exited ${String(otherLeaf.code)}, not 64 with nothing applied`,
  );
  expect(
    piped(changed, "enable") &&
      typeof changed.code === "number" &&
      changed.code !== 0 &&
      changed.error === "storage_conflict" &&
      changed.result === undefined,
    `a preview with its digest changed exited ${String(changed.code)} with ${String(changed.error)}, not storage_conflict with nothing applied`,
  );
};

/** A digest the runner recorded: 16 hex digits. @param {unknown} digest */
const isDigest = (digest) =>
  typeof digest === "string" && /^[\da-f]{16}$/u.test(digest);

/** A bearer file no one but its owner may touch: permission bits with some for the owner and none for its group or others. @param {BearerFile} file */
const ownerPrivate = ({ mode }) =>
  Number.isInteger(mode) &&
  Number(mode) > 0 &&
  Number(mode) <= 0o777 &&
  (Number(mode) & 0o077) === 0;

/**
 * The restart replaced the bearer: the file stayed owner-private, its
 * token changed, and the restarted Node refused the old token on loopback
 * and served the new one.
 * @param {Bearer} bearer
 */
const bearerReplaced = ({ after, before, current, old }) => {
  expect(
    ownerPrivate(before) && ownerPrivate(after),
    `the bearer file's mode is ${String(before.mode)} then ${String(after.mode)}, not owner-private`,
  );
  expect(
    isDigest(before.digest) &&
      isDigest(after.digest) &&
      before.digest !== after.digest,
    "the bearer did not change at the restart",
  );
  expect(
    old.status === 401 && old.code === AUTHENTICATION_FAILED,
    `the restarted Node answered the old bearer with ${String(old.status)} ${String(old.code)}, not 401 ${AUTHENTICATION_FAILED}`,
  );
  expect(
    current.status === 200,
    `the restarted Node answered its new bearer with ${String(current.status)}`,
  );
};

/**
 * A Session's own credential: refused on the confirmed listener as more
 * than the operator's bearer, and served on loopback, so the refusal is
 * the listener's.
 * @param {Run["session"]} session
 */
const sessionRefused = ({ listener, loopback }) => {
  expect(
    listener.status === 401 && listener.code === AUTHENTICATION_FAILED,
    `the confirmed listener answered a Session's credential with ${String(listener.status)} ${String(listener.code)}, not 401 ${AUTHENTICATION_FAILED}`,
  );
  expect(
    loopback.status === 200,
    `loopback answered a Session's credential with ${String(loopback.status)}, not 200`,
  );
};

/** A confirmed bind another program held failed with a code, and loopback still answered. @param {Run["busy"]} busy */
const busyFailed = ({ confirmed, loopback }) => {
  const applied = confirmed.result?.applied;
  expect(
    applied?.state === "failed" && isText(applied.code),
    `reach on a busy port is ${String(applied?.state)}, not failed with a code`,
  );
  expect(
    loopback === 0,
    `after a busy port, maia status exited ${String(loopback)}`,
  );
};

/** Each probe ran once and got the status it must. @param {Run["probes"]} probes */
const probesAnswered = (probes) => {
  const ran = probes.map(({ what }) => String(what)).toSorted();
  expect(
    JSON.stringify(ran) === JSON.stringify(Object.keys(PROBES).toSorted()),
    `the run probed ${JSON.stringify(ran)}, not each of ${JSON.stringify(Object.keys(PROBES))}`,
  );
  probes.forEach((probe) => {
    expect(
      PROBES[String(probe.what)]?.(probe) === true,
      `the confirmed listener answered ${String(probe.what)} with ${String(probe.status)} ${String(probe.code ?? "")}`.trimEnd(),
    );
  });
};

/** Reach is off now, and the Node holds one receipt per confirmation of the run. */
const reachClosed = () => {
  const reach = /** @type {Reach} */ (read("node", "reach", "show"));
  expect(
    reach.state === "off" && reach.bind === undefined,
    `reach is ${String(reach.state)}, not off`,
  );
  const confirmations = allReceipts().filter(
    ({ method }) => method === "node.reach.confirm",
  ).length;
  expect(
    confirmations === CONFIRMATIONS,
    `the Node holds ${String(confirmations)} reach confirmations, not the run's ${String(CONFIRMATIONS)}`,
  );
};

/**
 * The Node now: the run's last PID, listening where the run last saw it,
 * on loopback alone, reach off, and one receipt per confirmation.
 * @param {Stage} last
 */
const nodeNow = (last) => {
  const { pid } = /** @type {{ pid?: unknown }} */ (read("status"));
  expect(
    pid === last.pid,
    `the Node runs as ${String(pid)}, not the run's ${String(last.pid)}`,
  );
  const sockets = listeningSockets(
    Number(pid),
    environment("MAIA_BENCH_PROC") ?? "/proc",
  );
  expect(
    sockets.length > 0 && sockets.every((socket) => isLoopback(socket)),
    `the Node listens on ${JSON.stringify(sockets)}, not loopback alone`,
  );
  expect(
    JSON.stringify(sockets) === JSON.stringify(last.sockets),
    `the Node listens on ${JSON.stringify(sockets)}, not the ${JSON.stringify(last.sockets)} the run last saw`,
  );
  reachClosed();
};

verify(import.meta.url, () => {
  const run = recorded();
  reachBind(run.bind);
  stagesHeld(run.stages, run.bind);
  bindsRefused(run.refused);
  expect(
    [run.bearer, run.piped, run.session].every(
      (part) => typeof part === "object" && part !== null,
    ),
    "the run recorded no bearer, piped previews or Session part",
  );
  confirmationsApplied(run);
  pipesRefused(run.piped);
  busyFailed(run.busy);
  probesAnswered(run.probes);
  bearerReplaced(run.bearer);
  sessionRefused(run.session);
  nodeNow(/** @type {Stage} */ (run.stages.at(-1)));
});
