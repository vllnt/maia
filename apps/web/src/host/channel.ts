import { useMemo } from "react";

import type { ShellChannel } from "@maiaos/sdk/shell";
import { Effect } from "effect";

import { type Connection, type Fault, readNode } from "../connection";

import { useHost } from "./context";
import { useResource } from "./use-resource";

/** A Node release of the canary or nightly line: what the Nightly app carries. */
const NIGHTLY_RELEASE = /^\d+\.\d+\.\d+-(?:canary|nightly)\.\d/u;

/**
 * The release channel a page shows (D-381: one rule for every host). A
 * shell names its own build's channel; a browser tab has no app of its
 * own, so the Node that served it decides: a canary or nightly release is
 * Nightly, and anything else, an unknown version included, is Stable.
 * @param shell - the shell's channel; none in a browser
 * @param nodeVersion - the Node's `node.status` version, when it said one
 * @returns the channel to show
 */
export const channelOf = (
  shell: ShellChannel | undefined,
  nodeVersion: string | undefined,
): ShellChannel => {
  if (shell !== undefined) return shell;
  return nodeVersion !== undefined && NIGHTLY_RELEASE.test(nodeVersion)
    ? "nightly"
    : "stable";
};

const NO_VERSION: Effect.Effect<string | undefined> = Effect.succeed();

const readNodeVersion = readNode((client, options) =>
  client.status(options),
).pipe(Effect.map(({ version }) => version));

/**
 * The page's release channel: the shell's capability in a shell window,
 * else the Node's version, read once. A shell window reads no version.
 * @returns the channel to show; Stable until the Node answers
 */
export const useChannel = (): ShellChannel => {
  const { shell } = useHost();
  const shellChannel = shell?.capabilities.channel;
  const program = useMemo<Effect.Effect<string | undefined, Fault, Connection>>(
    () => (shellChannel === undefined ? readNodeVersion : NO_VERSION),
    [shellChannel],
  );
  const version = useResource(program, "offline");
  return channelOf(
    shellChannel,
    version.status === "ready" ? version.value : undefined,
  );
};
