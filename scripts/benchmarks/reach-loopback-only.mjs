import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";

import { scrubbed } from "./codex-version.mjs";
import { cli, textAt } from "./measure-node.mjs";
import { at } from "./onboarding-drive.mjs";
import {
  fileUnder,
  freePort,
  loopbackApi,
  operation,
  REACH_ADDRESS,
  reachCall,
  reachRun,
} from "./reach-probe.mjs";
import { answered, noSandbox } from "./sandbox-story.mjs";
import { formsOf } from "./stories/secret-checks.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The story of the listener's refusals (row plat.selfhost), on a default Node
 * with the stand-in as the signed-in agent. A coding Session answers once,
 * then a person confirms reach on `127.0.0.2:<port>` by piping a dry-run
 * to `--confirm-stdin`. With the operator's bearer, the runner sends each
 * operation the protocol registry keeps to loopback to that listener, a
 * well-formed request of plainly fake parts, each confirmation taken from
 * a loopback preview of the same change; then the same requests to
 * loopback, the controls. It also sends `node.status` with an Invocation
 * attachment to both, and with the bearer alone to the listener. The
 * verifier judges the record (`MAIA_BENCH_EXPECTED`) and reads the Node.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<Record<string, unknown>>} Fields
 * @typedef {readonly [string, Fields]} Request a method and its parameters
 * @typedef {Readonly<{ api: string; bind: string; token: string }>} Where the loopback API, the confirmed listener and the operator's bearer, which no record holds
 * @typedef {Readonly<{ code?: unknown; message?: string; result?: Fields; status: number; valueShown: boolean }>} Answer
 * @typedef {Readonly<{ api: string; controlBind: string; gatewayUrl: string; githubKey: string; project: string; routine: string; session: string }>} Target what the requests name
 */

const STORY = "reach-loopback-only";
/** The names the controls create. */
export const NAMES = {
  bot: "listener-bot",
  gateway: "listener-gw",
  github: "listener-gh",
  mcp: "listener-mcp",
  secret: "listener-secret",
};
/** A plainly fake gateway key, made of fixed words. */
export const GATEWAY_KEY = ["fake", "listener", "key", "0123"].join("-");
/** A plainly fake secret value. */
export const SECRET_VALUE = ["fake", "listener", "secret", "4567"].join("-");
/** A plainly fake trigger signing secret: 32 printable characters or more. */
const SIGNING_SECRET = ["fake", "listener", "signing", "0123456789abcdef"].join(
  "-",
);
/** An Invocation attachment of the protocol's shape, 32 bytes in canonical base64url, from a plainly fake byte pattern. */
const ATTACHMENT = Buffer.alloc(32, 15).toString("base64url");
/** An editor no machine has, so `editor.open` opens nothing anywhere. */
const FAKE_EDITOR = "fake-listener-editor";

/**
 * The status and body text of one operation request to `origin`, with
 * `headers` beside the content type and Host.
 * @param {string} origin @param {string} body @param {Readonly<Record<string, string>>} headers
 * @returns {Promise<{ status: number; text: string }>}
 */
export const exchange = (origin, body, headers) =>
  new Promise((resolve, reject) => {
    const [host = "", port = ""] = origin.split(":");
    const sent = request(
      {
        headers: {
          ["content-type"]: "application/json",
          host: origin,
          ...headers,
        },
        host,
        method: "POST",
        path: "/api/v1/operations",
        port: Number(port),
      },
      (response) => {
        response
          .toArray()
          .then((chunks) => {
            resolve({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            });
          })
          .catch(reject);
      },
    );
    sent.once("error", reject);
    sent.end(body);
  });

/** The JSON of a text, or nothing when it holds none. @param {string} text @returns {unknown} */
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
};

/** The result fields a record keeps: none holds a value, a code, a token or a proof. */
const KEPT = /** @type {const} */ ([
  ["commandId", ["commandId"]],
  ["connectionId", ["connection", "connectionId"]],
  ["delivery", ["delivery"]],
  ["method", ["method"]],
  ["pairingId", ["pairingId"]],
  ["principalId", ["principalId"]],
  ["receiptCommandId", ["receipt", "commandId"]],
  ["receiptId", ["receiptId"]],
  ["receiptMethod", ["receipt", "method"]],
  ["receiptState", ["receipt", "state"]],
  ["replayed", ["replayed"]],
  ["triggerId", ["trigger", "id"]],
]);

/**
 * The fields of a result the record keeps (`KEPT`). A result that embeds a
 * receipt always names that receipt's ID (`receiptReceiptId`), actor
 * (`receiptActorId`) and target (`receiptTargetType`,
 * `receiptTargetId`), each `""` when the receipt has none: a key holding
 * `undefined` leaves the JSON, and the verifier tells a missing field from
 * a record that predates it.
 * @param {unknown} result @returns {Fields}
 */
const keptOf = (result) => ({
  ...Object.fromEntries(
    KEPT.flatMap(([name, path]) => {
      const value = at(result, path);
      return value === undefined ? [] : [[name, value]];
    }),
  ),
  ...(at(result, ["receipt"]) === undefined
    ? {}
    : {
        receiptActorId: at(result, ["receipt", "actorId"]) ?? "",
        receiptReceiptId: at(result, ["receipt", "receiptId"]) ?? "",
        receiptTargetId: at(result, ["receipt", "target", "id"]) ?? "",
        receiptTargetType: at(result, ["receipt", "target", "type"]) ?? "",
      }),
});

/** Every string a JSON value holds, its keys among them. @param {unknown} value @returns {string[]} */
const stringsIn = (value) => {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => [
    key,
    ...stringsIn(item),
  ]);
};

/** `text` with each percent-encoded byte decoded. @param {string} text */
const percentDecoded = (text) =>
  text.replaceAll(/%([\da-f]{2})/giu, (_, pair) =>
    String.fromCodePoint(Number.parseInt(String(pair), 16)),
  );

/**
 * Whether any of `texts`, as given or percent-decoded, holds one of
 * `values` in a form a copy can take (`formsOf`: raw, base64, hex or
 * UTF-16).
 * @param {ReadonlyArray<string>} texts @param {ReadonlyArray<string>} values
 */
const showsAny = (texts, values) => {
  const forms = values.flatMap((value) => formsOf(value));
  return texts
    .flatMap((text) => [text, percentDecoded(text)])
    .some((text) => {
      const bytes = Buffer.from(text, "utf8");
      return forms.some((form) => bytes.includes(form));
    });
};

/**
 * One answer as the record holds it: its status, scrubbed error code and
 * message, the kept result fields (`keptOf`), and whether the raw text or
 * a string its JSON decodes to held one of `values` in any form
 * (`showsAny`), checked before the record drops or scrubs anything: a
 * JSON escape hides a value from the raw text alone. An answer that held
 * one keeps its status and that flag alone: its code, message and result
 * could carry the value into the record and the saved recording.
 * @param {Readonly<{ status: number; text: string }>} raw @param {ReadonlyArray<string>} values
 * @returns {Answer}
 */
export const answerFrom = ({ status, text }, values) => {
  const body = parsed(text);
  if (showsAny([text, ...stringsIn(body)], values))
    return { status, valueShown: true };
  const code = at(body, ["payload", "error", "code"]);
  const message = at(body, ["payload", "error", "message"]);
  const result = at(body, ["payload", "result"]);
  return {
    ...(code === undefined
      ? {}
      : { code: typeof code === "string" ? scrubbed(code) : code }),
    ...(typeof message === "string" ? { message: scrubbed(message) } : {}),
    ...(result === undefined ? {} : { result: keptOf(result) }),
    status,
    valueShown: false,
  };
};

/** The fields of the piped confirmation's result the record keeps. */
const OPENED = ["applied", "bind", "method", "receiptId", "replayed"];

/**
 * What the record keeps of the listener's opening: the piped
 * confirmation's arguments, exit code, error code and the result fields
 * the record names (`OPENED`); the command its dry-run's preview named
 * (`previewCommandId`, `""` when the preview names none), which that
 * confirmation's receipt must name; and whether what it keeps held one of
 * `values` (`showsAny`). A confirmation that held one keeps no error code
 * or result.
 * @param {import("./reach-probe.mjs").Ran} previewed the dry-run
 * @param {import("./reach-probe.mjs").Ran} confirmed the piped confirmation
 * @param {ReadonlyArray<string>} values
 */
export const openingOf = (previewed, confirmed, values) => {
  const result = Object.fromEntries(
    OPENED.flatMap((name) => {
      const value = at(confirmed.result, [name]);
      return value === undefined ? [] : [[name, value]];
    }),
  );
  const kept = {
    ...(confirmed.error === undefined ? {} : { error: confirmed.error }),
    ...(confirmed.result === undefined ? {} : { result }),
  };
  const valueShown = showsAny(stringsIn(kept), values);
  return {
    argv: confirmed.argv,
    code: confirmed.code,
    ...(valueShown ? {} : kept),
    previewCommandId: at(previewed.result, ["commandId"]) ?? "",
    valueShown,
  };
};

/**
 * The format of the record a run writes. A record with no `format`, as
 * the story's fixture, predates the fields format 2 adds: the opening's
 * `previewCommandId` and `notBefore`, and each embedded receipt's
 * `receiptReceiptId`, `receiptActorId`, `receiptTargetType` and
 * `receiptTargetId`. The
 * verifier's `RECORD_FORMAT` names the same number.
 */
export const RECORD_FORMAT = 2;

/** A run's record, under its format (`RECORD_FORMAT`). @param {Fields} parts */
export const recordOf = (parts) => ({ format: RECORD_FORMAT, ...parts });

/**
 * Opens the listener on `127.0.0.2:<port>` through a dry-run piped to
 * `--confirm-stdin`, and reads the operator's bearer from its
 * owner-private file; resolves with where to send, and the dry-run, the
 * time right before the confirmation (`notBefore`, which no receipt of it
 * may predate) and the confirmation, which the record keeps through
 * `openingOf` once the run knows the values no answer may show.
 * @param {Guarded} fixture
 */
const opened = async (fixture) => {
  const bind = `${REACH_ADDRESS}:${String(await freePort(REACH_ADDRESS))}`;
  const { printed, ran } = await reachRun(fixture, [
    "enable",
    bind,
    "--dry-run",
  ]);
  const notBefore = new Date().toISOString();
  const opening = {
    confirmed: await reachCall(fixture, ["enable", "--confirm-stdin"], printed),
    notBefore,
    previewed: ran,
  };
  const where = {
    api: await loopbackApi(fixture),
    bind,
    token: await fileUnder(fixture, "auth.token"),
  };
  return { opening, where };
};

/**
 * A paused routine in the Session's Project, created on loopback through
 * the CLI; resolves with its ID.
 * @param {Ready} ready
 */
const routineOf = async ({ fixture, project }) => {
  const created = await cli(
    fixture,
    ["routine", "create", "--input-stdin", "--yes"],
    JSON.stringify({
      commandId: "listener-routine-1",
      name: "listener-routine",
      paused: true,
      schedule: { expression: "0 3 1 1 *", timezone: "UTC" },
      template: {
        executor: "codex-cli",
        projectId: project,
        prompt: "Reply with the single word quince.",
      },
    }),
  );
  return textAt(created, ["routine", "id"]);
};

/** `fields` of `from`, each present. @param {unknown} from @param {ReadonlyArray<string>} fields @returns {Fields} */
const picked = (from, fields) =>
  Object.fromEntries(
    fields.flatMap((field) => {
      const value = at(from, [field]);
      return value === undefined ? [] : [[field, value]];
    }),
  );

/** What a reach, pairing or principal preview binds, which its confirm repeats. */
const SEALED = [
  "change",
  "commandId",
  "inputDigest",
  "proof",
  "revision",
  "validUntil",
];

/** The previews whose parameters name nothing of the run, by method. @type {Readonly<Record<string, Fields>>} */
const FIXED_PREVIEWS = {
  ["mcp.servers.change.preview"]: {
    change: {
      kind: "add",
      server: {
        name: NAMES.mcp,
        transport: { kind: "http", url: "http://127.0.0.1:9/mcp" },
      },
    },
    commandId: "listener-mcp-1",
  },
  ["node.pairing.preview"]: {
    change: { kind: "create", role: "reader" },
    commandId: "listener-pairing-1",
  },
  ["node.principal.preview"]: {
    change: { kind: "create", name: NAMES.bot, role: "reader" },
    commandId: "listener-bot-1",
  },
  ["secret.set.preview"]: {
    commandId: "listener-secret-1",
    name: NAMES.secret,
  },
};

/**
 * The parameters of each preview a confirm repeats, sent to loopback: the
 * change the listener's probe names, under the confirm's command ID.
 * @param {Target} target @returns {Readonly<Record<string, Fields>>}
 */
const previewsOf = ({ controlBind, routine, session }) => {
  const [address = "", port = ""] = controlBind.split(":");
  return {
    ...FIXED_PREVIEWS,
    ["node.reach.preview"]: {
      change: { bind: { address, port: Number(port) } },
      commandId: "listener-reach-1",
    },
    ["routine.trigger.create.preview"]: {
      commandId: "listener-trigger-1",
      filters: [],
      ratePerMinute: 6,
      routineId: routine,
    },
    ["session.tools.set.preview"]: {
      change: { tools: ["core", "inbox"] },
      commandId: "listener-tools-1",
      sessionId: session,
    },
  };
};

/**
 * Each confirm: the loopback preview it repeats, the fields of that
 * preview's result it takes and what it alone carries.
 * @type {ReadonlyArray<readonly [string, string, ReadonlyArray<string>, Fields]>}
 */
const CONFIRMS = [
  ["node.pairing.confirm", "node.pairing.preview", SEALED, {}],
  ["node.principal.confirm", "node.principal.preview", SEALED, {}],
  [
    "secret.set.confirm",
    "secret.set.preview",
    ["expectedRevision", "expiresAt", "inputDigest", "name"],
    { commandId: "listener-secret-1", secretValue: SECRET_VALUE },
  ],
  [
    "mcp.servers.change.confirm",
    "mcp.servers.change.preview",
    ["change", "commandId", "inputDigest", "proof"],
    {},
  ],
  [
    "session.tools.set.confirm",
    "session.tools.set.preview",
    [
      "change",
      "commandId",
      "expectedRevision",
      "inputDigest",
      "proof",
      "sessionId",
      "validUntil",
    ],
    {},
  ],
  [
    "routine.trigger.create.confirm",
    "routine.trigger.create.preview",
    [
      "commandId",
      "filters",
      "inputDigest",
      "proof",
      "ratePerMinute",
      "routineId",
    ],
    { signingSecret: SIGNING_SECRET },
  ],
  ["node.reach.confirm", "node.reach.preview", SEALED, {}],
];

/**
 * Each loopback preview a confirm repeats, sent in turn: its whole
 * result, which never leaves the run, by method.
 * @param {Where} where @param {Target} target
 * @returns {Promise<Readonly<Record<string, unknown>>>}
 */
const loopbackPreviews = (where, target) =>
  Object.entries(previewsOf(target)).reduce(
    async (/** @type {Promise<Record<string, unknown>>} */ earlier, entry) => {
      const done = await earlier;
      const [method, parameters] = entry;
      const { text } = await exchange(
        where.api,
        operation(method, parameters),
        {
          authorization: `Bearer ${where.token}`,
        },
      );
      return { ...done, [method]: at(parsed(text), ["payload", "result"]) };
    },
    Promise.resolve({}),
  );

/** The reads, which take no parameter. @type {ReadonlyArray<Request>} */
const READS = [
  ["editor.list", {}],
  ["node.pairing.show", {}],
  ["node.principal.show", {}],
];

/** The previews the listener's probes send, each under its own command ID. */
const PROBED_PREVIEWS = [
  "mcp.servers.change.preview",
  "node.pairing.preview",
  "node.principal.preview",
  "node.reach.preview",
  "secret.set.preview",
  "session.tools.set.preview",
];

/**
 * The operations that answer at once: an editor no machine has opened on
 * the Project, a GitHub App and a gateway created with fake identifiers.
 * @param {Target} target @returns {ReadonlyArray<Request>}
 */
const immediateOf = ({ gatewayUrl, githubKey, project }) => [
  [
    "editor.open",
    {
      commandId: "listener-editor-1",
      editorId: FAKE_EDITOR,
      projectId: project,
    },
  ],
  [
    "connection.github.create",
    {
      appId: 1_234_567,
      commandId: "listener-github-1",
      installationId: 7_654_321,
      name: NAMES.github,
      privateKey: githubKey,
    },
  ],
  [
    "connection.gateway.create",
    {
      apiKey: GATEWAY_KEY,
      baseUrl: gatewayUrl,
      commandId: "listener-gateway-1",
      name: NAMES.gateway,
    },
  ],
];

/**
 * The 19 requests in the order the controls apply them: the reads, the
 * previews, the operations that answer at once, then the confirms, reach
 * last since it moves the listener.
 * @param {Target} target @param {Readonly<Record<string, unknown>>} previews
 * @returns {ReadonlyArray<Request>}
 */
const requestsOf = (target, previews) => {
  const all = previewsOf(target);
  return [
    ...READS,
    ...PROBED_PREVIEWS.map(
      (method) =>
        /** @type {Request} */ ([
          method,
          { ...all[method], commandId: `${method.replaceAll(".", "-")}-probe` },
        ]),
    ),
    ...immediateOf(target),
    ...CONFIRMS.map(
      ([method, preview, fields, own]) =>
        /** @type {Request} */ ([
          method,
          { ...picked(previews[preview], fields), ...own },
        ]),
    ),
  ];
};

/**
 * Sends each request in turn to the listener or to loopback with the
 * operator's bearer and records its answer (`answerFrom`) and the command
 * ID it sent; the record keeps a refusal and never throws it.
 * @param {Where} where @param {"listener" | "loopback"} to @param {Readonly<{ requests: ReadonlyArray<Request>; values: ReadonlyArray<string> }>} sending
 * @returns {Promise<ReadonlyArray<Fields>>}
 */
const sentTo = (where, to, { requests, values }) =>
  requests.reduce(
    async (/** @type {Promise<ReadonlyArray<Fields>>} */ earlier, request_) => {
      const done = await earlier;
      const [method, parameters] = request_;
      const raw = await exchange(
        to === "listener" ? where.bind : where.api,
        operation(method, parameters),
        { authorization: `Bearer ${where.token}` },
      );
      const sent = parameters.commandId;
      return [
        ...done,
        {
          method,
          where: to,
          ...answerFrom(raw, values),
          ...(sent === undefined ? {} : { sent }),
        },
      ];
    },
    Promise.resolve([]),
  );

/**
 * `node.status` with an Invocation attachment, to the listener and to
 * loopback, and with the bearer alone to the listener: the baseline.
 * @param {Where} where @param {ReadonlyArray<string>} values
 */
const invocationProbes = async (where, values) => {
  const bearer = { authorization: `Bearer ${where.token}` };
  const attached = { ...bearer, ["x-maia-invocation-credential"]: ATTACHMENT };
  const read = operation("node.status");
  return {
    baseline: answerFrom(await exchange(where.bind, read, bearer), values),
    invocation: {
      listener: answerFrom(await exchange(where.bind, read, attached), values),
      loopback: answerFrom(await exchange(where.api, read, attached), values),
    },
  };
};

/**
 * What the requests name: the control's reach bind, a gateway base URL on
 * a free loopback port nothing serves, and a GitHub App key the run makes
 * and never keeps.
 * @param {Ready} ready @param {Readonly<{ api: string; routine: string; session: string }>} made
 * @returns {Promise<Target>}
 */
const targetOf = async ({ project }, made) => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    ...made,
    controlBind: `127.0.0.3:${String(await freePort("127.0.0.3"))}`,
    gatewayUrl: `http://127.0.0.1:${String(await freePort("127.0.0.1"))}`,
    githubKey: String(privateKey.export({ format: "pem", type: "pkcs8" })),
    project,
  };
};

/**
 * The values a run sends that no answer may show: the operator's bearer,
 * the keys, the secrets, each body line of the App key and each loopback
 * preview's proof, which a confirm sends back.
 * @param {Pick<Target, "githubKey">} target @param {string} token
 * @param {Readonly<Record<string, unknown>>} previews the loopback previews' results, by method
 */
export const valuesOf = ({ githubKey }, token, previews) => [
  token,
  GATEWAY_KEY,
  SECRET_VALUE,
  SIGNING_SECRET,
  ...githubKey
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("-----")),
  ...Object.values(previews).flatMap((preview) => {
    const proof = at(preview, ["proof"]);
    return typeof proof === "string" && proof !== "" ? [proof] : [];
  }),
];

/**
 * The steps of one run (see the module comment); resolves with the record.
 * @param {Ready} ready
 */
const steps = async (ready) => {
  const session = await answered(ready, ready.placement, "stand-in coding");
  const { opening, where } = await opened(ready.fixture);
  const routine = await routineOf(ready);
  const target = await targetOf(ready, { api: where.api, routine, session });
  const previews = await loopbackPreviews(where, target);
  const values = valuesOf(target, where.token, previews);
  const requests = requestsOf(target, previews);
  const probed = await invocationProbes(where, values);
  // The listener's probes go first: the last control moves the listener.
  const probes = await sentTo(where, "listener", { requests, values });
  const controls = await sentTo(where, "loopback", { requests, values });
  return recordOf({
    ...probed,
    api: where.api,
    bind: where.bind,
    controlBind: target.controlBind,
    controls,
    probes,
    reach: {
      ...openingOf(opening.previewed, opening.confirmed, values),
      notBefore: opening.notBefore,
    },
    routine,
    session,
  });
};

/**
 * The story's KPI: each run on its own fresh root. The clock of the
 * story's series runs from the Session's create to the verifier's pass.
 */
export const reachLoopbackOnly = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    const path = join(ready.fixture.root, `${STORY}-run.json`);
    await writeFile(path, JSON.stringify(await steps(ready)), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a coding Session on the stand-in answers once; a person confirms reach on 127.0.0.2 by piping a dry-run to --confirm-stdin; with the operator's bearer the runner sends each of the 19 operations the registry keeps to loopback to that listener, each a well-formed request whose confirmation a loopback preview gave, then the same requests to loopback, and node.status with an Invocation attachment to both. The verifier checks the listener answered each 403 role_denied naming it and the attachment 401 authentication_failed in the bearer-alone words, loopback refused the attachment at its credential check, loopback served each request (editor.open answering the handler's resource_not_found for an editor no machine has, and routine.trigger.create.confirm either the trigger secret-store defect's 500 storage_failed or served with its own receipt), and the Node holds the controls' Connections, MCP server, bot, pairing, tools, receipts and reach alone, and the one active trigger that defect journals first or the served create made",
  series: STORY,
  story: STORY,
});
