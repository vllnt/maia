import type {
  Connection,
  ConnectionCapacitySetResult,
  ConnectionCreateResult,
  ConnectionListResult,
  ConnectionLoginStartResult,
  ConnectionShowResult,
  ConnectionStateSetResult,
  ConnectionUsage,
  ConnectionUsageShowResult,
} from "@maiaos/sdk";

export type ConnectionResult =
  | ConnectionCapacitySetResult
  | ConnectionCreateResult
  | ConnectionListResult
  | ConnectionLoginStartResult
  | ConnectionShowResult
  | ConnectionStateSetResult
  | ConnectionUsageShowResult;

/** Output never carries account paths; the root kind is enough for an operator or model. */
export type RedactedConnection = Omit<Connection, "configRoot"> & {
  readonly configRoot: { readonly kind: Connection["configRoot"]["kind"] };
};
type RedactedSingle<TResult extends { readonly connection: Connection }> = Omit<
  TResult,
  "connection"
> & { readonly connection: RedactedConnection };
export type RedactedConnectionResult =
  | (Omit<ConnectionListResult, "items"> & {
      readonly items: readonly RedactedConnection[];
    })
  | RedactedSingle<ConnectionCapacitySetResult>
  | RedactedSingle<ConnectionCreateResult>
  | RedactedSingle<ConnectionLoginStartResult>
  | RedactedSingle<ConnectionShowResult>
  | RedactedSingle<ConnectionStateSetResult>
  | RedactedSingle<ConnectionUsageShowResult>
  | {
      readonly connection: RedactedConnection;
      readonly method: "connection.add" | "connection.login";
    };
export type CliConnectionResult = {
  readonly command: RedactedConnectionResult["method"];
  readonly result: RedactedConnectionResult;
};

export const redactConnection = (
  connection: Connection,
): RedactedConnection => ({
  ...connection,
  configRoot: { kind: connection.configRoot.kind },
});
export const redactConnectionResult = (
  result: ConnectionResult,
): RedactedConnectionResult =>
  result.method === "connection.list"
    ? { ...result, items: result.items.map(redactConnection) }
    : { ...result, connection: redactConnection(result.connection) };

export const isConnectionResult = (result: {
  readonly command: string;
}): result is CliConnectionResult => result.command.startsWith("connection.");

/** `5h`, `week`, or `week fable` for a model-scoped weekly window. */
const windowLabel = (window: ConnectionUsage["windows"][number]): string => {
  if (window.kind === "session") return "5h";
  if (window.kind !== "weekly") return window.id.replaceAll("_", "-");
  const model = window.id.replace(/^seven_day_?/u, "").replaceAll("_", " ");
  return model === "" || window.id === "primary" || window.id === "secondary"
    ? "week"
    : `week ${model}`;
};

const resetText = (resetsAt: string | undefined): string =>
  resetsAt === undefined ? "" : ` resets ${resetsAt.slice(0, 16)}Z`;

/** `5h 42% resets 2026-10-01T15:00Z, week 12%, 1 reset credit` */
export const describeUsage = (usage: ConnectionUsage): string => {
  if (usage.unavailable !== undefined)
    return `usage unavailable: ${usage.unavailable.message ?? usage.unavailable.reason}`;
  const windows = usage.windows.map(
    (window) =>
      `${windowLabel(window)} ${String(Math.round(window.usedPercent))}%${resetText(window.resetsAt)}`,
  );
  const credits = usage.resetCredits?.availableCount ?? 0;
  const parts = [
    ...(usage.account?.plan === undefined ? [] : [usage.account.plan]),
    ...windows,
    ...(credits > 0
      ? [`${String(credits)} reset credit${credits === 1 ? "" : "s"}`]
      : []),
  ];
  return parts.length === 0 ? "no usage windows" : parts.join(", ");
};

const describe = (connection: RedactedConnection): string => {
  const limited =
    connection.limitedUntil === null
      ? ""
      : ` limited-until=${connection.limitedUntil}`;
  const usage =
    connection.usage === undefined
      ? ""
      : `\n  ${describeUsage(connection.usage)}`;
  return `${connection.connectionId} ${connection.name} ${connection.executor} ${connection.state} sessions<=${String(connection.maxConcurrentSessions)} revision=${connection.revision} root=${connection.configRoot.kind}${limited}${usage}`;
};

const describeLogin = (login: ConnectionLoginStartResult["login"]): string =>
  login.authUrl === undefined
    ? `Open ${login.verificationUrl ?? ""} and enter ${login.userCode ?? ""} before ${login.expiresAt}.`
    : `Open ${login.authUrl} before ${login.expiresAt}.`;

const prefixFor = (method: RedactedConnectionResult["method"]): string => {
  if (method === "connection.add") return "Added and signed in: ";
  return method === "connection.login" ? "Signed in: " : "";
};

export const formatConnectionResult = ({
  result,
}: CliConnectionResult): string => {
  if (result.method === "connection.list") {
    const lines = result.items.map(describe);
    if (result.nextCursor !== undefined)
      lines.push(`next: --after ${result.nextCursor}`);
    return `${lines.length === 0 ? "No connections." : lines.join("\n")}\n`;
  }
  const prefix = prefixFor(result.method);
  const login =
    result.method === "connection.login.start"
      ? `\n${describeLogin(result.login)}`
      : "";
  return `${prefix}${describe(result.connection)}${login}\n`;
};
