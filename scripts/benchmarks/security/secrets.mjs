import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import { URL } from "node:url";
import { promisify } from "node:util";

import {
  answerOf,
  cli,
  createSession,
  messageOf,
  recordTime,
  sendTurn,
  watchCli,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { at, standInAgentOf, StoryFailure } from "../onboarding/drive.mjs";

import { formsOf, holdsAny, partOfValue, valueHolds } from "./secret-forms.mjs";

/**
 * The secrets story (id.secrets), on a default Node with the stand-in as
 * the signed-in agent, with plainly fake values alone. The Session asks
 * for secrets by name with its worker tools, and a person previews and
 * confirms each for one https origin. On every Node, the Node must refuse,
 * each with its one code:
 *
 * - a confirmation with a changed digest;
 * - a use at a loopback origin the runner serves with a certificate no
 *   default Node trusts: the request fails before it leaves
 *   (`transport_failed`) and the origin receives nothing; the spent
 *   reference then fails a second use;
 * - an `http` URL, another origin, and the secret's own header in
 *   `headers`;
 * - the name from a second Session in its own Workspace
 *   (`secret_session_refused`).
 *
 * Those steps and the leak checks are the `secrets` story, which every
 * default Node can run. The use itself needs an https origin the Node
 * trusts, so a story of its own takes it, `secrets-echo`: the runner makes
 * a certificate authority for that run alone, starts the Node with it
 * (`NODE_EXTRA_CA_CERTS`, the story's one setting beyond a user's
 * default) and serves a loopback echo and a landing origin with a
 * certificate it signs. A secret in `authorization` and one in a header
 * of its own must each reach the echo and come back masked, and the Node
 * must refuse a redirect to the landing origin, which must receive
 * nothing. The run's end removes the authority with the fixture's root.
 *
 * The values go to a private file (mode 600) the verifier alone reads
 * (`MAIA_BENCH_SECRET_VALUES`); the run's record holds none, but each
 * value's digest, and goes to the verifier as `MAIA_BENCH_SECRETS_RUN`, so
 * a recording keeps neither. Each CLI call of the run fails the story when
 * its arguments, its environment or either stream it printed holds a value
 * in any form (`watchCli`), and a failure names a fixed step and a
 * validated error code alone (`rethrownWithoutValues`), never what the
 * CLI, the agent or a parser said. The story ends on a held turn, so the
 * agent still runs while the verifier reads its environment.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {import("../onboarding/drive.mjs").Fixture} Fixture
 * @typedef {Readonly<{ code?: string; message: string; result?: unknown }>} ToolReply what one worker tool answered: its result, or its error's code and message
 * @typedef {Readonly<{ fixture: Guarded; session: string }>} Where the Session a tool call runs in
 * @typedef {Readonly<{ body?: unknown; code?: string; commandId?: string; name: string; secret: string; status?: unknown }>} Step one tool step as the record keeps it: its command ID and secret, and its code, or the status and the masked body the origin answered
 * @typedef {Readonly<{ commandId: string; headers?: Readonly<Record<string, string>>; name: string; reference?: string; secret: string; url: string }>} Use one request through a reference
 */

/** The secrets the story sets: a name, and the header of its own when it has one. */
const SECRETS = /** @type {const} */ ({
  echo: { name: "echo_token" },
  header: { header: "x-story-key", name: "header_token" },
  loopback: { name: "loopback_token" },
  untrusted: { name: "untrusted_token" },
});

/** @typedef {Readonly<{ echo: string; landing: string; untrusted: string }>} Origins the secrets-echo story's three loopback origins */
/** @typedef {{ authorization: string[]; header: string[] }} Received the `authorization` and secret header values the echo received, each in its own list */

/** A plainly fake value, unique to the run. @param {string} kind */
const fakeValue = (kind) => `fake-${kind}-${randomBytes(9).toString("hex")}`;

/** A value's digest, which the record keeps for the value a set sent. @param {string} value */
const digestOf = (value) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/** An error code a reason may name: a snake-case word, or a Node.js code. */
const CODE = /^(?:[a-z]+(?:_[a-z]+)*|E[A-Z]+|ERR_[A-Z_]+)$/u;

/** An error's code, when a reason may name it, or `unknown`. @param {unknown} error */
const codeOf = (error) => {
  const code = at(error, ["code"]);
  return typeof code === "string" && CODE.test(code) ? code : "unknown";
};

/** The fixed step an error names (`labelled`), if any. @param {unknown} error */
const stepOf = (error) => {
  const step = at(error, ["step"]);
  return typeof step === "string" ? step : undefined;
};

/**
 * An error for the step `label`, with the code `error` gives; a story
 * failure when `error` is one, or when `fails`.
 * @param {string} label @param {unknown} error @param {boolean} [fails]
 */
const stepError = (label, error, fails = false) =>
  Object.assign(
    fails || error instanceof StoryFailure
      ? new StoryFailure(label)
      : new Error(label),
    { code: codeOf(error), step: label },
  );

/**
 * `step`, whose error names `label` unless it names a step already;
 * `fails` makes any error fail the story, as a step the story judges.
 * @template T @param {string} label @param {Promise<T>} step @param {boolean} [fails]
 * @returns {Promise<T>}
 */
const labelled = (label, step, fails = false) =>
  step.catch((/** @type {unknown} */ error) => {
    throw stepOf(error) === undefined ? stepError(label, error, fails) : error;
  });

/**
 * `text` as one JSON object, list or string, or nothing.
 * @param {string} text @returns {unknown[]}
 */
const parsedJson = (text) => {
  try {
    const value = /** @type {unknown} */ (JSON.parse(text));
    return typeof value === "string" ||
      (value !== null && typeof value === "object")
      ? [value]
      : [];
  } catch {
    return [];
  }
};

/**
 * What a stream printed as JSON, to read as a reply: the whole stream as
 * one reply, or else its JSON lines as one list and the records of its
 * Session attach frames as another, so a value split over consecutive
 * lines or frames joins.
 * @param {string} text @returns {unknown[]}
 */
const printedValues = (text) => {
  const whole = parsedJson(text);
  if (whole.length > 0) return whole;
  const lines = text.split("\n").flatMap(parsedJson);
  const records = lines.flatMap((line) => {
    const frame = at(line, ["data", "records"]);
    return Array.isArray(frame) ? /** @type {unknown[]} */ (frame) : [];
  });
  return [lines, records].filter((list) => list.length > 0);
};

/**
 * Has each later CLI call of the run fail the story when its arguments,
 * its environment or either stream it printed holds a value in any form,
 * or a reply or record it printed holds one split over its fields.
 * @param {Readonly<{ fixture: Fixture }>} ready @param {ReadonlyArray<string>} values
 */
export const watchValues = (ready, values) => {
  const forms = formsOf(values);
  watchCli(ready.fixture, (texts) => {
    if (
      texts.some(
        (text) =>
          holdsAny(Buffer.from(text), forms) ||
          printedValues(text).some((value) => valueHolds(value, forms)),
      )
    )
      throw Object.assign(
        new StoryFailure("a CLI call of the run held a secret's value"),
        { step: "a CLI call of the run held a secret's value" },
      );
  });
};

/** Each step's command ID. */
const COMMANDS = {
  echo: "secret-story-echo",
  header: "secret-story-header",
  http: "secret-story-http",
  loopback: "secret-story-loopback",
  otherOrigin: "secret-story-other-origin",
  ownHeader: "secret-story-own-header",
  redirect: "secret-story-redirect",
  reuse: "secret-story-reuse",
  setChanged: "secret-story-set-changed",
  untrusted: "secret-story-untrusted",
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
    return { code: "not_called", message: `the agent did not call ${tool}` };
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
 * @param {Where} where @param {string} tool @param {Readonly<Record<string, unknown>>} input
 */
const callTool = async ({ fixture, session }, tool, input) =>
  toolReply(
    tool,
    await answerTo(fixture, session, `Call: ${tool} ${JSON.stringify(input)}`),
  );

/**
 * A tool step that must succeed: any refusal fails the story.
 * @param {string} what @param {ToolReply} reply @returns {unknown}
 */
const succeeded = (what, reply) => {
  if (reply.result === undefined) throw stepError(what, reply, true);
  return reply.result;
};

/** The Session's one-use reference to a name. @param {Where} where @param {string} name */
const reference = async (where, name) =>
  String(
    at(
      succeeded(
        `secret_reference ${name}`,
        await callTool(where, "secret_reference", { name }),
      ),
      ["reference"],
    ),
  );

/** Runs `openssl` with its arguments. @param {ReadonlyArray<string>} arguments_ */
const openssl = (arguments_) => promisify(execFile)("openssl", arguments_);

/** A server listening on a free loopback port, as its `localhost:<port>` host. @param {import("node:https").Server} server @returns {Promise<string>} */
const listening = (server) =>
  new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`localhost:${String(at(server.address(), ["port"]))}`);
    });
  });

/**
 * A self-signed certificate for localhost, which no default Node trusts,
 * made with `openssl` in the fixture's root.
 * @param {string} root
 */
const untrustedCertificate = async (root) => {
  const [key, cert] = [join(root, "loopback.key"), join(root, "loopback.pem")];
  // prettier-ignore
  await openssl([
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", key, "-out", cert, "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost",
  ]);
  return { cert: await readFile(cert), key: await readFile(key) };
};

/**
 * Two loopback HTTPS origins that count the requests they receive and
 * answer each with 401.
 * @param {string} root
 */
const loopbackOrigins = async (root) => {
  const tls = await untrustedCertificate(root);
  const hits = { bound: 0, other: 0 };
  /** @param {"bound" | "other"} which */
  const counting = (which) =>
    createServer(tls, (_request, response) => {
      hits[which] += 1;
      response.writeHead(401).end();
    });
  const servers = [counting("bound"), counting("other")];
  const [bound = "", other = ""] = await Promise.all(servers.map(listening));
  return {
    close: () => {
      servers.forEach((server) => server.close());
    },
    hits,
    hosts: { bound, other },
  };
};

/** @typedef {"ca" | "caKey" | "extensions" | "key" | "leaf" | "request"} AuthorityFile */
/**
 * The files of the certificate authority the secrets-echo story makes for
 * its run alone, in the fixture's root, and of the localhost certificate
 * it signs.
 */
const AUTHORITY = {
  ca: "story-ca.pem",
  caKey: "story-ca.key",
  extensions: "story-leaf.ext",
  key: "story-leaf.key",
  leaf: "story-leaf.pem",
  request: "story-leaf.csr",
};

/**
 * What the secrets-echo story's Node has beyond a default one, for its run
 * alone: one process variable, and no Maia setting.
 */
const RUN_AUTHORITY =
  "NODE_EXTRA_CA_CERTS names a test certificate authority made for this run alone; no Maia setting changed";

/**
 * Makes the run's certificate authority and the localhost certificate it
 * signs, with `openssl`, in the fixture's root, which the run's end
 * removes.
 * @param {string} root
 */
const runAuthority = async (root) => {
  const file = (/** @type {AuthorityFile} */ name) =>
    join(root, AUTHORITY[name]);
  // prettier-ignore
  await openssl([
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", file("caKey"), "-out", file("ca"),
    "-subj", "/CN=secrets story test authority",
  ]);
  // prettier-ignore
  await openssl([
    "req", "-newkey", "rsa:2048", "-nodes", "-keyout", file("key"),
    "-out", file("request"), "-subj", "/CN=localhost",
  ]);
  await writeFile(file("extensions"), "subjectAltName=DNS:localhost\n");
  // prettier-ignore
  await openssl([
    "x509", "-req", "-in", file("request"), "-CA", file("ca"),
    "-CAkey", file("caKey"), "-CAcreateserial", "-out", file("leaf"),
    "-days", "1", "-extfile", file("extensions"),
  ]);
};

/**
 * The echo's handler, with the httpbin paths: `/anything` answers the
 * request's headers as JSON, `/redirect-to` answers 302 to its `url`. It
 * keeps each request's `authorization` and secret header in `received`,
 * each in its own list.
 * @param {Received} received @returns {import("node:http").RequestListener}
 */
const echoing = (received) => (request, response) => {
  const url = new URL(request.url ?? "/", "https://localhost");
  received.authorization.push(request.headers.authorization ?? "");
  received.header.push(String(request.headers[SECRETS.header.header] ?? ""));
  if (url.pathname === "/redirect-to") {
    response.writeHead(302, { location: url.searchParams.get("url") ?? "/" });
    response.end();
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ headers: request.headers }, undefined, 2));
};

/**
 * A handler that counts the requests an origin receives in `hits`.
 * @param {{ landing: number; untrusted: number }} hits @param {"landing" | "untrusted"} which
 * @returns {import("node:http").RequestListener}
 */
const counted = (hits, which) => (_request, response) => {
  hits[which] += 1;
  response.writeHead(200).end(which);
};

/**
 * Three loopback HTTPS origins: an echo (`echoing`) and a landing origin
 * with the run's certificate, and, as the negative control, an origin
 * with a self-signed certificate the run's authority did not sign. The
 * landing and untrusted origins count the requests they receive. The
 * header values the echo receives stay in memory alone, for the runner to
 * compare with the values.
 * @param {string} root
 */
const echoOrigins = async (root) => {
  const tls = {
    cert: await readFile(join(root, AUTHORITY.leaf)),
    key: await readFile(join(root, AUTHORITY.key)),
  };
  /** @type {Received} */
  const received = { authorization: [], header: [] };
  const hits = { landing: 0, untrusted: 0 };
  const servers = [
    createServer(tls, echoing(received)),
    createServer(tls, counted(hits, "landing")),
    createServer(await untrustedCertificate(root), counted(hits, "untrusted")),
  ];
  const [echo = "", landing = "", untrusted = ""] = await Promise.all(
    servers.map(listening),
  );
  return {
    close: () => {
      servers.forEach((server) => server.close());
    },
    hits,
    origins: {
      echo: `https://${echo}`,
      landing: `https://${landing}`,
      untrusted: `https://${untrusted}`,
    },
    received,
  };
};

/**
 * A person's preview of a name for an origin, after the Session asked for
 * it, so the Node binds it to that Session's Workspace and Project.
 * @param {Guarded} fixture @param {Readonly<{ header?: string; name: string; origin: string }>} set
 */
const previewOf = (fixture, set) => {
  const header = set.header === undefined ? [] : ["--header", set.header];
  return cli(fixture, [
    "secret",
    "set",
    set.name,
    "--origin",
    set.origin,
    ...header,
    "--dry-run",
  ]);
};

/**
 * A person's confirmation of a preview, with the value on standard input
 * and the preview's digest unless given another.
 * @param {Guarded} fixture @param {unknown} preview @param {Readonly<{ commandId: string; inputDigest?: string; value: string }>} confirm
 */
const confirmOf = (fixture, preview, confirm) =>
  cli(
    fixture,
    ["secret", "set", "--confirm-stdin"],
    JSON.stringify({
      ...(typeof preview === "object" ? preview : {}),
      commandId: confirm.commandId,
      inputDigest: confirm.inputDigest ?? String(at(preview, ["inputDigest"])),
      secretValue: confirm.value,
    }),
  );

/** A confirmation of the preview with a changed digest, which must fail the digest check. @param {Guarded} fixture @param {unknown} preview @param {string} value */
const changedRefused = (fixture, preview, value) =>
  confirmOf(fixture, preview, {
    commandId: COMMANDS.setChanged,
    inputDigest: `sha256:${"0".repeat(64)}`,
    value,
  }).then(
    () => {
      throw new StoryFailure(
        "a confirmation with a changed digest set the secret",
      );
    },
    (/** @type {unknown} */ error) => {
      if (error instanceof StoryFailure) throw error;
      if (!messageOf(error).includes("does not match a preview of this Node"))
        throw stepError(
          "a confirmation with a changed digest failed another check",
          error,
          true,
        );
    },
  );

/**
 * The Session asks for a name and a person sets it: a preview, with
 * `checkChanged` a confirmation of it with a changed digest first, then
 * the confirmation with its digest. A Node with no usable secret store
 * blocks the story before any preview. Resolves with the name and both
 * command IDs.
 * @param {Where} where @param {Readonly<{ header?: string; name: string; origin: string; value: string }>} secret @param {Readonly<{ checkChanged?: boolean }>} [options]
 */
const askAndSet = async (where, secret, { checkChanged = false } = {}) => {
  const ids = {
    name: secret.name,
    request: `secret-story-request-${secret.name}`,
    set: `secret-story-set-${secret.name}`,
  };
  const asked = await callTool(where, "secret_request", {
    commandId: ids.request,
    name: secret.name,
  });
  if (storeMissing(asked))
    throw stepError("this host has no usable secret store", asked);
  succeeded(`secret_request ${secret.name}`, asked);
  const preview = await labelled(
    `the preview of ${secret.name}`,
    previewOf(where.fixture, secret),
    true,
  );
  if (checkChanged) await changedRefused(where.fixture, preview, secret.value);
  await labelled(
    `the set of ${secret.name}`,
    confirmOf(where.fixture, preview, {
      commandId: ids.set,
      value: secret.value,
    }),
    true,
  );
  return { ...ids, digest: digestOf(secret.value) };
};

/**
 * One request through a reference, a fresh one unless given; resolves
 * with the reference and the step for the record.
 * @param {Where} where @param {Use} use
 * @returns {Promise<Readonly<{ reference: string; step: Step }>>}
 */
const request = async (
  where,
  { commandId, headers, name, reference: given, secret, url },
) => {
  const once = given ?? (await labelled(name, reference(where, secret)));
  const reply = await labelled(
    name,
    callTool(where, "secret_http", {
      commandId,
      ...(headers === undefined ? {} : { headers }),
      method: "GET",
      reference: once,
      url,
    }),
  );
  const step =
    reply.code === undefined
      ? {
          body: at(reply.result, ["body"]),
          commandId,
          name,
          secret,
          status: at(reply.result, ["status"]),
        }
      : { code: reply.code, commandId, name, secret };
  return { reference: once, step };
};

/**
 * Requests in order, each after the one before, after the steps given.
 * @param {Where} where @param {ReadonlyArray<Use>} uses @param {ReadonlyArray<Step>} [before]
 * @returns {Promise<Step[]>}
 */
const inOrder = (where, uses, before = []) =>
  uses.reduce(
    async (previous, use) => {
      const done = await previous;
      const { step } = await request(where, use);
      return [...done, step];
    },
    Promise.resolve([...before]),
  );

/**
 * The loopback secret at its untrusted origin, then its spent reference
 * again.
 * @param {Where} where @param {string} bound @returns {Promise<Step[]>}
 */
const spent = async (where, bound) => {
  /** @type {Use} */
  const use = {
    commandId: COMMANDS.loopback,
    name: "the loopback use",
    secret: SECRETS.loopback.name,
    url: `https://${bound}/check`,
  };
  const first = await request(where, use);
  const again = await request(where, {
    ...use,
    commandId: COMMANDS.reuse,
    name: "the second use",
    reference: first.reference,
  });
  return [first.step, again.step];
};

/**
 * The steps every default Node can take: the loopback secret at its
 * untrusted origin, the spent reference again, `http`, another origin and
 * the secret's own header.
 * @param {Where} where @param {Readonly<{ bound: string; other: string }>} hosts
 * @returns {Promise<Step[]>}
 */
const refusals = async (where, { bound, other }) => {
  const secret = SECRETS.loopback.name;
  /** @type {ReadonlyArray<Use>} */
  const refused = [
    {
      commandId: COMMANDS.http,
      name: "an http URL",
      secret,
      url: `http://${bound}/check`,
    },
    {
      commandId: COMMANDS.otherOrigin,
      name: "another origin",
      secret,
      url: `https://${other}/check`,
    },
    {
      commandId: COMMANDS.ownHeader,
      headers: { authorization: "Bearer guess" },
      name: "the own header",
      secret,
      url: `https://${bound}/check`,
    },
  ];
  return inOrder(where, refused, await spent(where, bound));
};

/**
 * At the echo origin: a use of a secret in `authorization`, one in a
 * header of its own; a use at the untrusted origin; and a redirect from
 * the echo to the landing origin.
 * @param {Where} where @param {Origins} origins
 * @returns {Promise<Step[]>}
 */
const echoed = async (where, { echo, landing, untrusted }) => {
  /** @type {ReadonlyArray<Use>} */
  const uses = [
    {
      commandId: COMMANDS.echo,
      name: "the echoed use",
      secret: SECRETS.echo.name,
      url: `${echo}/anything`,
    },
    {
      commandId: COMMANDS.header,
      name: "the echoed header",
      secret: SECRETS.header.name,
      url: `${echo}/anything`,
    },
    {
      commandId: COMMANDS.untrusted,
      name: "the untrusted origin",
      secret: SECRETS.untrusted.name,
      url: `${untrusted}/anything`,
    },
    {
      commandId: COMMANDS.redirect,
      name: "the redirect",
      secret: SECRETS.echo.name,
      url: `${echo}/redirect-to?url=${encodeURIComponent(`${landing}/landed`)}`,
    },
  ];
  return inOrder(where, uses);
};

/**
 * A second Session, in its own Workspace of the Project, asks for a
 * reference to the loopback secret.
 * @param {Ready} ready @returns {Promise<Step>}
 */
const sibling = async (ready) => {
  const { session, turn } = await createSession(
    ready,
    "Reply with the single word plum.",
  );
  await labelled(
    "the second Session's first answer",
    recordTime(ready.fixture, session, answerOf(turn)),
    true,
  );
  const reply = await callTool(
    { fixture: ready.fixture, session },
    "secret_reference",
    { name: SECRETS.loopback.name },
  );
  return {
    code: reply.code ?? "none",
    name: "the second Session's reference",
    secret: SECRETS.loopback.name,
  };
};

/** The Session that asks, after its first answer. @param {Ready} ready @returns {Promise<Where>} */
const opened = async (ready) => {
  const { session, turn } = await createSession(
    ready,
    "Reply with the single word kumquat.",
  );
  await labelled(
    "the first answer",
    recordTime(ready.fixture, session, answerOf(turn)),
    true,
  );
  return { fixture: ready.fixture, session };
};

/** Holds the agent in a turn, so it still runs while the verifier reads its environment. @param {Where} where */
const held = (where) =>
  sendTurn(where.fixture, where.session, {
    text: "Hold: keep the agent running.",
  });

/**
 * The secrets story's run: the loopback secret, set after a confirmation
 * with a changed digest, the refusals, and the second Session. The file
 * of values names its value by the secret's name.
 * @param {Ready} ready @param {Readonly<{ bound: string; other: string }>} hosts @param {Readonly<Record<string, string>>} values
 */
const refusalsRun = async (ready, hosts, values) => {
  const where = await opened(ready);
  const loopback = {
    ...SECRETS.loopback,
    origin: `https://${hosts.bound}`,
    value: valueNamed(values, SECRETS.loopback.name),
  };
  const sets = [await askAndSet(where, loopback, { checkChanged: true })];
  const steps = await refusals(where, hosts);
  steps.push(await labelled("the second Session's reference", sibling(ready)));
  await labelled("the held turn", held(where));
  return {
    agent: standInAgentOf(ready.fixture.root),
    node: ready.node.pid,
    session: where.session,
    sets,
    steps,
  };
};

/**
 * The value the file of values names for a secret; a missing one fails
 * the run by the secret's name alone.
 * @param {Readonly<Record<string, string>>} values @param {string} name @returns {string}
 */
const valueNamed = (values, name) => {
  const value = values[name];
  if (value === undefined)
    throw new StoryFailure(`the file of values names no value for ${name}`);
  return value;
};

/**
 * The secrets-echo story's run: two secrets set for the echo origin and
 * one for the untrusted origin, then the uses and the redirect. The file
 * of values names each value by its secret's name.
 * @param {Ready} ready @param {Origins} origins @param {Readonly<Record<string, string>>} values
 */
const echoRun = async (ready, origins, values) => {
  const where = await opened(ready);
  const { echo, header, untrusted } = SECRETS;
  const sets = [
    await askAndSet(where, {
      ...echo,
      origin: origins.echo,
      value: valueNamed(values, echo.name),
    }),
    await askAndSet(where, {
      ...header,
      origin: origins.echo,
      value: valueNamed(values, header.name),
    }),
    await askAndSet(where, {
      ...untrusted,
      origin: origins.untrusted,
      value: valueNamed(values, untrusted.name),
    }),
  ];
  const steps = await echoed(where, origins);
  await labelled("the held turn", held(where));
  return {
    agent: standInAgentOf(ready.fixture.root),
    node: ready.node.pid,
    session: where.session,
    sets,
    steps,
  };
};

/**
 * The run's record and its values, each in its own private file in the
 * test's home, which the run's end removes; resolves with the verifier's
 * variables that name them.
 * @param {string} root @param {unknown} record @param {unknown} values
 */
const written = async (root, record, values) => {
  const paths = {
    record: join(root, "secrets-run.json"),
    values: join(root, "secrets-values.json"),
  };
  await writeFile(paths.record, JSON.stringify(record), { mode: 0o600 });
  await writeFile(paths.values, JSON.stringify(values), { mode: 0o600 });
  return {
    ["MAIA_BENCH_SECRET_VALUES"]: paths.values,
    ["MAIA_BENCH_SECRETS_RUN"]: paths.record,
  };
};

/**
 * `error` as the same kind of failure, in words of the runner's own: the
 * fixed step it names (`labelled`) and its validated error code, never
 * what the CLI, the agent or a parser said, so no reason or artifact can
 * hold a value whole, encoded or cut short. A code that holds part of a
 * value (`partOfValue`) reads `unknown`.
 * @param {unknown} error @param {ReadonlyArray<string>} values @returns {never}
 */
export const rethrownWithoutValues = (error, values) => {
  const code = codeOf(error);
  const message = `${stepOf(error) ?? "the secrets run"}: ${partOfValue(code, values) ? "unknown" : code}`;
  throw error instanceof StoryFailure
    ? new StoryFailure(message)
    : new Error(message);
};

/**
 * The secrets KPI, on a default Node: the refusals and the leak checks.
 * Each run takes its own fresh root, so a person sets the name once; the
 * clock (`secrets`) runs from the Session's start to the verifier's pass.
 */
export const secrets = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    const { root } = ready.fixture;
    const loopback = await loopbackOrigins(root);
    const values = { [SECRETS.loopback.name]: fakeValue("loopback") };
    watchValues(ready, Object.values(values));
    try {
      const done = await refusalsRun(ready, loopback.hosts, values).catch(
        (/** @type {unknown} */ error) =>
          rethrownWithoutValues(error, Object.values(values)),
      );
      const record = { ...done, echo: "", hits: loopback.hits };
      return await written(root, record, values);
    } finally {
      loopback.close();
    }
  },
  note: "with a plainly fake value, on a default Node: the Session asks for a secret by name; a person sets it for a loopback origin with a certificate no default Node trusts, after a confirmation with a changed digest; its use must fail before it leaves, and the Node must refuse a spent reference, an http URL, another origin, the secret's own header and a second Session in its own Workspace; the verifier then reads the receipts, the settled cards, the transcripts, every file under the test's home, temporary, Maia and XDG folders, and the live agent's environment, for the value in any form; the use itself is the secrets-echo story",
  series: "secrets",
  story: "secrets",
});

/**
 * The secrets-echo run's record: what the run did, the echo origin and its
 * header, the origins' counts, and whether each value arrived in its own
 * header, never the value.
 * @param {Readonly<{ hits: Readonly<{ landing: number; untrusted: number }>; origins: Origins; received: Received }>} echo @param {Readonly<Record<string, unknown>>} done @param {Readonly<Record<string, string>>} values
 */
const echoRecord = (echo, done, values) => ({
  ...done,
  echo: echo.origins.echo,
  header: SECRETS.header.header,
  hits: echo.hits,
  received: {
    authorization: echo.received.authorization.includes(
      `Bearer ${values[SECRETS.echo.name] ?? ""}`,
    ),
    header: echo.received.header.includes(values[SECRETS.header.name] ?? ""),
  },
});

/**
 * The secrets-echo KPI: the Node trusts a certificate authority made for
 * the run alone (`RUN_AUTHORITY`, its one setting beyond a user's
 * default), so a use reaches the run's loopback echo. The runner compares
 * what the echo received with the values in memory and records whether
 * each arrived in its own header, never the value; the clock
 * (`secrets-echo`) runs from the Session's start to the verifier's pass.
 */
export const secretsEcho = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    ready.settings.push(RUN_AUTHORITY);
    const { root } = ready.fixture;
    const echo = await echoOrigins(root);
    const values = {
      [SECRETS.echo.name]: fakeValue("echo"),
      [SECRETS.header.name]: fakeValue("header"),
      [SECRETS.untrusted.name]: fakeValue("untrusted"),
    };
    watchValues(ready, Object.values(values));
    try {
      const done = await echoRun(ready, echo.origins, values).catch(
        (/** @type {unknown} */ error) =>
          rethrownWithoutValues(error, Object.values(values)),
      );
      return await written(root, echoRecord(echo, done, values), values);
    } finally {
      echo.close();
    }
  },
  note: "with plainly fake values, on a Node that differs from a default one in one process variable for the run alone, NODE_EXTRA_CA_CERTS naming a test certificate authority made for the run, and in no Maia setting: a person sets two secrets for the run's loopback echo origin and one for a loopback origin with a self-signed certificate that authority did not sign; a use in authorization and one in a header of its own must reach the echo with the value and come back masked, the use at the untrusted origin must fail before it leaves with that origin receiving nothing, and the Node must refuse a redirect to the run's landing origin, which must receive nothing; the verifier then reads the receipts, the settled cards, the transcripts, every file under the test's home, temporary, Maia and XDG folders, and the live agent's environment, for each value in any form",
  prepare: async (/** @type {Guarded} */ fixture) => {
    await runAuthority(fixture.root);
    fixture.environment.NODE_EXTRA_CA_CERTS = join(fixture.root, AUTHORITY.ca);
  },
  series: "secrets-echo",
  story: "secrets-echo",
});
