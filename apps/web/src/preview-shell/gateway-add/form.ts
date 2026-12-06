import {
  isConnectionName,
  isEndpointBaseUrl,
  isGatewayKeyEnvironment,
  isLoopbackGatewayBaseUrl,
} from "@maiaos/protocol";

import type { GatewayAsk } from "./slot";

/** The variable Maia reserves for a gateway's key; a second gateway suffixes it. */
export const DEFAULT_KEY_ENV = "MAIA_GATEWAY_API_KEY";

/** Why the Node would refuse this name; none for a free, well-formed one. */
const nameError = (name: string, taken: ReadonlySet<string>) => {
  if (!isConnectionName(name))
    return "The name uses lower-case letters, digits and dashes, and starts with a letter.";
  return taken.has(name) ? "An account already has this name." : undefined;
};

/**
 * Why the Node would refuse this base URL, in the words of `maia login
 * gateway` and of the Node: a paired page adds a gateway on the Node's
 * loopback alone, since the Node sends the key to it (D-356).
 */
const baseUrlError = (baseUrl: string) => {
  if (baseUrl === "") return "Enter the gateway's base URL.";
  if (/\/v1\/?$/u.test(baseUrl))
    return "Leave '/v1' out of the base URL; Maia adds it for each request.";
  if (!isEndpointBaseUrl(baseUrl))
    return "The base URL must be https, or http to a loopback host, without credentials, query, fragment, trailing slash or '/v1'.";
  return isLoopbackGatewayBaseUrl(baseUrl)
    ? undefined
    : "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.";
};

const keyVariableError = (variable: string) =>
  isGatewayKeyEnvironment(variable)
    ? undefined
    : "Name MAIA_GATEWAY_API_KEY or a MAIA_GATEWAY_API_KEY_<SUFFIX> variable, the suffix in upper-case letters and digits.";

export type GatewayErrors = Partial<Record<keyof GatewayAsk, string>>;

/** Each field's problem; an empty record when the form may go to the Node, which checks it again. */
export const gatewayErrors = (
  ask: GatewayAsk,
  taken: ReadonlySet<string>,
): GatewayErrors => {
  const name = nameError(ask.name, taken);
  const baseUrl = baseUrlError(ask.baseUrl);
  const keyVariable = keyVariableError(ask.apiKeyEnv);
  return {
    ...(name === undefined ? {} : { name }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(keyVariable === undefined ? {} : { apiKeyEnv: keyVariable }),
  };
};

const PLAIN_WORD = /^[A-Za-z0-9._:/@%+=,-]+$/u;

/** One shell word: as typed for a plain value, single-quoted otherwise, a placeholder for an empty one. */
const shellWord = (value: string, placeholder: string) => {
  if (value === "") return placeholder;
  return PLAIN_WORD.test(value)
    ? value
    : `'${value.replaceAll("'", String.raw`'\''`)}'`;
};

/** The command that takes the key itself on standard input, at a terminal on the Node's machine, for any base URL. */
export const stdinCommand = (name: string, baseUrl: string): string =>
  `maia login gateway --name ${shellWord(name, "<name>")} --base-url ${shellWord(baseUrl, "<url>")} --api-key-stdin`;
