import { Buffer } from "node:buffer";
import console from "node:console";
import { createReadStream, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const maximumRequestTargetBytes = 2048;
const maximumAssetBytes = 16 * 1024 * 1024;
const maximumConnections = 32;

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
]);

/** @param {ReadonlyArray<string>} arguments_ */
export const parseServeExportArguments = (arguments_) => {
  if (
    arguments_.length !== 2 ||
    arguments_[0] !== "--port" ||
    !/^[0-9]{4,5}$/u.test(arguments_[1] ?? "")
  ) {
    throw new Error(
      "Export server requires --port with a value from 1024 to 65535.",
    );
  }
  const port = Number(arguments_[1]);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(
      "Export server requires --port with a value from 1024 to 65535.",
    );
  }
  return { port };
};

/** @param {import("node:http").ServerResponse} response */
const applyResponseHeaders = (response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
};

/**
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 */
const requestPathname = (request, response) => {
  const requestTarget = request.url ?? "/";
  if (Buffer.byteLength(requestTarget) > maximumRequestTargetBytes) {
    response.statusCode = 414;
    response.end("URI Too Long");
    return;
  }
  try {
    const pathname = decodeURIComponent(
      new URL(requestTarget, "http://127.0.0.1").pathname,
    );
    if (pathname.includes("\0")) throw new URIError("Null path segment");
    return pathname;
  } catch {
    response.statusCode = 400;
    response.end("Bad Request");
    return;
  }
};

/**
 * The export file a request path names. A path without an extension is a
 * client route (`/p/project_1`), so the single-page entry answers it and the
 * router reads the URL; a missing asset stays missing.
 * @param {string} pathname
 */
export const exportFileFor = (pathname) =>
  pathname === "/" || extname(pathname) === ""
    ? "index.html"
    : pathname.slice(1);

/**
 * @param {string} pathname
 * @param {string} exportRoot
 */
const readAsset = async (pathname, exportRoot) => {
  const relativePath = exportFileFor(pathname);
  const candidatePath = resolve(exportRoot, relativePath);
  if (!candidatePath.startsWith(`${exportRoot}${sep}`)) return;
  try {
    const assetPath = realpathSync(candidatePath);
    if (!assetPath.startsWith(`${exportRoot}${sep}`)) return;
    const assetStats = await stat(assetPath);
    return assetStats.isFile() ? { assetPath, assetStats } : undefined;
  } catch {
    return;
  }
};

/**
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 * @param {{ assetPath: string; assetStats: import("node:fs").Stats }} asset
 */
const sendAsset = (request, response, asset) => {
  response.statusCode = 200;
  response.setHeader("Content-Length", String(asset.assetStats.size));
  response.setHeader(
    "Content-Type",
    contentTypes.get(extname(asset.assetPath)) ?? "application/octet-stream",
  );
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(asset.assetPath)
    .on("error", () => response.destroy())
    .pipe(response);
};

/**
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 * @param {string} exportRoot
 */
const serveRequest = async (request, response, exportRoot) => {
  applyResponseHeaders(response);
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.statusCode = 405;
    response.setHeader("Allow", "GET, HEAD");
    response.end("Method Not Allowed");
    return;
  }
  const pathname = requestPathname(request, response);
  if (pathname === undefined) return;
  const asset = await readAsset(pathname, exportRoot);
  if (asset === undefined) {
    response.statusCode = 404;
    response.end("Not Found");
    return;
  }
  if (asset.assetStats.size > maximumAssetBytes) {
    response.statusCode = 413;
    response.end("Asset Too Large");
    return;
  }

  sendAsset(request, response, asset);
};

/** @param {number} port */
export const startExportServer = (port) => {
  const exportRoot = realpathSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../dist"),
  );
  const server = createServer((request, response) => {
    void serveRequest(request, response, exportRoot).catch(() => {
      if (response.headersSent) {
        response.destroy();
      } else {
        applyResponseHeaders(response);
        response.statusCode = 500;
        response.end("Internal Server Error");
      }
    });
  });
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = maximumConnections;
  server.maxRequestsPerSocket = 100;
  server.requestTimeout = 5000;
  server.listen(port, "127.0.0.1", () => {
    console.info(`Expo export server: http://127.0.0.1:${String(port)}`);
  });
  return server;
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    const { port } = parseServeExportArguments(process.argv.slice(2));
    const server = startExportServer(port);
    const close = () => server.close();
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
