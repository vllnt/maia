import { EXECUTOR_IDS } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  writeSuccess,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

import { readConnectionSignin } from "./input.js";
import { localBrowserAvailable } from "./login.js";
import {
  formatConnectionResult,
  redactConnectionResult,
} from "./output/index.js";
import { callNode } from "./resolve.js";

type SigninInput = ReturnType<typeof readConnectionSignin>;

const parseSignin = (tokens: readonly string[]) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("Invalid connection input."),
    try: () => readConnectionSignin(tokens),
  });

/**
 * Without a flag, Claude Code takes a pasted code and any other account a
 * browser sign-in; a browser sign-in needs a browser here, else a device code.
 */
const flowFor = (
  flag: SigninInput["flow"],
  executor: string,
  localBrowser: boolean,
) => {
  const flow =
    flag ?? (executor === EXECUTOR_IDS.claudeCode ? "pasted-code" : "browser");
  return flow === "browser" && !localBrowser ? "device-code" : flow;
};

/** The sign-in binds the revision Maia reads right before it. */
const startSignin = (context: CommandContext, input: SigninInput) =>
  Effect.gen(function* () {
    const connectionId = input.connection;
    const shown = yield* callNode(context.dependencies.showConnection, (show) =>
      show({ connectionId }),
    );
    const commandId = yield* commandIdentifier(input.commandId);
    const localBrowser = yield* localBrowserAvailable;
    return yield* callNode(context.dependencies.startConnectionLogin, (start) =>
      start({
        commandId,
        connectionId,
        expectedRevision: shown.connection.revision,
        flow: flowFor(input.flow, shown.connection.executor, localBrowser),
      }),
    );
  });

/**
 * `maia connection login start <connection>`: the Node starts the vendor sign-in
 * and returns the link or code to open. For a Node on another machine, or a
 * client without a terminal; `add` and `login` sign in from this terminal.
 */
export const signInThroughNode = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  parseSignin(tokens).pipe(
    Effect.flatMap((input) => startSignin(context, input)),
    Effect.map((started) => {
      writeSuccess(
        { command: started.method, result: redactConnectionResult(started) },
        context,
        formatConnectionResult,
      );
      return 0;
    }),
  );
