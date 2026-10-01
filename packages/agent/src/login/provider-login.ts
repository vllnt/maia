import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  Provider,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import {
  assertMaiaApiKey,
  createMemoryCredentials,
  parseMaiaAuthFile,
} from "../auth/index.js";
import {
  resolveMaiaAgentDirectory,
  resolveMaiaAuthPath,
} from "../home/index.js";
import {
  bindMaiaOwnedPiAgentDirectory,
  enforcePiStartupNetworkPolicy,
} from "../runtime/index.js";

/** How a model provider signs the Maia agent in: a subscription (OAuth) or an API key. */
export type MaiaProviderAuthType = "api_key" | "oauth";

/** A Pi model provider the Maia agent can sign in to; Maia stores one credential per provider. */
export type MaiaAgentProvider = {
  readonly authTypes: readonly MaiaProviderAuthType[];
  readonly id: string;
  readonly name: string;
  readonly stored?: MaiaProviderAuthType;
};

/** One question a provider sign-in asks; `choices` lists the answers a selection accepts. */
export type MaiaLoginQuestion = {
  readonly choices?: readonly { readonly id: string; readonly label: string }[];
  readonly message: string;
  readonly secret: boolean;
  readonly signal?: AbortSignal;
};

/** The terminal side of a provider sign-in. */
export type MaiaLoginInteraction = {
  readonly ask: (question: MaiaLoginQuestion) => Promise<string>;
  readonly show: (text: string) => void;
};

/** A refusal or failure whose message is safe to print: it never quotes Pi's raw error. */
export class MaiaLoginError extends Error {
  override readonly name = "MaiaLoginError";
}

/**
 * Pi over Maia's `auth.json`. Reading never creates the file: without one,
 * the runtime sees an empty in-memory store.
 */
const openModelRuntime = (
  environment: NodeJS.ProcessEnv,
  purpose: "read" | "write",
) => {
  enforcePiStartupNetworkPolicy();
  const agentDirectory = resolveMaiaAgentDirectory(environment);
  bindMaiaOwnedPiAgentDirectory(agentDirectory);
  const authPath = resolveMaiaAuthPath(environment);
  const store =
    purpose === "read" && !existsSync(authPath)
      ? { credentials: createMemoryCredentials() }
      : { authPath };
  return ModelRuntime.create({
    allowModelNetwork: false,
    ...store,
    modelsPath: join(agentDirectory, "models.json"),
    refreshOnCreate: false,
  });
};

const authTypesOf = (provider: Provider): MaiaProviderAuthType[] => [
  ...(provider.auth.oauth === undefined ? [] : (["oauth"] as const)),
  ...(provider.auth.apiKey?.login === undefined ? [] : (["api_key"] as const)),
];

/** Pi providers that offer a sign-in, with the credential Maia already stores for each. */
export const listMaiaAgentProviders = async (
  environment: NodeJS.ProcessEnv = process.env,
): Promise<readonly MaiaAgentProvider[]> => {
  const runtime = await openModelRuntime(environment, "read");
  const credentials = await runtime.listCredentials();
  const stored = new Map(
    credentials.map((item) => [item.providerId, item.type]),
  );
  return runtime
    .getProviders()
    .map((provider) => {
      const type = stored.get(provider.id);
      return {
        authTypes: authTypesOf(provider),
        id: provider.id,
        name: provider.name,
        ...(type === undefined ? {} : { stored: type }),
      };
    })
    .filter((provider) => provider.authTypes.length > 0)
    .toSorted((left, right) => left.name.localeCompare(right.name));
};

const describeEvent = (event: AuthEvent): string => {
  switch (event.type) {
    case "auth_url": {
      const hint =
        event.instructions === undefined ? "" : `\n${event.instructions}`;
      return `Open this URL to sign in:\n  ${event.url}${hint}`;
    }
    case "device_code":
      return `Open ${event.verificationUri} and enter the code ${event.userCode}.`;

    case "info": {
      const links = (event.links ?? []).map((link) => `  ${link.url}`);
      return [event.message, ...links].join("\n");
    }
    case "progress":
      return event.message;
  }
};

const questionOf = (prompt: AuthPrompt): MaiaLoginQuestion => ({
  message: prompt.message,
  secret: prompt.type === "secret",
  ...(prompt.signal === undefined ? {} : { signal: prompt.signal }),
  ...(prompt.type === "select"
    ? {
        choices: prompt.options.map((option) => ({
          id: option.id,
          label: option.label,
        })),
      }
    : {}),
});

/** A secret reaches Pi when Maia's own parser accepts it as a key, and never otherwise. */
const checkedSecret = (question: MaiaLoginQuestion, answer: string): string => {
  if (!question.secret) return answer;
  try {
    return assertMaiaApiKey(answer);
  } catch {
    throw new MaiaLoginError("The key is empty, spans lines or is too long.");
  }
};

/** Errors the terminal side raises (such as a cancel) pass through unchanged. */
const piInteraction = (
  interaction: MaiaLoginInteraction,
  own: WeakSet<object>,
): AuthInteraction => ({
  notify: (event) => {
    interaction.show(describeEvent(event));
  },
  prompt: (prompt) => {
    const question = questionOf(prompt);
    return interaction.ask(question).then(
      (answer) => checkedSecret(question, answer),
      (error: unknown) => {
        if (typeof error === "object" && error !== null) own.add(error);
        throw error;
      },
    );
  },
});

/** Maia's own readers (the Node's provider pools) must accept the whole file. */
const assertReadableAuthFile = async (authPath: string): Promise<void> => {
  if (!existsSync(authPath)) return;
  parseMaiaAuthFile(await readFile(authPath, "utf8"));
};

const safeFailure = (
  error: unknown,
  own: WeakSet<object>,
  providerName: string,
): Error =>
  error instanceof MaiaLoginError || (error instanceof Error && own.has(error))
    ? error
    : new MaiaLoginError(`The ${providerName} sign-in did not complete.`);

const keepReadable = async (
  runtime: ModelRuntime,
  input: { readonly authPath: string; readonly provider: Provider },
): Promise<void> => {
  try {
    await assertReadableAuthFile(input.authPath);
  } catch {
    await runtime.logout(input.provider.id).catch(() => {
      throw new MaiaLoginError(
        `Maia cannot use the credential ${input.provider.name} returned and could not remove it: run 'maia login ${input.provider.id}' again.`,
      );
    });
    throw new MaiaLoginError(
      `Maia cannot use the credential ${input.provider.name} returned, so it was removed.`,
    );
  }
};

/**
 * Runs Pi's own sign-in for one provider and stores the credential in the
 * Maia agent's `auth.json`, replacing the provider's previous credential.
 * The file must parse before and after; a credential Maia cannot read is
 * removed again.
 */
export const loginMaiaAgentProvider = async (input: {
  readonly authType: MaiaProviderAuthType;
  readonly environment?: NodeJS.ProcessEnv;
  readonly interaction: MaiaLoginInteraction;
  readonly providerId: string;
}): Promise<void> => {
  const environment = input.environment ?? process.env;
  const authPath = resolveMaiaAuthPath(environment);
  await assertReadableAuthFile(authPath).catch(() => {
    throw new MaiaLoginError(
      "Maia auth.json is not valid; fix or move it before signing in.",
    );
  });
  const runtime = await openModelRuntime(environment, "write");
  const provider = runtime.getProvider(input.providerId);
  if (provider === undefined) {
    throw new MaiaLoginError(`Unknown model provider '${input.providerId}'.`);
  }
  const own = new WeakSet<object>();
  await runtime
    .login(provider.id, input.authType, piInteraction(input.interaction, own))
    .catch((error: unknown) => {
      throw safeFailure(error, own, provider.name);
    });
  await keepReadable(runtime, { authPath, provider });
};
