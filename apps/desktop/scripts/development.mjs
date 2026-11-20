import { spawnSync } from "node:child_process";
import console from "node:console";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkoutPorts } from "../../../scripts/dev/isolation.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(desktopRoot, "../..");

/** @param {string} value */
export const parseDesktopDevelopmentPort = (value) => {
  if (!/^[0-9]{4,5}$/u.test(value)) {
    throw new Error(
      "Desktop development port must be an integer from 1024 to 65535.",
    );
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(
      "Desktop development port must be an integer from 1024 to 65535.",
    );
  }
  return port;
};

/** The checkout's port block holds its development port. @param {string} root */
export const worktreeDesktopDevelopmentPort = (root) =>
  checkoutPorts(root).desktopDevelopment;

/** @param {number} port */
export const desktopDevelopmentConfiguration = (port) => {
  const origin = `http://localhost:${String(port)}`;
  const websocketOrigin = `ws://localhost:${String(port)}`;
  return {
    app: {
      security: {
        devCsp: [
          "default-src 'self'",
          `connect-src 'self' data: ipc: http://ipc.localhost ${origin} ${websocketOrigin} wss://ai-gateway.vercel.sh`,
          "font-src 'self' data:",
          "img-src 'self' blob: data:",
          "style-src 'self' 'unsafe-inline'",
          "script-src 'self'",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-src 'none'",
          "frame-ancestors 'none'",
          "form-action 'none'",
        ].join("; "),
      },
    },
    build: {
      beforeDevCommand: `pnpm --filter @maiaos/client exec expo start --web --localhost --port ${String(port)}`,
      devUrl: origin,
    },
  };
};

/** @param {ReadonlyArray<string>} arguments_ */
export const parseDesktopDevelopmentArguments = (arguments_) => {
  const portIndexes = arguments_
    .map((argument, index) => (argument === "--port" ? index : -1))
    .filter((index) => index >= 0);
  if (portIndexes.length > 1) {
    throw new Error("Desktop development accepts at most one --port option.");
  }
  const portIndex = portIndexes[0];
  if (portIndex === undefined) {
    return { port: undefined, tauriArguments: arguments_ };
  }
  const portValue = arguments_[portIndex + 1];
  if (portValue === undefined) {
    throw new Error("Desktop development --port requires a value.");
  }
  return {
    port: parseDesktopDevelopmentPort(portValue),
    tauriArguments: arguments_.filter(
      (_argument, index) => index !== portIndex && index !== portIndex + 1,
    ),
  };
};

/**
 * The one build that may start a Node: `pnpm dev:desktop` enables the Cargo
 * feature that makes Desktop honor MAIA_DESKTOP_NODE_EXECUTABLE. The release
 * builds (`build:native`, `build:app`) never enable it, so a shipped Desktop
 * reads no Node-executable override. The feature precedes `--config` so its
 * values end there, and every forwarded argument keeps its meaning.
 */
export const DEV_NODE_EXECUTABLE_FEATURE = "dev-node-executable";

/**
 * @param {Readonly<Record<string, unknown>>} configuration
 * @param {ReadonlyArray<string>} tauriArguments
 */
export const tauriDevelopmentArguments = (configuration, tauriArguments) => [
  "exec",
  "tauri",
  "dev",
  "--features",
  DEV_NODE_EXECUTABLE_FEATURE,
  "--config",
  JSON.stringify(configuration),
  ...tauriArguments,
];

const run = () => {
  const developmentArguments = parseDesktopDevelopmentArguments(
    process.argv.slice(2),
  );
  const port =
    developmentArguments.port ?? worktreeDesktopDevelopmentPort(repositoryRoot);
  const configuration = desktopDevelopmentConfiguration(port);
  console.info(`Maia Desktop development URL: ${configuration.build.devUrl}`);
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    tauriDevelopmentArguments(
      configuration,
      developmentArguments.tauriArguments,
    ),
    {
      cwd: desktopRoot,
      env: process.env,
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.signal !== null) {
    throw new Error(`Tauri development exited from signal ${result.signal}.`);
  }
  process.exitCode = result.status ?? 1;
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
