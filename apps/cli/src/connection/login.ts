import process from "node:process";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type { Connection } from "@maiaos/sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";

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

/** The account variable of a vendor CLI: set for maia-managed, unset for system-default. */
export const vendorEnvironmentChanges = (
  connection: Connection,
): Readonly<Record<string, string | undefined>> => ({
  [vendorFor(connection.executor).variable]:
    connection.configRoot.kind === "maia-managed"
      ? connection.configRoot.path
      : undefined,
});

/** The environment a vendor CLI sees for one account; system-default unsets the variable. */
export const vendorEnvironment = (
  connection: Connection,
  base: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const changes = vendorEnvironmentChanges(connection);
  const kept = Object.entries(base).filter(([name]) => !(name in changes));
  return Object.fromEntries([
    ...kept,
    ...Object.entries(changes).filter(([, value]) => value !== undefined),
  ]);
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

const BROWSER_VARIABLES = [
  "DISPLAY",
  "SSH_CLIENT",
  "SSH_CONNECTION",
  "SSH_TTY",
  "WAYLAND_DISPLAY",
] as const;

/** Whether a local browser can reach the person, from the configured environment. */
export const localBrowserAvailable: Effect.Effect<boolean> = Effect.forEach(
  BROWSER_VARIABLES,
  (name) =>
    Config.option(Config.String(name)).pipe(
      Effect.map((value) => [name, Option.getOrUndefined(value)] as const),
    ),
).pipe(
  Effect.map((entries) =>
    hasLocalBrowser(
      Object.fromEntries(entries.filter(([, value]) => value !== undefined)),
      process.platform,
    ),
  ),
  Effect.orElseSucceed(() => hasLocalBrowser({}, process.platform)),
);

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

const spawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/**
 * Runs the vendor's own interactive sign-in in this terminal's process group;
 * Maia never sees the credential. A spawn failure fails; a signal exit is 1.
 */
export const runVendorLogin = (
  connection: Connection,
  options: VendorLoginOptions,
): Effect.Effect<number, unknown> =>
  Effect.gen(function* () {
    const localBrowser = yield* localBrowserAvailable;
    if (!localBrowser)
      process.stderr.write(`${headlessLoginHint(connection.executor)}\n`);
    const handle = yield* ChildProcess.make(
      vendorFor(connection.executor).command,
      vendorLoginArguments(
        connection,
        effectiveLoginOptions(options, localBrowser),
      ),
      {
        detached: false,
        env: vendorEnvironmentChanges(connection),
        extendEnv: true,
        stderr: "inherit",
        stdin: "inherit",
        stdout: "inherit",
      },
    );
    return yield* handle.exitCode.pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => 1),
    );
  }).pipe(Effect.scoped, Effect.provide(spawner));
