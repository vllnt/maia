import { chmod, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, resolve } from "node:path";

import { Effect } from "effect";

import type { PrivateProviderCredential } from "../../provider/pool-file.js";

import { PiRpcFailure, piRpcFailure } from "./contract/index.js";

const authFailure = (): PiRpcFailure =>
  piRpcFailure(
    "invalid_request",
    "The node-private Pi RPC credential file could not be written.",
  );

const requirePrivateAgentDirectory = (agentDirectory: string): string => {
  if (
    !isAbsolute(agentDirectory) ||
    normalize(agentDirectory) !== agentDirectory ||
    resolve(agentDirectory) !== agentDirectory
  ) {
    throw authFailure();
  }
  return agentDirectory;
};

export const writePiRpcAuthFile = (
  agentDirectory: string,
  providerId: string,
  auth: PrivateProviderCredential["auth"],
): Effect.Effect<void, PiRpcFailure> =>
  Effect.tryPromise({
    catch: (error) => (error instanceof PiRpcFailure ? error : authFailure()),
    try: async () => {
      const directory = requirePrivateAgentDirectory(agentDirectory);
      const authPath = join(directory, "auth.json");
      const payload = {
        [providerId]: {
          access: auth.access,
          accountId: auth.accountId,
          expires: auth.expires,
          refresh: auth.refresh,
          type: "oauth",
        },
      };
      await writeFile(authPath, `${JSON.stringify(payload)}\n`, {
        mode: 0o600,
      });
      await chmod(authPath, 0o600);
    },
  });
