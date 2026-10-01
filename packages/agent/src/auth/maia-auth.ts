export const MAX_MAIA_API_KEY_BYTES = 8 * 1024;
/** Pi's catalog lists about 40 providers; Maia keeps one credential per provider. */
export const MAX_MAIA_AUTH_PROVIDERS = 64;
export const MAX_MAIA_OAUTH_TOKEN_BYTES = 32 * 1024;
const MAX_MAIA_PROVIDER_ENV_ENTRIES = 16;

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const environmentNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export type MaiaOAuthCredential = {
  readonly access: string;
  readonly accountId?: string;
  readonly expires: number;
  readonly refresh: string;
  readonly type: "oauth";
};

/** Pi stores a key, provider environment values (such as a region), both, or neither for ambient credentials. */
export type MaiaApiKeyCredential = {
  readonly env?: Readonly<Record<string, string>>;
  readonly key?: string;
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

/** A token that may be empty: OpenRouter's subscription stores no refresh token. */
const isOptionalToken = (value: unknown): value is string =>
  typeof value === "string" &&
  Buffer.byteLength(value, "utf8") <= MAX_MAIA_OAUTH_TOKEN_BYTES;

const parseOAuthCredential = (
  value: Record<string, unknown>,
): MaiaOAuthCredential => {
  if (
    value.type !== "oauth" ||
    !isBoundedString(value.access, MAX_MAIA_OAUTH_TOKEN_BYTES) ||
    !isOptionalToken(value.refresh) ||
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

const providerSetting = ([name, setting]: [string, unknown]): [
  string,
  string,
][] =>
  environmentNamePattern.test(name) &&
  isBoundedString(setting, MAX_MAIA_API_KEY_BYTES)
    ? [[name, setting]]
    : [];

const parseProviderEnvironment = (
  value: unknown,
): Readonly<Record<string, string>> => {
  const entries = isRecord(value) ? Object.entries(value) : [];
  const settings = entries.flatMap(providerSetting);
  if (
    !isRecord(value) ||
    entries.length > MAX_MAIA_PROVIDER_ENV_ENTRIES ||
    settings.length !== entries.length
  ) {
    throw new TypeError("Maia auth.json contains invalid provider settings.");
  }
  return Object.fromEntries(settings);
};

const parseApiKeyCredential = (
  value: Record<string, unknown>,
): MaiaApiKeyCredential => {
  if (
    value.type !== "api_key" ||
    (value.key !== undefined && typeof value.key !== "string")
  ) {
    throw new TypeError(
      "Maia auth.json contains an invalid API key credential.",
    );
  }
  return {
    ...(value.env === undefined
      ? {}
      : { env: parseProviderEnvironment(value.env) }),
    ...(typeof value.key === "string"
      ? { key: assertMaiaApiKey(value.key) }
      : {}),
    type: "api_key",
  };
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
