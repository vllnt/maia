import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NODE_API_PANEL_OPERATION_PATH } from "@maiaos/protocol";

import {
  type Fixture,
  fixtureAnswer,
  fixtureCookieOf,
  fixtureOfCookie,
} from "../../src/connection/fixtures/index.ts";
import {
  forward,
  isPanelPath,
  LOOPBACK,
  stopServer,
  trackConnections,
  tunnel,
  upstreamOf,
} from "../serve/forward/index.ts";

/** Where the front sends each request: `/panel/` to the Node, everything else to Next. */
export type FrontOptions = {
  /**
   * Lays the named fixture of a page's `?mock=` over the Node's answers
   * (`src/connection/fixtures`): development and the shell specs turn it
   * on; the export's specs and every served build leave it off.
   */
  readonly fixtures?: boolean;
  readonly nextPort: number;
  /**
   * The Node's loopback port; omit to bind the HTTPS listener first and
   * wire the Node later with `setNodePort`, answering 503 until then.
   */
  readonly nodePort?: number;
  /** Called with the upstream's answer to an upgrade it refused (anything but a 101), such as the Node's reason. */
  readonly onRefusedUpgrade?: (answer: string) => void;
  /** The port the front listens on, on the loopback address; 0 takes a free one. */
  readonly port: number;
};

/** Passes on the upstream's answer to an upgrade when the answer refuses it. */
const refusalWatch =
  ({ onRefusedUpgrade }: FrontOptions) =>
  (answer: Buffer) => {
    const text = answer.toString("utf8", 0, 512);
    if (!text.startsWith("HTTP/1.1 101")) onRefusedUpgrade?.(text);
  };

/**
 * A running front: the HTTPS origin a browser opens, the public certificate
 * it presents (a client that trusts it checks the origin's TLS instead of
 * skipping the check), and how to stop it.
 */
export type Front = {
  readonly certificate: Buffer;
  readonly close: () => Promise<void>;
  readonly origin: string;
  /** Wires the Node's loopback port onto this bound listener and enables forwarding. */
  readonly setNodePort: (port: number) => void;
};

/** The `openssl req` arguments that sign a one-day certificate of the loopback address with the key in `key`. */
const certificateArguments = (key: string, certificate: string) => [
  "req",
  "-x509",
  "-new",
  "-key",
  key,
  "-days",
  "1",
  "-subj",
  `/CN=${LOOPBACK}`,
  "-addext",
  `subjectAltName=IP:${LOOPBACK}`,
  "-out",
  certificate,
];

/**
 * A throwaway self-signed certificate for the loopback address. Node makes
 * the P-256 key, since not every `openssl` program on a developer's machine
 * honors a curve option, and a browser refuses a key on another curve; the
 * `openssl` program signs the certificate with it. Both live in a temporary
 * folder that no longer exists when this returns: the key lives in memory
 * for the length of the run and never reaches the repository.
 */
const throwawayCertificate = () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-web-front-"));
  try {
    const key = join(directory, "key.pem");
    const certificate = join(directory, "cert.pem");
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    writeFileSync(key, privateKey.export({ format: "pem", type: "pkcs8" }), {
      mode: 0o600,
    });
    execFileSync("openssl", certificateArguments(key, certificate), {
      stdio: "ignore",
    });
    return { cert: readFileSync(certificate), key: readFileSync(key) };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

type UpstreamState = { nodePort?: number };

/** The Node serves `/panel/` and its API; Next serves the rest; undefined until `setNodePort` binds the Node. */
const portFor = (
  url: string | undefined,
  options: FrontOptions,
  { nodePort }: UpstreamState,
): number | undefined => {
  if (nodePort === undefined) return undefined;
  return isPanelPath(url) ? nodePort : options.nextPort;
};

/** One request through the front: what the browser sent, and the answer it waits on. */
type Exchange = {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

/** Answers one Node request under `fixture`: drops it, refuses it, or forwards it as it came. */
const withFixture = (
  fixture: Fixture,
  { request, response }: Exchange,
  port: number,
) => {
  if (fixture === "offline") {
    request.socket.destroy();
    return;
  }
  if (request.url !== NODE_API_PANEL_OPERATION_PATH) {
    forward(request, response, port);
    return;
  }
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const answer = fixtureAnswer(fixture, body.toString("utf8"));
    if (answer.kind === "answer")
      response
        .writeHead(answer.status, { "content-type": "application/json" })
        .end(answer.body);
    else if (answer.kind === "drop") request.socket.destroy();
    else upstreamOf(request, response, port).end(body);
  });
};

/** Sends one request on: under the fixture its page chose when the front takes fixtures. */
const handle = (
  options: FrontOptions,
  state: UpstreamState,
  { request, response }: Exchange,
) => {
  const port = portFor(request.url, options, state);
  if (port === undefined) {
    response.writeHead(503).end();
    return;
  }
  if (options.fixtures !== true) {
    forward(request, response, port);
    return;
  }
  const fixture = fixtureOfCookie(request.headers.cookie);
  const page = request.headers["sec-fetch-dest"] === "document";
  if (page && !isPanelPath(request.url))
    response.setHeader("set-cookie", fixtureCookieOf(request.url));
  if (fixture !== undefined && isPanelPath(request.url))
    withFixture(fixture, { request, response }, port);
  else forward(request, response, port);
};

/** Tunnels one upgrade on, or closes its socket until the Node port binds (or under the offline fixture). */
const handleUpgrade = (
  options: FrontOptions,
  state: UpstreamState,
  { head, request, socket }: Parameters<typeof tunnel>[0],
) => {
  const port = portFor(request.url, options, state);
  const offline =
    options.fixtures === true &&
    isPanelPath(request.url) &&
    fixtureOfCookie(request.headers.cookie) === "offline";
  if (port === undefined || offline) {
    socket.destroy();
    return;
  }
  tunnel(
    { head, request, socket },
    port,
    options.onRefusedUpgrade === undefined ? undefined : refusalWatch(options),
  );
};

/** The HTTPS server of the front, not yet listening. */
const makeServer = (
  options: FrontOptions,
  state: UpstreamState,
  credentials: ReturnType<typeof throwawayCertificate>,
) => {
  const server = createServer(credentials, (request, response) => {
    handle(options, state, { request, response });
  });
  server.on("upgrade", (request, socket, head) => {
    handleUpgrade(options, state, { head, request, socket });
  });
  return server;
};

/**
 * The development front of a deployment's one HTTPS origin: `/panel/` (with
 * WebSocket upgrades) goes to the Node's loopback listener and everything
 * else goes to Next, both with the `Host` unchanged. Next's own rewrites
 * replace the `Host` with the target's, which the Node refuses.
 */
export const startFront = (options: FrontOptions): Promise<Front> => {
  const credentials = throwawayCertificate();
  const state: UpstreamState =
    options.nodePort === undefined ? {} : { nodePort: options.nodePort };
  const server = makeServer(options, state, credentials);
  const sockets = trackConnections(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, LOOPBACK, () => {
      server.off("error", reject);
      const { port } = server.address() as AddressInfo;
      resolve({
        certificate: credentials.cert,
        close: () =>
          new Promise<void>((done) => {
            stopServer(server, sockets, done);
          }),
        origin: `https://${LOOPBACK}:${String(port)}`,
        setNodePort: (nodePort: number) => {
          if (!Number.isInteger(nodePort) || nodePort <= 0 || nodePort > 65_535)
            throw new RangeError(`Invalid Node port: ${String(nodePort)}`);
          state.nodePort = nodePort;
        },
      });
    });
  });
};
