import { useMemo } from "react";

import type { ShellChannel } from "@maiaos/sdk/shell";
import { Effect, Option } from "effect";

import { type Connection, type Fault, readNode } from "../connection";

import { useHost } from "./context";
import { useResource } from "./use-resource";

/**
 * The release channel a page shows (D-381: one rule for every host). A
 * shell names its own app's channel. A browser tab has no app of its own,
 * so the Node that served it decides by its profile, the one each Desktop
 * app gives its Node: `nightly` is Nightly, `dev` is Dev, and any other
 * profile is Stable.
 * @param shell - the shell's channel; none in a browser
 * @param nodeProfile - the Node's `node.status` profile, when it answered
 * @returns the channel to show
 */
export const channelOf = (
  shell: ShellChannel | undefined,
  nodeProfile: string | undefined,
): ShellChannel => {
  if (shell !== undefined) return shell;
  return nodeProfile === "nightly" || nodeProfile === "dev"
    ? nodeProfile
    : "stable";
};

const NO_PROFILE: Effect.Effect<Option.Option<string>> = Effect.succeedNone;

const readNodeProfile = readNode((client, options) =>
  client.status(options),
).pipe(Effect.map(({ profile }) => Option.some(profile)));

/**
 * The page's release channel: the shell's capability in a shell window,
 * else the Node's profile, read once. A shell window reads no profile.
 * @returns the channel to show; Stable until the Node answers
 */
export const useChannel = (): ShellChannel => {
  const { shell } = useHost();
  const shellChannel = shell?.capabilities.channel;
  const program = useMemo<
    Effect.Effect<Option.Option<string>, Fault, Connection>
  >(
    () => (shellChannel === undefined ? readNodeProfile : NO_PROFILE),
    [shellChannel],
  );
  const profile = useResource(program, "offline");
  return channelOf(
    shellChannel,
    profile.status === "ready"
      ? Option.getOrUndefined(profile.value)
      : undefined,
  );
};
