import type { StreamRelayEvent } from "../../stream/index.js";
import type { ShellChannelOpener, ShellStreamInvoke } from "../relay/index.js";

export type ShellCall = {
  readonly command: Parameters<ShellStreamInvoke>[0];
  readonly parameters: Record<string, unknown>;
};

const SUBSCRIBES = new Set(["observation_subscribe", "session_attach"]);

/** A field of a value typed `unknown`; none for anything but an object. */
export const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

const messageIdOf = (subscribe: unknown): string =>
  String(fieldOf(subscribe, "messageId"));

/**
 * A stand-in for a shell's stream commands. It records every call, hands
 * each opened channel a number, and answers the n-th subscription by sending
 * `script(messageId, n)` on the channel that subscription opened.
 */
export const scriptedShell = (
  script: (
    messageId: string,
    subscription: number,
  ) => readonly StreamRelayEvent[],
) => {
  const calls: ShellCall[] = [];
  const channels: ((event: StreamRelayEvent) => void)[] = [];
  const subscriptions = { count: 0 };
  const openChannel: ShellChannelOpener = (onEvent) => {
    channels.push(onEvent);
    return { channel: channels.length };
  };
  const invoke: ShellStreamInvoke = (command, parameters) => {
    calls.push({ command, parameters });
    if (SUBSCRIBES.has(command)) {
      subscriptions.count += 1;
      const send = channels.at(-1);
      script(messageIdOf(parameters.subscribe), subscriptions.count).forEach(
        (event) => send?.(event),
      );
    }
    return Promise.resolve();
  };
  return { calls, invoke, openChannel };
};

/**
 * A stand-in for a shell's plain commands. It records the arguments of every
 * call as the host's `invoke` got them, so a call with no parameter
 * records one argument, and answers each call with `answer(command)`.
 */
export const scriptedCommands = (
  answer: (command: string) => Promise<unknown>,
) => {
  const sent: unknown[][] = [];
  const invoke = (
    ...sentArguments: [command: string, parameters?: unknown]
  ): Promise<unknown> => {
    sent.push(sentArguments);
    return answer(sentArguments[0]);
  };
  return { invoke, sent };
};

/** The host's ID source: `observation_1`, `attach_2`, and so on. */
export const numberedIds = () => {
  let next = 0;
  return (prefix: string): string => `${prefix}_${String((next += 1))}`;
};
