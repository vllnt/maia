import { type Connection, EXECUTOR_IDS } from "@maiaos/sdk";

import { type ExecutorKind, executorLabel } from "../creation/index.js";

/**
 * Whether a vendor has a usable account, from the Node's own records:
 * `signed-in` when an enabled Connection has a usage read without a
 * sign-in problem, `signed-out` when every Connection reports one,
 * `unchecked` before the Node reads usage and `none` without a Connection.
 */
export type VendorSignIn = "none" | "signed-in" | "signed-out" | "unchecked";

export type VendorAccount = {
  readonly connections: readonly Connection[];
  readonly executor: ExecutorKind;
  /** Adoption runs on the vendor's system-default Connection. */
  readonly hasSystemDefault: boolean;
  readonly label: string;
  /** Signing in needs a terminal; Maia never takes a credential in its UI. */
  readonly loginCommand: string;
  readonly signIn: VendorSignIn;
  readonly systemDefaultCommand: string;
};

/**
 * PLACEHOLDER seam for one-click "use the signed-in CLIs": the Node's
 * `connection.detect` and `connection.system.preview/confirm` are a pending
 * slice. Until this Node offers them, onboarding shows the command that
 * creates a system-default Connection, which uses the signed-in vendor CLI
 * unchanged, and `maia login` as the fallback.
 */
export type CliDetection = { readonly status: "not-on-this-node" };

const VENDORS = [
  { executor: EXECUTOR_IDS.claudeCode, short: "claude" },
  { executor: EXECUTOR_IDS.codex, short: "codex" },
] as const;

const signInOf = (connections: readonly Connection[]): VendorSignIn => {
  if (connections.length === 0) return "none";
  if (
    connections.some(
      (connection) =>
        connection.state === "enabled" &&
        connection.usage !== undefined &&
        connection.usage.unavailable === undefined,
    )
  )
    return "signed-in";
  return connections.every(
    (connection) => connection.usage?.unavailable?.reason === "signed_out",
  )
    ? "signed-out"
    : "unchecked";
};

/** One row per vendor, whatever Connections the Node holds. */
export const projectAccounts = (
  connections: readonly Connection[],
): readonly VendorAccount[] =>
  VENDORS.map(({ executor, short }) => {
    const own = connections.filter(
      (connection) => connection.executor === executor,
    );
    return {
      connections: own,
      executor,
      hasSystemDefault: own.some(
        (connection) =>
          connection.configRoot.kind === "system-default" &&
          connection.state === "enabled",
      ),
      label: executorLabel(executor),
      loginCommand: `maia login ${short}`,
      signIn: signInOf(own),
      systemDefaultCommand: `maia connection create --name ${short} --harness ${executor} --root system-default`,
    };
  });
