import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { resolveMaiaAuthPath } from "../home/index.js";

export const VERCEL_AI_GATEWAY_PROVIDER = "vercel-ai-gateway";
export const MAX_MAIA_API_KEY_BYTES = 8 * 1024;
export const MAX_MAIA_AUTH_PROVIDERS = 16;
export const MAX_MAIA_OAUTH_TOKEN_BYTES = 32 * 1024;

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

export type MaiaOAuthCredential = {
  readonly access: string;
  readonly accountId?: string;
  readonly expires: number;
  readonly refresh: string;
  readonly type: "oauth";
};

export type MaiaApiKeyCredential = {
  readonly key: string;
  readonly type: "api_key";
};

export type MaiaProviderCredential = MaiaApiKeyCredential | MaiaOAuthCredential;

export type MaiaAuthFile = Readonly<Record<string, MaiaProviderCredential>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isBoundedString = (value: unknown, maximum: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  Buffer.byteLength(value, "utf8") <= maximum;

const isIdentifier = (value: unknown): value is string =>
  isBoundedString(value, 128) && identifierPattern.test(value);

export const assertMaiaApiKey = (key: string): string => {
  const trimmed = key.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    trimmed.includes("\n") ||
    Buffer.byteLength(trimmed, "utf8") > MAX_MAIA_API_KEY_BYTES
  ) {
    throw new TypeError("The API key is empty or exceeds its bound.");
  }
  return trimmed;
};

const parseOAuthCredential = (
  value: Record<string, unknown>,
): MaiaOAuthCredential => {
  if (
    value.type !== "oauth" ||
    !isBoundedString(value.access, MAX_MAIA_OAUTH_TOKEN_BYTES) ||
    !isBoundedString(value.refresh, MAX_MAIA_OAUTH_TOKEN_BYTES) ||
    typeof value.expires !== "number" ||
    !Number.isSafeInteger(value.expires) ||
    value.expires < 0 ||
    (value.accountId !== undefined && !isBoundedString(value.accountId, 512))
  ) {
    throw new TypeError("Maia auth.json contains an invalid OAuth credential.");
  }
  return {
    access: value.access,
    ...(value.accountId === undefined ? {} : { accountId: value.accountId }),
    expires: value.expires,
    refresh: value.refresh,
    type: "oauth",
  };
};

const parseApiKeyCredential = (
  value: Record<string, unknown>,
): MaiaApiKeyCredential => {
  if (value.type !== "api_key" || typeof value.key !== "string") {
    throw new TypeError(
      "Maia auth.json contains an invalid API key credential.",
    );
  }
  return { key: assertMaiaApiKey(value.key), type: "api_key" };
};

export const parseMaiaAuthFile = (text: string): MaiaAuthFile => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new TypeError("Maia auth.json must contain an object.");
  }
  const providerIds = Object.keys(parsed);
  if (providerIds.length > MAX_MAIA_AUTH_PROVIDERS) {
    throw new TypeError("Maia auth.json exceeds the provider bound.");
  }
  return providerIds.reduce<Record<string, MaiaProviderCredential>>(
    (auth, providerId) => {
      const credential = parsed[providerId];
      if (!isIdentifier(providerId) || !isRecord(credential)) {
        throw new TypeError("Maia auth.json contains an invalid provider.");
      }
      if (credential.type === "oauth") {
        return { ...auth, [providerId]: parseOAuthCredential(credential) };
      }
      if (credential.type === "api_key") {
        return { ...auth, [providerId]: parseApiKeyCredential(credential) };
      }
      throw new TypeError(
        "Maia auth.json contains an unknown credential type.",
      );
    },
    {},
  );
};

export const isMaiaOAuthCredential = (
  value: MaiaProviderCredential,
): value is MaiaOAuthCredential => value.type === "oauth";

const readAuthObject = async (
  authPath: string,
): Promise<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(authPath, "utf8"));
    if (!isRecord(parsed)) {
      throw new TypeError("Maia auth.json must contain an object.");
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
};

export const writeMaiaApiKeyCredential = async (input: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly key: string;
  readonly providerId: string;
}): Promise<string> => {
  const key = assertMaiaApiKey(input.key);
  const authPath = resolveMaiaAuthPath(input.environment ?? process.env);
  const current = await readAuthObject(authPath);
  current[input.providerId] = { key, type: "api_key" };
  await mkdir(dirname(authPath), { mode: 0o700, recursive: true });
  await writeFile(authPath, `${JSON.stringify(current)}\n`, { mode: 0o600 });
  await chmod(authPath, 0o600);
  return authPath;
};
