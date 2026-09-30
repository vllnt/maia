import type {
  Connection,
  ConnectionCapacitySetResult,
  ConnectionCreateResult,
  ConnectionListResult,
  ConnectionShowResult,
  ConnectionStateSetResult,
} from "@maiaos/sdk";

export type ConnectionResult =
  | ConnectionCapacitySetResult
  | ConnectionCreateResult
  | ConnectionListResult
  | ConnectionShowResult
  | ConnectionStateSetResult;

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
  | RedactedSingle<ConnectionShowResult>
  | RedactedSingle<ConnectionStateSetResult>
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
): RedactedConnectionResult =>
  result.method === "connection.list"
    ? { ...result, items: result.items.map(redactConnection) }
    : { ...result, connection: redactConnection(result.connection) };

export const isConnectionResult = (result: {
  readonly command: string;
}): result is CliConnectionResult => result.command.startsWith("connection.");

const describe = (connection: RedactedConnection): string => {
  const limited =
    connection.limitedUntil === null
      ? ""
      : ` limited-until=${connection.limitedUntil}`;
  return `${connection.connectionId} ${connection.name} ${connection.executor} ${connection.state} sessions<=${String(connection.maxConcurrentSessions)} revision=${connection.revision} root=${connection.configRoot.kind}${limited}`;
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
  const prefix = result.method === "connection.login" ? "Signed in: " : "";
  return `${prefix}${describe(result.connection)}\n`;
};
