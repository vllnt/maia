import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { createServer, type Server } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

const LOOPBACK = "127.0.0.1";

/** Where the front sends each request: `/panel/` to the Node, everything else to Next. */
export type FrontOptions = {
  readonly nextPort: number;
  readonly nodePort: number;
  /** The port the front listens on, on the loopback address; 0 takes a free one. */
  readonly port: number;
};

/** A running front: the HTTPS origin a browser opens, and how to stop it. */
export type Front = {
  readonly close: () => Promise<void>;
  readonly origin: string;
};

/** The `openssl req` arguments for a one-day self-signed certificate of the loopback address. */
const certificateArguments = (key: string, certificate: string) => [
  "req",
  "-x509",
  "-newkey",
  "ec",
  "-nodes",
  "-days",
  "1",
  "-pkeyopt",
  "ec_paramgen_curve:prime256v1",
  "-subj",
  `/CN=${LOOPBACK}`,
  "-addext",
  `subjectAltName=IP:${LOOPBACK}`,
  "-keyout",
  key,
  "-out",
  certificate,
];

/**
 * A throwaway self-signed certificate for the loopback address, made by the
 * `openssl` program in a temporary folder that no longer exists when this
 * returns: the key lives in memory for the length of the run and never
 * reaches the repository.
 */
const throwawayCertificate = () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-web-front-"));
  try {
    const key = join(directory, "key.pem");
    const certificate = join(directory, "cert.pem");
    execFileSync("openssl", certificateArguments(key, certificate), {
      stdio: "ignore",
    });
    return { cert: readFileSync(certificate), key: readFileSync(key) };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** The Node serves `/panel/` and its API; Next serves the rest. */
const portFor = (url: string | undefined, options: FrontOptions): number => {
  const [path = "/"] = (url ?? "/").split("?");
  return path === "/panel" || path.startsWith("/panel/")
    ? options.nodePort
    : options.nextPort;
};

/**
 * One request to the upstream. The headers pass as they came, so the `Host`
 * the browser sent reaches the upstream unchanged, which the Node's panel
 * guard needs. The front adds no `X-Forwarded-*` header.
 */
const forward = (
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
) => {
  const upstream = httpRequest(
    {
      headers: request.headers,
      host: LOOPBACK,
      method: request.method,
      path: request.url,
      port,
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  });
  request.pipe(upstream);
};

/** The request line and headers of an upgrade, byte for byte as the browser sent them. */
const requestHead = (request: IncomingMessage): string => {
  const headers = Array.from(
    { length: request.rawHeaders.length / 2 },
    (_, index) =>
      `${request.rawHeaders[2 * index] ?? ""}: ${request.rawHeaders[2 * index + 1] ?? ""}`,
  );
  return [
    `${request.method ?? "GET"} ${request.url ?? "/"} HTTP/${request.httpVersion}`,
    ...headers,
    "",
    "",
  ].join("\r\n");
};

/** An upgrade the browser asked for: its request, its socket and the bytes read past the headers. */
type Upgrade = {
  readonly head: Buffer;
  readonly request: IncomingMessage;
  readonly socket: Duplex;
};

/** An upgrade (a WebSocket) as a plain byte tunnel to the upstream. */
const tunnel = ({ head, request, socket }: Upgrade, port: number) => {
  const upstream = connect(port, LOOPBACK, () => {
    upstream.write(requestHead(request));
    upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  const end = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on("error", end);
  socket.on("error", end);
};

/** The HTTPS server of the front, not yet listening. */
const makeServer = (options: FrontOptions) => {
  const server = createServer(throwawayCertificate(), (request, response) => {
    forward(request, response, portFor(request.url, options));
  });
  server.on("upgrade", (request, socket, head) => {
    tunnel({ head, request, socket }, portFor(request.url, options));
  });
  return server;
};

/** Stops the server and drops every open connection, tunnels included: they outlive `close`. */
const stopServer = (server: Server, sockets: ReadonlySet<Duplex>) =>
  new Promise<void>((done) => {
    server.close(() => {
      done();
    });
    sockets.forEach((socket) => {
      socket.destroy();
    });
  });

/**
 * The development front of a deployment's one HTTPS origin: `/panel/` (with
 * WebSocket upgrades) goes to the Node's loopback listener and everything
 * else goes to Next, both with the `Host` unchanged. Next's own rewrites
 * replace the `Host` with the target's, which the Node refuses.
 */
export const startFront = (options: FrontOptions): Promise<Front> => {
  const sockets = new Set<Duplex>();
  const server = makeServer(options);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, LOOPBACK, () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        close: () => stopServer(server, sockets),
        origin: `https://${LOOPBACK}:${String(port)}`,
      });
    });
  });
};
