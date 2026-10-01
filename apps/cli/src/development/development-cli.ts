import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runMaiaBootstrap } from "../bootstrap/run.js";
import { promptLine, terminalIsInteractive } from "../command-line/prompt.js";
import { readBoundedStdin } from "../command-line/stdin.js";

const packageDirectory = dirname(fileURLToPath(import.meta.url));

const readPackageVersion = (): string => {
  const parsed: unknown = JSON.parse(
    readFileSync(join(packageDirectory, "../../package.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null) {
    throw new TypeError("The CLI package manifest is invalid.");
  }
  if (!("version" in parsed) || typeof parsed.version !== "string") {
    throw new TypeError("The CLI package version is invalid.");
  }
  if (parsed.version.length === 0) {
    throw new TypeError("The CLI package version is invalid.");
  }
  return parsed.version;
};

const io = {
  interactive: terminalIsInteractive(),
  prompt: promptLine,
  stderr(text: string) {
    process.stderr.write(text);
  },
  stdin(request: Parameters<typeof readBoundedStdin>[1]) {
    return readBoundedStdin(process.stdin, request);
  },
  stdout(text: string) {
    process.stdout.write(text);
  },
};

export const runDevelopmentCli = async (
  arguments_: readonly string[] = process.argv.slice(2),
): Promise<number> =>
  runMaiaBootstrap(
    {
      arguments_,
      currentNodeVersion: process.versions.node,
      expectedNodeVersion: "24.19.0",
      io,
      version: readPackageVersion(),
    },
    {
      loadAgent: () => import("@maiaos/agent"),
      loadProductCli: () => import("../index.js"),
    },
  );

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = await runDevelopmentCli();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
