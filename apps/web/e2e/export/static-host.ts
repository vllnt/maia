/**
 * TEST INFRASTRUCTURE. A static host for the export (`out/`), resolving
 * each path the way the desktop shell's asset protocol does (README
 * "Static export"): the file itself, then `<path>.html`, then
 * `<path>/index.html`, then the root `index.html`. It sends no header of
 * the app's own, as a shell sends its own policy.
 */
import { readFile, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const TYPES: ReadonlyMap<string, string> = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".woff2", "font/woff2"],
]);

const isFile = async (path: string) => {
  try {
    const found = await stat(path);
    return found.isFile();
  } catch {
    return false;
  }
};

/** The file the host serves for `pathname`: the first candidate that exists, or the root page. */
export const resolveIn = async (root: string, pathname: string) => {
  const decoded = decodeURIComponent(pathname);
  const local = normalize(join(root, decoded));
  if (local !== root && !local.startsWith(`${root}${sep}`))
    return join(root, "index.html");
  const trimmed = local.endsWith(sep) ? local.slice(0, -1) : local;
  const candidates = [trimmed, `${trimmed}.html`, join(trimmed, "index.html")];
  const checks = await Promise.all(candidates.map(isFile));
  return candidates[checks.indexOf(true)] ?? join(root, "index.html");
};

export type StaticHost = {
  readonly close: () => Promise<void>;
  /** The paths the host answered with the root page because no file matched. */
  readonly fallbacks: readonly string[];
  readonly port: number;
};

const closeServer = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });

/** Serves `root` on a free loopback port. */
export const startStaticHost = (root: string): Promise<StaticHost> => {
  const fallbacks: string[] = [];
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    void resolveIn(root, pathname).then(async (file) => {
      if (file === join(root, "index.html") && pathname !== "/")
        fallbacks.push(pathname);
      const body = await readFile(file);
      response.writeHead(200, {
        ["Content-Type"]:
          TYPES.get(extname(file)) ?? "application/octet-stream",
      });
      response.end(body);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        close: () => closeServer(server),
        fallbacks,
        port,
      });
    });
  });
};
