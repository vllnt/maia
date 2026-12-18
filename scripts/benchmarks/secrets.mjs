import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { promisify } from "node:util";

import {
  answerOf,
  cli,
  createSession,
  messageOf,
  recordTime,
  sendTurn,
} from "./measure-node.mjs";
import { at, StoryFailure, storyStep } from "./onboarding-drive.mjs";
import { verifiedKpi } from "./verified-story.mjs";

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
 * default Node can run. The use itself needs an https origin a default
 * Node trusts that echoes the request, so a story of its own takes it,
 * `secrets-echo`: `MAIA_BENCH_SECRET_ECHO_ORIGIN` names one with the
 * httpbin paths (`/anything` echoes, `/redirect-to` redirects), and a
 * secret in `authorization` and one in a header of its own must each come
 * back masked, and the Node must refuse a redirect to another origin.
 * Without that origin, `secrets-echo` blocks before it starts a Session.
 *
 * The values go to a private file (mode 600) the verifier alone reads
 * (`MAIA_BENCH_SECRET_VALUES`); the run's record holds none and goes to the
 * verifier as `MAIA_BENCH_SECRETS_RUN`, so a recording keeps neither. The
 * story ends on a held turn, so the agent still runs while the verifier
 * reads its environment.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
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
});

/** A plainly fake value, unique to the run. @param {string} kind */
const fakeValue = (kind) => `fake-${kind}-${randomBytes(9).toString("hex")}`;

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
  if (reply.result === undefined)
    throw new StoryFailure(`${what} failed: ${reply.code ?? ""}`);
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

/**
 * A self-signed certificate for localhost, which no default Node trusts,
 * made with `openssl` in the fixture's root.
 * @param {string} root
 */
const untrustedCertificate = async (root) => {
  const [key, cert] = [join(root, "loopback.key"), join(root, "loopback.pem")];
  // prettier-ignore
  await promisify(execFile)("openssl", [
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
  /** @param {"bound" | "other"} which @returns {Promise<import("node:https").Server>} */
  const serve = (which) =>
    new Promise((resolve) => {
      const server = createServer(tls, (_request, response) => {
        hits[which] += 1;
        response.writeHead(401).end();
      });
      server.listen(0, "127.0.0.1", () => {
        resolve(server);
      });
    });
  const servers = await Promise.all([serve("bound"), serve("other")]);
  const [bound = "", other = ""] = servers.map(
    (server) => `localhost:${String(at(server.address(), ["port"]))}`,
  );
  return {
    close: () => {
      servers.forEach((server) => server.close());
    },
    hits,
    hosts: { bound, other },
  };
};

/**
 * A person's set of a name for an origin: a preview, then a confirmation
 * with the value on standard input.
 * @param {Guarded} fixture @param {Readonly<{ commandId: string; header?: string; inputDigest?: string; name: string; origin: string; value: string }>} set
 */
const setByPerson = async (fixture, set) => {
  const header = set.header === undefined ? [] : ["--header", set.header];
  const preview = await cli(fixture, [
    "secret",
    "set",
    set.name,
    "--origin",
    set.origin,
    ...header,
    "--dry-run",
  ]);
  return cli(
    fixture,
    ["secret", "set", "--confirm-stdin"],
    JSON.stringify({
      ...(typeof preview === "object" ? preview : {}),
      commandId: set.commandId,
      inputDigest: set.inputDigest ?? String(at(preview, ["inputDigest"])),
      secretValue: set.value,
    }),
  );
};

/** A confirmation with a changed digest, which must fail the digest check. @param {Guarded} fixture @param {Readonly<{ name: string; origin: string; value: string }>} set */
const changedRefused = (fixture, set) =>
  setByPerson(fixture, {
    ...set,
    commandId: COMMANDS.setChanged,
    inputDigest: `sha256:${"0".repeat(64)}`,
  }).then(
    () => {
      throw new StoryFailure(
        "a confirmation with a changed digest set the secret",
      );
    },
    (/** @type {unknown} */ error) => {
      if (error instanceof StoryFailure) throw error;
      if (!messageOf(error).includes("does not match a preview of this Node"))
        throw new StoryFailure(
          "a confirmation with a changed digest failed another check",
        );
    },
  );

/**
 * The Session asks for a name and a person sets it; resolves with the
 * name and both command IDs.
 * @param {Where} where @param {Readonly<{ header?: string; name: string; origin: string; value: string }>} secret
 */
const askAndSet = async (where, secret) => {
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
    throw new Error(`this host has no usable secret store: ${asked.message}`);
  succeeded(`secret_request ${secret.name}`, asked);
  await storyStep(
    `the set of ${secret.name}`,
    setByPerson(where.fixture, { ...secret, commandId: ids.set }),
  );
  return ids;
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
  const once = given ?? (await reference(where, secret));
  const reply = await callTool(where, "secret_http", {
    commandId,
    ...(headers === undefined ? {} : { headers }),
    method: "GET",
    reference: once,
    url,
  });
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
 * With an echo origin: a use of a secret in `authorization`, one in a
 * header of its own, and a redirect to another origin.
 * @param {Where} where @param {string} echo @param {string} other the run's loopback origin the redirect names
 * @returns {Promise<Step[]>}
 */
const echoed = async (where, echo, other) => {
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
      commandId: COMMANDS.redirect,
      name: "the redirect",
      secret: SECRETS.echo.name,
      url: `${echo}/redirect-to?url=${encodeURIComponent(`https://${other}/landed`)}`,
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
  await storyStep(
    "the second Session's first answer",
    recordTime(ready.fixture, session, answerOf(turn)),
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

/** The variable that names the echo origin. */
const ECHO = "MAIA_BENCH_SECRET_ECHO_ORIGIN";

/**
 * The echo origin a run names (`MAIA_BENCH_SECRET_ECHO_ORIGIN`), or an
 * empty string; anything but a bare https origin throws.
 * @param {string} [named]
 */
export const echoOrigin = (named = process.env[ECHO] ?? "") => {
  if (named === "") return "";
  const url = new URL(named);
  if (url.protocol !== "https:" || url.origin !== named)
    throw new Error(`${ECHO} names no https origin`);
  return url.origin;
};

/**
 * The secrets asked for and set: the loopback one after a changed
 * confirmation, and both echo ones when the run names an echo origin.
 * @param {Where} where @param {string} bound @param {string} echo
 */
const setAll = async (where, bound, echo) => {
  const values = {
    echo: fakeValue("echo"),
    header: fakeValue("header"),
    loopback: fakeValue("loopback"),
  };
  const loopback = {
    ...SECRETS.loopback,
    origin: `https://${bound}`,
    value: values.loopback,
  };
  await changedRefused(where.fixture, loopback);
  const echoes =
    echo === ""
      ? []
      : [
          { ...SECRETS.echo, origin: echo, value: values.echo },
          { ...SECRETS.header, origin: echo, value: values.header },
        ];
  const sets = await echoes.reduce(
    async (previous, secret) => [
      ...(await previous),
      await askAndSet(where, secret),
    ],
    askAndSet(where, loopback).then((ids) => [ids]),
  );
  return { sets, values };
};

/**
 * The Session's whole run: the secrets asked for and set, the refusals,
 * the echoed uses when the run names an echo origin, and the second
 * Session.
 * @param {Ready} ready @param {Readonly<{ bound: string; other: string }>} hosts @param {string} echo
 */
const run = async (ready, hosts, echo) => {
  const { fixture } = ready;
  const { session, turn } = await createSession(
    ready,
    "Reply with the single word kumquat.",
  );
  await storyStep(
    "the first answer",
    recordTime(fixture, session, answerOf(turn)),
  );
  const where = { fixture, session };
  const { sets, values } = await setAll(where, hosts.bound, echo);
  const steps = await refusals(where, hosts);
  steps.push(...(echo === "" ? [] : await echoed(where, echo, hosts.other)));
  steps.push(await sibling(ready));
  await sendTurn(fixture, session, { text: "Hold: keep the agent running." });
  return { session, sets, steps, values };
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
 * One of the two secrets KPIs, each run on its own fresh root, so a person
 * sets each name once: with `echoed`, the echoed uses too, and a block
 * when the run names no echo origin. The clock runs from the Session's
 * start to the verifier's pass; the verifier reads the run's record
 * (`MAIA_BENCH_SECRETS_RUN`) and its values (`MAIA_BENCH_SECRET_VALUES`).
 * @param {Readonly<{ echoed: boolean; note: string; story: string }>} story
 */
const secretsKpi = ({ echoed: withEcho, note, story }) =>
  verifiedKpi({
    act: async (/** @type {Ready} */ ready) => {
      const echo = withEcho ? echoOrigin() : "";
      if (withEcho && echo === "")
        throw new Error(
          `${ECHO} names no echo origin, so the use stays unproven`,
        );
      const { root } = ready.fixture;
      const loopback = await loopbackOrigins(root);
      try {
        const { values, ...done } = await run(ready, loopback.hosts, echo);
        const record = {
          ...done,
          echo,
          header: SECRETS.header.header,
          hits: loopback.hits,
        };
        return await written(root, record, values);
      } finally {
        loopback.close();
      }
    },
    note,
    series: story,
    story,
  });

/** The steps every default Node takes, and no value anywhere. */
const REFUSALS_NOTE =
  "with plainly fake values: the Session asks for a secret by name; a person sets it for a loopback origin with a certificate no default Node trusts, after a confirmation with a changed digest; its use must fail before it leaves, and the Node must refuse a spent reference, an http URL, another origin, the secret's own header and a second Session in its own Workspace; the verifier then reads the receipts, the settled cards, the transcripts, every file under the test's home, temporary, Maia and XDG folders, and the live agent's environment, for each value in any form";

/** The secrets KPI: the refusals and the leak checks, on any default Node; the use itself is `secretsEcho`. */
export const secrets = secretsKpi({
  echoed: false,
  note: `${REFUSALS_NOTE}; the use itself is the secrets-echo story`,
  story: "secrets",
});

/** The secrets-echo KPI: the same, and the use at the echo origin `MAIA_BENCH_SECRET_ECHO_ORIGIN` names. */
export const secretsEcho = secretsKpi({
  echoed: true,
  note: `${REFUSALS_NOTE}; then two more secrets for the echo origin MAIA_BENCH_SECRET_ECHO_ORIGIN names, one in authorization and one in a header of its own, must each come back masked, and the Node must refuse a redirect; without that origin the story blocks`,
  story: "secrets-echo",
});
