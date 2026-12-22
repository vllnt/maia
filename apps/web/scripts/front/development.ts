import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { startFront } from "./front.ts";
import { webPorts } from "./ports.ts";

const NODE_ORIGIN = /^http:\/\/127\.0\.0\.1:(\d{4,5})$/u;

/** The Node's loopback port, from the first argument or `MAIA_NODE_ORIGIN`. */
const nodePort = (): number => {
  const origin = process.argv[2] ?? process.env.MAIA_NODE_ORIGIN ?? "";
  const [, port] = NODE_ORIGIN.exec(origin) ?? [];
  if (port === undefined)
    throw new Error(
      "Name the loopback origin of the Node: `pnpm --filter @maiaos/web dev http://127.0.0.1:<port>`, or set MAIA_NODE_ORIGIN.",
    );
  return Number(port);
};

const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");

const { front: frontPort, next: nextPort } = webPorts().development;
const upstreamPort = nodePort();

const next = spawn(
  process.execPath,
  [nextBin, "dev", "--hostname", "127.0.0.1", "--port", String(nextPort)],
  { cwd: appRoot, stdio: "inherit" },
);
const front = await startFront({
  fixtures: true,
  nextPort,
  nodePort: upstreamPort,
  port: frontPort,
});

process.stdout.write(
  [
    "",
    `Maia web app   ${front.origin}  (self-signed certificate: accept it once)`,
    `/panel/        forwarded to http://127.0.0.1:${String(upstreamPort)} with the Host unchanged`,
    "",
    `Sign in: set panel_origin = "${front.origin}" under [node] in the Node's config.toml,`,
    `restart the Node, then run: maia panel open --origin ${front.origin}`,
    "",
  ].join("\n"),
);

/** Stops Next and the front, so the process ends with nothing open. */
const stop = () => {
  next.kill("SIGTERM");
  void front.close();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
next.once("exit", stop);
