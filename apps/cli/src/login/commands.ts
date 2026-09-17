import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeSuccess } from "../command-line/output.js";

const LOGIN_USAGE = "maia login vercel-ai-gateway --api-key-stdin";

const parseLoginArguments = (
  tokens: readonly string[],
  supportedProvider: string,
) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--api-key-stdin"]));
  requirePositionals(parsed.positionals, 1, LOGIN_USAGE);
  const providerId = parsed.positionals[0];
  if (providerId !== supportedProvider) {
    throw new CliArgumentError(
      "Usage: maia login vercel-ai-gateway --api-key-stdin. OAuth providers use maia agent /login.",
    );
  }
  if (!parsed.flags.has("--api-key-stdin")) {
    throw new CliArgumentError("Option '--api-key-stdin' is required.");
  }
  return providerId;
};

export const runLoginCommand = async (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const { VERCEL_AI_GATEWAY_PROVIDER, writeMaiaApiKeyCredential } =
    await import("@maiaos/agent");
  const providerId = parseLoginArguments(tokens, VERCEL_AI_GATEWAY_PROVIDER);
  if (context.io.stdin === undefined) {
    throw new CliArgumentError("Standard input is unavailable.");
  }
  const key = await context.io.stdin({
    label: "API key",
    maxBytes: 8 * 1024,
    maxChunks: 8,
  });
  await writeMaiaApiKeyCredential({ key, providerId });
  writeSuccess({ command: "login", providerId }, context.json, context.io);
  return 0;
};
