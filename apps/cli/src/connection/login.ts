import { spawn } from "node:child_process";
import process from "node:process";

import type { Connection } from "@maiaos/sdk";

type Vendor = {
  readonly command: string;
  readonly loginArguments: readonly string[];
  readonly variable: string;
};
const vendorFor = (executor: Connection["executor"]): Vendor =>
  executor === "codex-cli"
    ? { command: "codex", loginArguments: ["login"], variable: "CODEX_HOME" }
    : {
        command: "claude",
        loginArguments: ["auth", "login"],
        variable: "CLAUDE_CONFIG_DIR",
      };

/** The environment a vendor CLI sees for one account; system-default unsets the variable. */
export const vendorEnvironment = (
  connection: Connection,
  base: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const { variable } = vendorFor(connection.executor);
  const kept = Object.entries(base).filter(([name]) => name !== variable);
  return Object.fromEntries(
    connection.configRoot.kind === "maia-managed"
      ? [...kept, [variable, connection.configRoot.path]]
      : kept,
  );
};

export type VendorLoginOptions = { readonly deviceCode: boolean };

/** Vendor sign-in arguments: Codex signs in with a ChatGPT account (browser or device code). */
export const vendorLoginArguments = (
  connection: Connection,
  options: VendorLoginOptions,
): readonly string[] => {
  const vendor = vendorFor(connection.executor);
  return connection.executor === "codex-cli" && options.deviceCode
    ? [...vendor.loginArguments, "--device-auth"]
    : vendor.loginArguments;
};

/**
 * A browser the vendor opens here reaches the person when they sit at this
 * machine: never over SSH, nor on Linux or BSD without a display.
 */
export const hasLocalBrowser = (
  environment: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
): boolean => {
  if (
    environment.SSH_CONNECTION !== undefined ||
    environment.SSH_CLIENT !== undefined ||
    environment.SSH_TTY !== undefined
  )
    return false;
  if (platform === "darwin" || platform === "win32") return true;
  return (
    environment.DISPLAY !== undefined ||
    environment.WAYLAND_DISPLAY !== undefined
  );
};

/** Without a local browser, Codex signs in with its device code. */
export const effectiveLoginOptions = (
  options: VendorLoginOptions,
  localBrowser: boolean,
): VendorLoginOptions => ({
  deviceCode: options.deviceCode || !localBrowser,
});

/** What the person does when the vendor cannot open a browser for them. */
export const headlessLoginHint = (executor: Connection["executor"]): string =>
  executor === "codex-cli"
    ? "No browser on this machine: open the link below on any device and enter the code."
    : "No browser on this machine: open the link Claude prints on any device, sign in, then paste the code here.";

/** Runs the vendor's own interactive sign-in; Maia never sees the credential. */
export const runVendorLogin = (
  connection: Connection,
  options: VendorLoginOptions,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const localBrowser = hasLocalBrowser(process.env, process.platform);
    if (!localBrowser)
      process.stderr.write(`${headlessLoginHint(connection.executor)}\n`);
    const child = spawn(
      vendorFor(connection.executor).command,
      vendorLoginArguments(
        connection,
        effectiveLoginOptions(options, localBrowser),
      ),
      {
        env: vendorEnvironment(connection, process.env),
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", (code) => {
      resolve(code ?? 1);
    });
  });
