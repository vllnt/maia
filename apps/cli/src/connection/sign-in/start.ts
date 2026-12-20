import { EXECUTOR_IDS } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  parseOptions,
  requirePositionals,
  writeSuccess,
} from "../../command-line/index.js";
import { commandIdentifier } from "../../local-node/index.js";
import { callNode, leaf } from "../node-call/index.js";
import {
  formatConnectionResult,
  redactConnectionResult,
} from "../output/index.js";
import { localBrowserAvailable } from "../vendor-login/index.js";

/** The flow a sign-in names, a device code or a pasted code; with neither, the account's executor decides. */
const readSigninFlow = (flags: ReadonlySet<string>) => {
  if (flags.has("--device-code") && flags.has("--pasted-code"))
    throw new CliArgumentError(
      "Give '--device-code' or '--pasted-code', not both.",
    );
  if (flags.has("--pasted-code")) return "pasted-code" as const;
  return flags.has("--device-code") ? ("device-code" as const) : undefined;
};

/** Sign-in through the Node, for a Node on another machine or a client without a terminal. */
const readConnectionSignin = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--device-code", "--pasted-code"]),
  );
  requirePositionals(parsed.positionals, 1);
  return {
    commandId: parsed.options.get("--command-id"),
    connection: parsed.positionals[0] ?? "",
    flow: readSigninFlow(parsed.flags),
  };
};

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

/** `maia connection login start <connection>`: the Node starts the vendor sign-in. */
export const runConnectionLoginStart = leaf(signInThroughNode);
