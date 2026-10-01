import type { Stats } from "node:fs";

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u;

export const MAX_PRIVATE_PROVIDER_CREDENTIALS = 32;
export const MAX_PRIVATE_PROVIDER_POOL_FILE_BYTES = 128 * 1024;

export type PrivateProviderCredential = {
  readonly auth: {
    readonly access: string;
    readonly accountId: string;
    readonly expires: number;
    readonly refresh: string;
    readonly type: "oauth";
  };
  /** Structural availability, not a live provider-health claim. */
  readonly available: boolean;
  readonly credentialId: string;
};

export type PrivateProviderPoolFile = {
  readonly credentials: readonly PrivateProviderCredential[];
  readonly default: boolean;
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
  readonly schemaVersion: 1;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
};

const isBoundedString = (value: unknown, maximum: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  Buffer.byteLength(value, "utf8") <= maximum;

const isIdentifier = (value: unknown): value is string =>
  isBoundedString(value, 128) && identifierPattern.test(value);

type OAuthRecord = PrivateProviderCredential["auth"];

const validAuth = (auth: Record<string, unknown>): auth is OAuthRecord =>
  hasExactKeys(auth, ["access", "accountId", "expires", "refresh", "type"]) &&
  auth.type === "oauth" &&
  isBoundedString(auth.access, 32 * 1024) &&
  (auth.refresh === "" || isBoundedString(auth.refresh, 32 * 1024)) &&
  isBoundedString(auth.accountId, 512) &&
  typeof auth.expires === "number" &&
  Number.isSafeInteger(auth.expires) &&
  auth.expires >= 0;

const parseCredential = (value: unknown): PrivateProviderCredential => {
  if (!isRecord(value) || !hasExactKeys(value, ["auth", "credentialId"]))
    throw new Error("invalid provider credential");
  const auth = value.auth;
  if (!isIdentifier(value.credentialId) || !isRecord(auth) || !validAuth(auth))
    throw new Error("invalid provider auth record");
  return {
    auth: {
      access: auth.access,
      accountId: auth.accountId,
      expires: auth.expires,
      refresh: auth.refresh,
      type: "oauth",
    },
    available: true,
    credentialId: value.credentialId,
  };
};

type PoolRecord = Omit<PrivateProviderPoolFile, "credentials"> & {
  readonly credentials: readonly unknown[];
};

const validPoolRecord = (value: Record<string, unknown>): value is PoolRecord =>
  hasExactKeys(value, [
    "credentials",
    "default",
    "model",
    "poolId",
    "providerId",
    "schemaVersion",
  ]) &&
  value.schemaVersion === 1 &&
  isIdentifier(value.poolId) &&
  isIdentifier(value.providerId) &&
  isBoundedString(value.model, 256) &&
  modelPattern.test(value.model) &&
  typeof value.default === "boolean" &&
  Array.isArray(value.credentials) &&
  value.credentials.length <= MAX_PRIVATE_PROVIDER_CREDENTIALS;

const optionalBoundedString = (value: unknown, maximum: number): boolean =>
  value === null || isBoundedString(value, maximum);

const optionalTimestamp = (value: unknown): boolean =>
  value === null ||
  (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

const importedLimitWindow = (value: unknown): boolean =>
  value === null ||
  (isRecord(value) &&
    hasExactKeys(value, ["resetsAt", "usedPercent", "windowMinutes"]) &&
    typeof value.usedPercent === "number" &&
    Number.isFinite(value.usedPercent) &&
    optionalTimestamp(value.resetsAt) &&
    (value.windowMinutes === null ||
      (typeof value.windowMinutes === "number" &&
        Number.isFinite(value.windowMinutes))));

const importedLimits = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  hasExactKeys(value, [
    "error",
    "exhaustedUntil",
    "primary",
    "status",
    "updatedAt",
    "weekly",
  ]) &&
  ["error", "exhausted", "logged-out", "ok", "unknown"].includes(
    String(value.status),
  ) &&
  optionalTimestamp(value.exhaustedUntil) &&
  optionalTimestamp(value.updatedAt) &&
  optionalBoundedString(value.error, 4096) &&
  importedLimitWindow(value.primary) &&
  importedLimitWindow(value.weekly);

const parseImportedCredential = (value: unknown): PrivateProviderCredential => {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "credential",
      "email",
      "id",
      "label",
      "lastKeepAliveAt",
      "limits",
      "nextKeepAliveAt",
    ]) ||
    !isIdentifier(value.id) ||
    !isBoundedString(value.label, 128) ||
    !optionalBoundedString(value.email, 320) ||
    !optionalTimestamp(value.lastKeepAliveAt) ||
    !optionalTimestamp(value.nextKeepAliveAt) ||
    !importedLimits(value.limits) ||
    !isRecord(value.credential) ||
    !validAuth(value.credential)
  )
    throw new Error("invalid imported provider credential");
  return {
    auth: value.credential,
    available: value.limits.status === "ok",
    credentialId: value.id,
  };
};

const validImportedCodexPool = (
  value: Record<string, unknown>,
): value is Record<string, unknown> & {
  readonly accounts: readonly unknown[];
} =>
  hasExactKeys(value, [
    "accounts",
    "activeAccountId",
    "auto",
    "pinnedAccountId",
    "version",
  ]) &&
  value.version === 1 &&
  typeof value.auto === "boolean" &&
  optionalBoundedString(value.activeAccountId, 128) &&
  optionalBoundedString(value.pinnedAccountId, 128) &&
  Array.isArray(value.accounts) &&
  value.accounts.length <= MAX_PRIVATE_PROVIDER_CREDENTIALS;

const parseImportedCodexPool = (
  value: Record<string, unknown>,
): PrivateProviderPoolFile => {
  if (!validImportedCodexPool(value))
    throw new Error("invalid imported provider pool file");
  const credentials = value.accounts.map(parseImportedCredential);
  const credentialIds = credentials.map(({ credentialId }) => credentialId);
  if (new Set(credentialIds).size !== credentialIds.length)
    throw new Error("duplicate imported provider credential");
  return {
    credentials,
    default: true,
    model: "openai-codex/gpt-5.5",
    poolId: "openai-codex",
    providerId: "openai-codex",
    schemaVersion: 1,
  };
};

export const parsePrivateProviderPoolFile = (
  text: string,
): PrivateProviderPoolFile => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error("invalid provider pool file");
  if (!validPoolRecord(value)) return parseImportedCodexPool(value);
  const credentials = value.credentials.map(parseCredential);
  const credentialIds = credentials.map(({ credentialId }) => credentialId);
  if (new Set(credentialIds).size !== credentialIds.length)
    throw new Error("duplicate provider credential");
  return {
    credentials,
    default: value.default,
    model: value.model,
    poolId: value.poolId,
    providerId: value.providerId,
    schemaVersion: 1,
  };
};

export const isOwnedPrivatePoolFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  metadata.nlink === 1 &&
  (typeof process.getuid !== "function" || metadata.uid === process.getuid()) &&
  (process.platform === "win32" || (metadata.mode & 0o777) === 0o600);
