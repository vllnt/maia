/**
 * TEST INFRASTRUCTURE. The production Next server (the standalone build) on
 * a loopback port, as the e2e run starts it, for a script that drives its own
 * stack: the memory run (`memory/web.ts`) and the SYNC-HIDDEN timing run
 * (`sync/latency.ts`).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { request } from "node:http";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SERVER = join(WEB_ROOT, ".next/standalone/apps/web/server.js");

/** Answers once the Next server serves `url`. */
const answers = (url: string) =>
  new Promise<boolean>((resolve) => {
    const asked = request(url, (response) => {
      response.resume();
      resolve((response.statusCode ?? 500) < 500);
    });
    asked.on("error", () => {
      resolve(false);
    });
    asked.end();
  });

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Asks `url` every half second, at most `tries` times, while the server runs. */
const answersWithin = async (
  url: string,
  child: ChildProcess,
  tries: number,
): Promise<boolean> => {
  if (await answers(url)) return true;
  if (tries <= 1 || child.exitCode !== null) return false;
  await pause(500);
  return answersWithin(url, child, tries - 1);
};

/**
 * Starts the production Next server on `port` and resolves once it answers.
 *
 * @param port - The loopback port, such as `webPorts().e2e.next`.
 * @returns The server's process; `child.kill("SIGTERM")` stops it.
 */
export const startNext = async (port: number): Promise<ChildProcess> => {
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      ["HOSTNAME"]: "127.0.0.1",
      ["NEXT_TELEMETRY_DISABLED"]: "1",
      ["PORT"]: String(port),
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${String(port)}/preview`;
  if (await answersWithin(url, child, 120)) return child;
  child.kill("SIGTERM");
  throw new Error("The Next server did not answer in time.");
};
