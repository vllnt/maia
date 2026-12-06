import {
  type Connection,
  type ConnectionCapacitySetResult,
  type ConnectionCreateResult,
  type ConnectionGatewayCreateResult,
  type ConnectionListResult,
  type ConnectionLoginCompleteResult,
  type ConnectionLoginStartResult,
  type ConnectionModelsListResult,
  type ConnectionShowResult,
  type ConnectionStateSetResult,
  type ConnectionUsage,
  type ConnectionUsageShowResult,
  EXECUTOR_IDS,
} from "@maiaos/sdk";

import { formatRows, withNextPage } from "../../command-line/emit/index.js";

export type ConnectionResult =
  | ConnectionCapacitySetResult
  | ConnectionCreateResult
  | ConnectionGatewayCreateResult
  | ConnectionListResult
  | ConnectionLoginCompleteResult
  | ConnectionLoginStartResult
  | ConnectionModelsListResult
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
type RedactedConnectionResult =
  | ConnectionModelsListResult
  | (Omit<ConnectionListResult, "items"> & {
      readonly items: readonly RedactedConnection[];
    })
  | RedactedSingle<ConnectionCapacitySetResult>
  | RedactedSingle<ConnectionCreateResult>
  | RedactedSingle<ConnectionGatewayCreateResult>
  | RedactedSingle<ConnectionLoginCompleteResult>
  | RedactedSingle<ConnectionLoginStartResult>
  | RedactedSingle<ConnectionShowResult>
  | RedactedSingle<ConnectionStateSetResult>
  | RedactedSingle<ConnectionUsageShowResult>
  | {
      readonly connection: RedactedConnection;
      readonly method: "connection.login";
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
): RedactedConnectionResult => {
  if (result.method === "connection.models.list") return result;
  return result.method === "connection.list"
    ? { ...result, items: result.items.map(redactConnection) }
    : { ...result, connection: redactConnection(result.connection) };
};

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

export const describeConnection = (connection: RedactedConnection): string => {
  const limited =
    connection.limitedUntil === null
      ? ""
      : ` limited-until=${connection.limitedUntil}`;
  const usage =
    connection.usage === undefined
      ? ""
      : `\n  ${describeUsage(connection.usage)}`;
  const gateway =
    connection.gateway === undefined
      ? ""
      : ` gateway=${connection.gateway.baseUrl}${connection.gateway.keyEnv === undefined ? "" : ` key=env:${connection.gateway.keyEnv}`}`;
  const endpoint =
    connection.endpoint === undefined
      ? ""
      : ` endpoint=${connection.endpoint.host} key=${connection.endpoint.credential}`;
  return `${connection.connectionId} ${connection.name} ${connection.executor} ${connection.state} sessions<=${String(connection.maxConcurrentSessions)} revision=${connection.revision} root=${connection.configRoot.kind}${endpoint}${gateway}${limited}${usage}`;
};

/** What the person opens, and for Claude Code's pasted code, the command that takes the code the page shows. */
const describeLogin = (
  login: ConnectionLoginStartResult["login"],
  connection: RedactedConnection,
): string => {
  if (login.authUrl === undefined)
    return `Open ${login.verificationUrl ?? ""} and enter ${login.userCode ?? ""} before ${login.expiresAt}.`;
  const open = `Open ${login.authUrl} before ${login.expiresAt}.`;
  return connection.executor === EXECUTOR_IDS.claudeCode
    ? `${open}\nThen run this and paste the code the page shows at its hidden prompt:\n  maia connection login complete ${connection.connectionId} --login ${login.loginId} --expected-revision ${connection.revision} --code-stdin`
    : open;
};

/** One model id per line, then what the bounded read left out. */
const describeModels = (result: ConnectionModelsListResult): string => {
  const lines = result.models.map((model) =>
    model.displayName === undefined
      ? model.id
      : `${model.id}  ${model.displayName}`,
  );
  const notes = [
    ...(result.truncated ? ["the list has more models"] : []),
    ...(result.omitted > 0
      ? [`${String(result.omitted)} entries without a usable id`]
      : []),
  ];
  return `${[
    ...(lines.length === 0 ? ["No models."] : lines),
    ...(notes.length === 0 ? [] : [`(${notes.join("; ")})`]),
  ].join("\n")}\n`;
};

const prefixFor = (method: RedactedConnectionResult["method"]): string => {
  return method === "connection.login" || method === "connection.login.complete"
    ? "Signed in: "
    : "";
};

/** A table of accounts, then where the next page starts. */
const formatConnectionList = (
  result: Extract<
    RedactedConnectionResult,
    { readonly method: "connection.list" }
  >,
): string =>
  withNextPage(
    formatRows(
      result.items,
      (connection) =>
        `${connection.connectionId}\t${connection.name}\t${connection.executor}\t${connection.state}\t${String(connection.maxConcurrentSessions)}\t${connection.limitedUntil ?? "-"}`,
      {
        empty: "No connections.",
        headers: [
          "CONNECTION",
          "NAME",
          "EXECUTOR",
          "STATE",
          "SESSIONS",
          "LIMITED UNTIL",
        ],
      },
    ),
    result.nextCursor,
  );

export const formatConnectionResult = ({
  result,
}: CliConnectionResult): string => {
  if (result.method === "connection.models.list") return describeModels(result);
  if (result.method === "connection.list") return formatConnectionList(result);
  const prefix = prefixFor(result.method);
  const login =
    result.method === "connection.login.start"
      ? `\n${describeLogin(result.login, result.connection)}`
      : "";
  const receipt =
    result.method === "connection.login.complete"
      ? `\nReceipt ${result.receipt.receiptId}.`
      : "";
  return `${prefix}${describeConnection(result.connection)}${login}${receipt}\n`;
};
