import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  forward,
  isPanelPath,
  LOOPBACK,
  stopServer,
  trackConnections,
  tunnel,
} from "./serve/forward.ts";

/** Where the front sends each request: `/panel/` to the Node, everything else to Next. */
export type FrontOptions = {
  readonly nextPort: number;
  readonly nodePort: number;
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

/** The Node serves `/panel/` and its API; Next serves the rest. */
const portFor = (url: string | undefined, options: FrontOptions): number =>
  isPanelPath(url) ? options.nodePort : options.nextPort;

/** The HTTPS server of the front, not yet listening. */
const makeServer = (
  options: FrontOptions,
  credentials: ReturnType<typeof throwawayCertificate>,
) => {
  const server = createServer(credentials, (request, response) => {
    forward(request, response, portFor(request.url, options));
  });
  server.on("upgrade", (request, socket, head) => {
    tunnel(
      { head, request, socket },
      portFor(request.url, options),
      options.onRefusedUpgrade === undefined
        ? undefined
        : refusalWatch(options),
    );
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
  const server = makeServer(options, credentials);
  const sockets = trackConnections(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, LOOPBACK, () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        certificate: credentials.cert,
        close: () =>
          new Promise<void>((done) => {
            stopServer(server, sockets, done);
          }),
        origin: `https://${LOOPBACK}:${String(port)}`,
      });
    });
  });
};
