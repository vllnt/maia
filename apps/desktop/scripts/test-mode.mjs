import { spawnSync } from "node:child_process";
import console from "node:console";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** @param {ReadonlyArray<string>} arguments_ */
export const parseDesktopTestArguments = (arguments_) => {
  if (arguments_.some((argument) => argument !== "--headed")) {
    throw new Error(
      "Desktop test mode accepts only the optional --headed flag.",
    );
  }
  if (arguments_.length > 1) {
    throw new Error("Desktop test mode accepts --headed at most once.");
  }
  return { headed: arguments_[0] === "--headed" };
};

/** @param {boolean} headed */
export const desktopRendererTestArguments = (headed) => [
  "--filter",
  "@maiaos/web",
  "exec",
  "playwright",
  "test",
  "--config",
  "config/playwright.export.config.ts",
  "--workers=1",
  ...(headed ? ["--headed"] : []),
];

/** @param {ReadonlyArray<string>} arguments_ */
const runPnpm = (arguments_) => {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    arguments_,
    {
      cwd: desktopRoot,
      env: process.env,
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.signal !== null) {
    throw new Error(
      `Desktop test command exited from signal ${result.signal}.`,
    );
  }
  return result.status ?? 1;
};

const run = () => {
  const { headed } = parseDesktopTestArguments(process.argv.slice(2));
  console.info(
    `Maia Desktop renderer test mode: ${headed ? "headed" : "headless"}`,
  );
  const buildStatus = runPnpm(["build:renderer"]);
  process.exitCode =
    buildStatus === 0
      ? runPnpm(desktopRendererTestArguments(headed))
      : buildStatus;
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
