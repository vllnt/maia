import { Effect } from "effect";

import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeSuccess } from "../command-line/output.js";

import { readConnectionSignin } from "./input.js";
import { hasLocalBrowser } from "./login.js";
import { redactConnectionResult } from "./output/index.js";
import { callNode, resolveConnectionId } from "./resolve.js";

type SigninInput = ReturnType<typeof readConnectionSignin>;

const parseSignin = (tokens: readonly string[]) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("Invalid connection input."),
    try: () => readConnectionSignin(tokens),
  });

/** The sign-in binds the revision Maia reads right before it. */
const startSignin = (context: CommandContext, input: SigninInput) =>
  Effect.gen(function* () {
    const connectionId = yield* resolveConnectionId(context, input.connection);
    const shown = yield* callNode(context.dependencies.showConnection, (show) =>
      show({ connectionId }),
    );
    return yield* callNode(context.dependencies.startConnectionLogin, (start) =>
      start({
        commandId: input.commandId,
        connectionId,
        expectedRevision: shown.connection.revision,
        flow:
          input.flow === "device-code" ||
          !hasLocalBrowser(process.env, process.platform)
            ? "device-code"
            : "browser",
      }),
    );
  });

/**
 * `maia connection signin <connection>`: the Node starts the vendor sign-in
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
        context.json,
        context.io,
      );
      return 0;
    }),
  );
