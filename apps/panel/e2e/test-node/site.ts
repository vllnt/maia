import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { buildProbe, type Probe } from "./probe.js";

const DIST = fileURLToPath(new URL("../../dist", import.meta.url));

/** The content policy the Node will send with the panel (#389). The build runs under it here. */
const POLICY = [
  "default-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "style-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
]);

/** The path prefix of the test page. */
const PROBE_PREFIX = "/probe/";

/** What a spec asks of the served site. */
export type SiteOptions = {
  /** Builds the test page of `e2e/probe` too, and serves it under `/probe/`. */
  readonly probe?: boolean;
};

/** The panel's build, served on a loopback port under the content policy. */
export type Site = {
  readonly close: () => Promise<void>;
  readonly origin: string;
};

type Reply = {
  readonly body: Buffer | string;
  readonly status: number;
  readonly type: string;
};

const send = (response: ServerResponse, { body, status, type }: Reply) => {
  response.writeHead(
    status,
    Object.fromEntries([
      ["cache-control", "no-store"],
      ["content-security-policy", POLICY],
      ["content-type", type],
      ["x-content-type-options", "nosniff"],
    ]),
  );
  response.end(body);
};

const NOT_FOUND: Reply = {
  body: "Not found",
  status: 404,
  type: "text/plain",
};

const serveFile = (
  response: ServerResponse,
  root: string,
  pathname: string,
) => {
  const file = join(root, pathname.endsWith("/") ? "index.html" : pathname);
  if (!file.startsWith(root)) {
    send(response, NOT_FOUND);
    return;
  }
  readFile(file)
    .then((body) => {
      send(response, {
        body,
        status: 200,
        type: TYPES.get(extname(file)) ?? "text/plain",
      });
    })
    .catch(() => {
      send(response, NOT_FOUND);
    });
};

const listen = (server: Server) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = server.address();
      if (address === null || typeof address === "string")
        reject(new Error("The panel site has no port."));
      else resolve(address.port);
    });
  });

const closeServer = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });

/** Routes the test page's prefix to its folder and every other path to the build. */
const route =
  (probe: Probe | undefined): RequestListener =>
  (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://panel.test");
    const path = normalize(pathname);
    if (probe !== undefined && path.startsWith(PROBE_PREFIX))
      serveFile(response, probe.directory, path.slice(PROBE_PREFIX.length - 1));
    else serveFile(response, DIST, path);
  };

/** Serves `apps/panel/dist` as static files. The API path has no route here: the relay answers it. */
export const serveBuild = async ({
  probe = false,
}: SiteOptions = {}): Promise<Site> => {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(
      `The panel build is missing at ${DIST}. Build it first: pnpm --filter @maiaos/panel build`,
    );
  }
  const built = probe ? await buildProbe() : undefined;
  const server = createServer(route(built));
  const port = await listen(server).catch(async (error: unknown) => {
    await built?.remove();
    throw error;
  });
  return {
    close: async () => {
      await closeServer(server);
      await built?.remove();
    },
    origin: `http://127.0.0.1:${String(port)}`,
  };
};
