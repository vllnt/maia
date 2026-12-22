import process from "node:process";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
  requireNoArguments,
  writeSuccess,
} from "../command-line/index.js";

import { frameLines, plainLines } from "./frame.js";
import { loadPiTui } from "./terminal/index.js";
import {
  DashboardTerminal,
  type Screen,
  type TerminalFailure,
  terminalLayer,
} from "./terminal/index.js";

const DEFAULT_PROFILE = "default";

const profileOf = ({ profile }: CommandContext): string =>
  profile ?? DEFAULT_PROFILE;

const screenOf = (context: CommandContext): Screen => ({
  quitKeys: ["q", "ctrl+c"],
  render: (size) => frameLines(profileOf(context), size),
});

const refuseSession = (context: CommandContext): number =>
  reportError(
    {
      code: "role_denied",
      message: "The dashboard is for a person at a terminal, not a Session.",
      retryable: false,
    },
    context,
  );

const printPlain = (context: CommandContext): number => {
  const profile = profileOf(context);
  writeSuccess(
    { command: "dashboard", profile },
    context,
    () => `${plainLines(profile).join("\n")}\n`,
  );
  return 0;
};

/** No terminal is a usage error; a missing pi-tui or a failed callback is an internal one. */
const reportFailure = (
  error: TerminalFailure,
  context: CommandContext,
): Effect.Effect<number, CliArgumentError> =>
  error.reason === "no-terminal"
    ? Effect.fail(
        new CliArgumentError(
          "The dashboard needs a terminal on standard input and output; pass --plain for plain text.",
        ),
      )
    : Effect.succeed(
        reportError(
          {
            code: "internal_error",
            message:
              error.reason === "missing"
                ? "The dashboard cannot load its terminal library; next: reinstall Maia."
                : "The dashboard failed while drawing; the terminal was restored.",
            retryable: false,
          },
          context,
        ),
      );

/** Shows a screen on the terminal service, as `maia dashboard` does. */
export const showScreen = (
  screen: Screen,
  context: CommandContext,
): Effect.Effect<number, CliArgumentError, DashboardTerminal> =>
  DashboardTerminal.use((terminal) => terminal.run(screen)).pipe(
    Effect.catchTag("TerminalFailure", (error) =>
      reportFailure(error, context),
    ),
  );

/**
 * `maia dashboard [--plain]`. A Session credential exits 77 before anything
 * else, in every mode; `--plain` prints the static text and reads no input.
 */
export const showDashboard = (
  tokens: readonly string[],
  context: CommandContext,
): Effect.Effect<number, CliArgumentError, DashboardTerminal> =>
  Effect.gen(function* () {
    const credential = yield* Effect.orDie(
      Config.option(Config.String("MAIA_SESSION_CREDENTIAL")),
    );
    if (Option.isSome(credential)) return refuseSession(context);
    const plain = tokens[0] === "--plain";
    requireNoArguments(plain ? tokens.slice(1) : tokens, "dashboard");
    return plain
      ? printPlain(context)
      : yield* showScreen(screenOf(context), context);
  });

const processTerminal = terminalLayer(process, loadPiTui());

export const runDashboard = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  showDashboard(tokens, context).pipe(Effect.provide(processTerminal));
