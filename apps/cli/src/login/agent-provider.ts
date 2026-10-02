import type {
  MaiaAgentProvider,
  MaiaLoginInteraction,
  MaiaLoginQuestion,
  MaiaProviderAuthType,
} from "@maiaos/agent";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  recoverStdin,
} from "../command-line/index.js";

import { safeLoginError } from "./failure.js";

/**
 * The Maia agent's model providers: Pi's catalog and Pi's own sign-in. Maia
 * stores one credential per provider, so a second sign-in replaces the first.
 */
export type AgentProviderAccess = {
  readonly list: () => Effect.Effect<readonly MaiaAgentProvider[], unknown>;
  readonly login: (input: {
    readonly authType: MaiaProviderAuthType;
    readonly interaction: MaiaLoginInteraction;
    readonly providerId: string;
  }) => Effect.Effect<void, unknown>;
};

/** The agent package's Promise API, lifted once. */
const defaultAccess: AgentProviderAccess = {
  list: () =>
    Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        import("@maiaos/agent").then((agent) => agent.listMaiaAgentProviders()),
    }),
  login: (input) =>
    Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        import("@maiaos/agent").then((agent) =>
          agent.loginMaiaAgentProvider(input),
        ),
    }),
};

const access = (context: CommandContext): AgentProviderAccess =>
  context.dependencies.agentProviders ?? defaultAccess;

/** Messages Maia wrote itself; Maia swaps anything else from Pi for a fixed message. */
const isSafeError = (error: unknown): error is Error =>
  error instanceof CliArgumentError ||
  (error instanceof Error && error.name === "MaiaLoginError");

/** Keeps a safe error; any other failure becomes `failure`, a fixed message. */
const safely =
  (failure: string) =>
  (error: unknown): Error =>
    isSafeError(error) ? error : safeLoginError(failure);

const safeEffect = <TValue>(
  effect: Effect.Effect<TValue, unknown>,
  failure: string,
) => Effect.mapError(effect, safely(failure));

export const listAgentProviders = (context: CommandContext) =>
  safeEffect(
    access(context).list(),
    "Maia could not read the Maia agent's model providers.",
  );

const authLabel = (type: MaiaProviderAuthType): string =>
  type === "oauth" ? "subscription" : "API key";

const cancelled = () => new CliArgumentError("Sign-in cancelled.");

/** A numbered choice resolves to its id; an unknown answer refuses rather than guess. */
const chosen = (
  question: MaiaLoginQuestion,
  answer: string,
): Effect.Effect<string, CliArgumentError> => {
  const choices = question.choices ?? [];
  if (choices.length === 0) return Effect.succeed(answer);
  const choice =
    choices[Number(answer) - 1] ?? choices.find((item) => item.id === answer);
  return choice === undefined
    ? Effect.fail(
        new CliArgumentError(
          `Choose a number from 1 to ${String(choices.length)}.`,
        ),
      )
    : Effect.succeed(choice.id);
};

const promptAnswer = (context: CommandContext, question: MaiaLoginQuestion) =>
  context.io.prompt?.(`${question.message} `, {
    secret: question.secret,
    ...(question.signal === undefined ? {} : { signal: question.signal }),
  }) ?? Effect.undefined;

/** Asks at the terminal; Ctrl-C or Ctrl-D cancels the sign-in instead of answering. */
const askTerminal = (
  context: CommandContext,
  question: MaiaLoginQuestion,
): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    context.io.stderr(
      (question.choices ?? [])
        .map((choice, index) => `  ${String(index + 1)}) ${choice.label}\n`)
        .join(""),
    );
    const answer = yield* promptAnswer(context, question);
    if (answer === undefined) return yield* cancelled();
    return yield* chosen(question, answer);
  });

/** Pi's sign-in asks through Promise callbacks; each answer runs one prompt. */
const terminalInteraction = (
  context: CommandContext,
): MaiaLoginInteraction => ({
  ask: (question) => Effect.runPromise(askTerminal(context, question)),
  show: (text) => {
    context.io.stderr(`${text}\n`);
  },
});

/** An agent or script supplies the key on stdin; any other question refuses. */
const keyInteraction = (
  context: CommandContext,
  input: { readonly key: string; readonly providerId: string },
): MaiaLoginInteraction => ({
  ask: (question) =>
    question.secret
      ? Promise.resolve(input.key)
      : Promise.reject(
          new CliArgumentError(
            `'${input.providerId}' needs more than an API key: run 'maia login ${input.providerId}' at a terminal.`,
          ),
        ),
  show: (text) => {
    context.io.stderr(`${text}\n`);
  },
});

const findProvider = (
  providers: readonly MaiaAgentProvider[],
  providerId: string,
) => {
  const provider = providers.find((item) => item.id === providerId);
  return provider === undefined
    ? Effect.fail(
        new CliArgumentError(
          `Unknown login target '${providerId}'. Use claude, codex or a model provider; 'maia login' lists them.`,
        ),
      )
    : Effect.succeed(provider);
};

const askAuthType = (
  context: CommandContext,
  provider: MaiaAgentProvider,
): Effect.Effect<MaiaProviderAuthType, Error> =>
  safeEffect(
    askTerminal(context, {
      choices: provider.authTypes.map((type) => ({
        id: type,
        label: authLabel(type),
      })),
      message: `Sign ${provider.name} in with:`,
      secret: false,
    }),
    "Sign-in cancelled.",
  ).pipe(Effect.map((answer) => (answer === "oauth" ? "oauth" : "api_key")));

const stdinRefusal = (provider: MaiaAgentProvider) =>
  new CliArgumentError(
    `${provider.name} ${provider.stored === "oauth" ? "is signed in with a subscription" : "signs in with a subscription"}: run 'maia login ${provider.id}' at a terminal.`,
  );

/** A key on stdin never replaces a subscription; at a terminal a person sees what the sign-in replaces. */
const authTypeFor = (
  context: CommandContext,
  provider: MaiaAgentProvider,
  keyFromStdin: boolean,
): Effect.Effect<MaiaProviderAuthType, Error> => {
  if (keyFromStdin)
    return provider.authTypes.includes("api_key") && provider.stored !== "oauth"
      ? Effect.succeed("api_key")
      : Effect.fail(stdinRefusal(provider));
  if (provider.stored !== undefined)
    context.io.stderr(
      `This replaces the stored ${authLabel(provider.stored)} for ${provider.name}.\n`,
    );
  const [only, other] = provider.authTypes;
  return only !== undefined && other === undefined
    ? Effect.succeed(only)
    : askAuthType(context, provider);
};

type AgentLoginInput = {
  readonly atTerminal: boolean;
  readonly keyFromStdin: boolean;
  readonly providerId: string;
};

const readKey = (context: CommandContext) => {
  const stdin = context.io.stdin;
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : recoverStdin(
        stdin({ label: "API key", maxBytes: 8 * 1024, maxChunks: 8 }),
        safely("Maia could not read the key from standard input."),
      );
};

const interactionFor = (context: CommandContext, input: AgentLoginInput) =>
  input.keyFromStdin
    ? readKey(context).pipe(
        Effect.map((key) =>
          keyInteraction(context, { key, providerId: input.providerId }),
        ),
      )
    : Effect.succeed(terminalInteraction(context));

const refuseWithoutTerminal = (provider: MaiaAgentProvider) =>
  Effect.fail(
    new CliArgumentError(
      `${provider.name} signs in at a terminal: run 'maia login ${provider.id}' in one, or pass an API key with --api-key-stdin.`,
    ),
  );

/**
 * Signs the Maia agent in to one model provider through Pi's own flow:
 * subscription (OAuth) or API key at a terminal, or a key on stdin. Returns
 * the provider; the caller reports it.
 */
export const signInAgentProvider = (
  context: CommandContext,
  input: AgentLoginInput,
) =>
  Effect.gen(function* () {
    const providers = yield* listAgentProviders(context);
    const provider = yield* findProvider(providers, input.providerId);
    if (!input.keyFromStdin && !input.atTerminal)
      return yield* refuseWithoutTerminal(provider);
    const authType = yield* authTypeFor(context, provider, input.keyFromStdin);
    const interaction = yield* interactionFor(context, input);
    yield* safeEffect(
      access(context).login({
        authType,
        interaction,
        providerId: provider.id,
      }),
      `The ${provider.name} sign-in did not complete.`,
    );
    return provider;
  });
