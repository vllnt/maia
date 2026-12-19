import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";

import {
  isMaiaOAuthCredential,
  type MaiaAuthFile,
  type MaiaOAuthCredential,
  parseMaiaAuthFile,
  resolveMaiaHome,
} from "@maiaos/agent";
import { Effect } from "effect";

import {
  prepareUserConfigurationRoot,
  readConfigurationFileHandle,
  sameConfigurationFileSnapshot,
} from "../configuration/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { CurrentAgentSettings } from "../settings/index.js";

import {
  isOwnedPrivatePoolFile,
  MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES,
  type PrivateProviderPoolFile,
} from "./pool-file.js";

export const MAX_PRIVATE_PROVIDER_POOL_FILES = 16;
const genericFailureMessage = "The Maia provider pool store is unavailable.";
const readFlags =
  constants.O_RDONLY |
  (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);

export type ProviderPoolStore = {
  readonly list: Effect.Effect<
    readonly PrivateProviderPoolFile[],
    NodeRuntimeError
  >;
};

const decodeUtf8 = (contents: Buffer): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(contents);

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const verifyFileSnapshot = async (
  handle: Awaited<ReturnType<typeof open>>,
  path: string,
  before: Stats,
): Promise<void> => {
  const [after, current, canonical] = await Promise.all([
    handle.stat(),
    lstat(path),
    realpath(path),
  ]);
  if (
    canonical !== path ||
    !sameConfigurationFileSnapshot(before, after) ||
    !sameConfigurationFileSnapshot(before, current) ||
    !isOwnedPrivatePoolFile(current)
  )
    throw new Error("unstable provider auth file");
};

const readAuthFile = async (directory: string): Promise<string | undefined> => {
  const path = join(directory, "auth.json");
  try {
    await lstat(path);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  const handle = await open(path, readFlags);
  try {
    const before = await handle.stat();
    if (
      !isOwnedPrivatePoolFile(before) ||
      before.size > MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES
    )
      throw new Error("unsafe provider auth file");
    const contents = await readConfigurationFileHandle(
      handle,
      MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES,
    );
    await verifyFileSnapshot(handle, path, before);
    return decodeUtf8(contents);
  } finally {
    await handle.close();
  }
};

const credentialIdFor = (providerId: string): string =>
  `credential_${providerId}`;

const projectOauthPool = (input: {
  readonly configuredModel?: string;
  readonly credential: MaiaOAuthCredential;
  readonly defaultProviderId: string;
  readonly providerId: string;
}): PrivateProviderPoolFile => ({
  credentials: [
    {
      auth: {
        access: input.credential.access,
        accountId: input.credential.accountId ?? input.providerId,
        expires: input.credential.expires,
        refresh: input.credential.refresh,
        type: "oauth",
      },
      available: true,
      credentialId: credentialIdFor(input.providerId),
    },
  ],
  default: input.providerId === input.defaultProviderId,
  model: input.configuredModel?.startsWith(`${input.providerId}/`)
    ? input.configuredModel
    : input.providerId,
  poolId: input.providerId,
  providerId: input.providerId,
  schemaVersion: 1,
});

const projectPools = (
  auth: MaiaAuthFile,
  configuredModel: string | undefined,
): readonly PrivateProviderPoolFile[] => {
  const oauth = Object.entries(auth)
    .filter((entry): entry is [string, MaiaOAuthCredential] =>
      isMaiaOAuthCredential(entry[1]),
    )
    .sort(([left], [right]) => left.localeCompare(right));
  if (oauth.length > MAX_PRIVATE_PROVIDER_POOL_FILES)
    throw new Error("invalid provider pool set");
  const configuredProvider = configuredModel?.split("/")[0];
  const defaultProviderId =
    configuredProvider !== undefined &&
    oauth.some(([providerId]) => providerId === configuredProvider)
      ? configuredProvider
      : oauth[0]?.[0];
  if (defaultProviderId === undefined) return [];
  return oauth.map(([providerId, credential]) =>
    projectOauthPool({
      ...(configuredModel === undefined ? {} : { configuredModel }),
      credential,
      defaultProviderId,
      providerId,
    }),
  );
};

const listAuthPools = async (
  userRootPath: string,
  configuredModel: string | undefined,
) => {
  try {
    await lstat(join(userRootPath, "auth.json"));
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const userRoot = await prepareUserConfigurationRoot(userRootPath);
  const text = await readAuthFile(userRoot.path);
  if (text === undefined) return [];
  return projectPools(parseMaiaAuthFile(text), configuredModel);
};

/** The Maia home `maia login` writes to: `MAIA_HOME`, else `~/.maia`. */
export const defaultProviderPoolUserRoot = (
  environment: NodeJS.ProcessEnv = process.env,
): string => resolveMaiaHome(environment);

/**
 * The provider pools of the Maia home's `auth.json`. `configuredModel` is
 * `agent.model` of the profile's `config.toml`, read once at start.
 */
export const makeProviderPoolStore = (
  userRootPath = defaultProviderPoolUserRoot(),
  configuredModel?: string,
): ProviderPoolStore => ({
  list: Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError("configuration_invalid", genericFailureMessage),
    try: () => listAuthPools(userRootPath, configuredModel),
  }),
});

/** The user's store, with the model the profile's `agent.model` names. */
export const configuredProviderPoolStore = Effect.map(
  CurrentAgentSettings,
  ({ model }) => makeProviderPoolStore(undefined, model),
);
