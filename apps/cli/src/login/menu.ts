import type { MaiaAgentProvider } from "@maiaos/agent";
import { type Connection, EXECUTOR_IDS } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
} from "../command-line/index.js";
import {
  callNode,
  describeConnection,
  redactConnection,
} from "../connection/index.js";

import { listAgentProviders, signInAgentProvider } from "./agent-provider.js";
import { loginFailureMessage } from "./failure.js";
import {
  describeAgentProvider,
  formatAccounts,
  formatSignedInProviders,
} from "./output/index.js";
import { signInHere } from "./vendor-account.js";
import {
  nextFreeName,
  type Vendor,
  vendorExecutor,
  type VendorLoginInput,
} from "./vendor-input.js";

const MENU = [
  "",
  "  1) Add a Codex account",
  "  2) Add a Claude Code account",
  "  3) Sign a worker account in again",
  "  4) Sign the Maia agent in to a model provider",
  "  q) Quit",
  "",
].join("\n");

const say = (context: CommandContext, text: string) =>
  Effect.sync(() => {
    context.io.stderr(`${text}\n`);
  });

/** One answer; Ctrl-C or Ctrl-D cancels the step instead of answering it. */
const ask = (
  context: CommandContext,
  question: string,
): Effect.Effect<string, CliArgumentError> => {
  const prompt = context.io.prompt;
  return prompt === undefined
    ? Effect.fail(new CliArgumentError("Sign-in cancelled."))
    : prompt(question).pipe(
        Effect.flatMap((answer) =>
          answer === undefined
            ? Effect.fail(new CliArgumentError("Sign-in cancelled."))
            : Effect.succeed(answer),
        ),
      );
};

/** Without a reachable Node the menu still signs model providers in. */
const listAccounts = (context: CommandContext) =>
  callNode(context.dependencies.listConnections, (list) =>
    list({ limit: 100 }),
  ).pipe(
    Effect.map((result): Pick<Logins, "accounts"> => ({
      accounts: result.items,
    })),
    Effect.catch((error: unknown) =>
      say(
        context,
        `Worker accounts are unavailable: ${loginFailureMessage(error)}`,
      ).pipe(Effect.as<Pick<Logins, "accounts">>({})),
    ),
  );

/** Without a reachable Node, `accounts` stays absent. */
type Logins = {
  readonly accounts?: readonly Connection[];
  readonly providers: readonly MaiaAgentProvider[];
};

const showLogins = (context: CommandContext, logins: Logins) =>
  Effect.sync(() => {
    const accounts =
      logins.accounts === undefined
        ? ""
        : formatAccounts(logins.accounts.map(redactConnection));
    context.io.stderr(
      `${accounts}${formatSignedInProviders(logins.providers)}`,
    );
  });

/** Asks for a name, proposing the next free one; Enter keeps the proposal. */
const askName = (
  context: CommandContext,
  vendor: Vendor,
  accounts: readonly Connection[],
) => {
  const proposal = nextFreeName(
    vendor,
    new Set(accounts.map((account) => account.name)),
  );
  return ask(context, `Name [${proposal}]: `).pipe(
    Effect.map((answer) => (answer === "" ? proposal : answer)),
  );
};

const addAccount = (
  context: CommandContext,
  vendor: Vendor,
  accounts: readonly Connection[],
) =>
  askName(context, vendor, accounts).pipe(
    Effect.flatMap((name) => {
      const executor = vendorExecutor(vendor);
      return executor === undefined
        ? Effect.void
        : signInHere(context, {
            deviceCode: false,
            executor,
            name,
            vendor,
          } satisfies VendorLoginInput).pipe(
            Effect.flatMap((connection) =>
              say(
                context,
                `Signed in: ${describeConnection(redactConnection(connection))}`,
              ),
            ),
          );
    }),
  );

const signInAgain = (
  context: CommandContext,
  accounts: readonly Connection[],
) =>
  ask(context, "Account name: ").pipe(
    Effect.flatMap((name) => {
      const account = accounts.find((item) => item.name === name);
      if (account === undefined)
        return say(context, `No account is named '${name}'.`);
      if (account.executor === "gateway")
        return say(
          context,
          `'${name}' is a gateway; it signs in with its API key, not a vendor login.`,
        );
      const vendor: Vendor =
        account.executor === EXECUTOR_IDS.codex ? "codex" : "claude";
      return signInHere(context, {
        deviceCode: false,
        executor: account.executor,
        name: account.name,
        vendor,
      }).pipe(Effect.asVoid);
    }),
  );

/** Numbered providers; answer with the number or the provider id. */
const signInProvider = (
  context: CommandContext,
  providers: readonly MaiaAgentProvider[],
) =>
  say(
    context,
    providers
      .map(
        (provider, index) =>
          `  ${String(index + 1)}) ${describeAgentProvider(provider)}`,
      )
      .join("\n"),
  ).pipe(
    Effect.andThen(ask(context, "Provider (number or id): ")),
    Effect.flatMap((answer) => {
      const providerId = providers[Number(answer) - 1]?.id ?? answer;
      return providerId === ""
        ? Effect.void
        : signInAgentProvider(context, {
            atTerminal: true,
            keyFromStdin: false,
            providerId,
          }).pipe(
            Effect.flatMap((provider) =>
              say(context, `The Maia agent is signed in to ${provider.name}.`),
            ),
          );
    }),
  );

const choose = (context: CommandContext, choice: string, logins: Logins) => {
  const accounts = logins.accounts ?? [];
  if (choice === "1") return addAccount(context, "codex", accounts);
  if (choice === "2") return addAccount(context, "claude", accounts);
  if (choice === "3") return signInAgain(context, accounts);
  return choice === "4"
    ? signInProvider(context, logins.providers)
    : say(context, "Choose 1, 2, 3, 4 or q.");
};

/**
 * One round: show accounts, take a choice; a failed sign-in keeps the menu
 * open. Answers whether the menu closes.
 */
const round = (
  context: CommandContext,
): Effect.Effect<boolean, unknown, CliServices> =>
  Effect.gen(function* () {
    const logins: Logins = {
      ...(yield* listAccounts(context)),
      providers: yield* listAgentProviders(context),
    };
    yield* showLogins(context, logins);
    yield* say(context, MENU);
    const choice = yield* ask(context, "> ").pipe(
      Effect.orElseSucceed(() => "q"),
    );
    if (choice === "q" || choice === "") return true;
    yield* choose(context, choice, logins).pipe(
      Effect.catch((error: unknown) =>
        say(context, loginFailureMessage(error)),
      ),
    );
    return false;
  });

/** `maia login` at a terminal: see every sign-in, then add or renew one with the keyboard. */
export const runLoginMenu = (
  context: CommandContext,
): Effect.Effect<number, unknown, CliServices> =>
  Effect.repeat(round(context), { until: (closed) => closed }).pipe(
    Effect.as(0),
  );
