import { readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";

import { Duration, Effect, Option } from "effect";

/** Answers whether nothing listens on a TCP port right now. It never fails. */
export type PortBindProbe = (port: number) => Effect.Effect<boolean>;

/** A loopback connect answers at once; a listener with a full backlog may not. */
const CONNECT_DEADLINE = Duration.millis(250);

/** A host without that address family cannot have a listener on it. */
const absentFamilyCodes = new Set([
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
  "ENETUNREACH",
]);

const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

/**
 * Free on that address when the system refuses the connect. A listener on
 * the wildcard or on the loopback accepts it; any other outcome counts as
 * in use.
 */
const connectRefused = (port: number, host: string): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(false));
    });
    socket.once("error", (error) => {
      const code = errorCode(error);
      resume(
        Effect.succeed(code === "ECONNREFUSED" || absentFamilyCodes.has(code)),
      );
    });
    return Effect.sync(() => {
      socket.destroy();
    });
  }).pipe(
    Effect.timeoutOption(CONNECT_DEADLINE),
    Effect.map(Option.getOrElse(() => false)),
  );

/**
 * libuv sets SO_REUSEADDR, so on macOS a wildcard or IPv6 bind succeeds
 * beside a loopback listener; the exact IPv4 loopback bind fails there.
 */
const loopbackBinds = (port: number): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    server.once("error", () => {
      resume(Effect.succeed(false));
    });
    server.listen({ exclusive: true, host: "127.0.0.1", port }, () => {
      server.close(() => {
        resume(Effect.succeed(true));
      });
    });
    return Effect.sync(() => {
      server.close();
    });
  });

const LISTEN_STATE = "0A";

/** Local ports in LISTEN state from one `/proc/net/tcp` table. */
export const listeningPortsFromProcTable = (
  table: string,
): ReadonlySet<number> =>
  new Set(
    table
      .split("\n")
      .slice(1)
      .map((line) => line.trim().split(/\s+/u))
      .filter((fields) => fields[3] === LISTEN_STATE)
      .map((fields) => Number.parseInt(fields[1]?.split(":")[1] ?? "", 16)),
  );

const readProcTable = (path: string): Effect.Effect<string> =>
  Effect.tryPromise(() => readFile(path, "utf8")).pipe(
    Effect.orElseSucceed(() => ""),
  );

/** On Linux, any listener on the port, whatever its address; elsewhere, none known. */
const absentFromListenTables = (port: number): Effect.Effect<boolean> =>
  process.platform === "linux"
    ? Effect.all([
        readProcTable("/proc/net/tcp"),
        readProcTable("/proc/net/tcp6"),
      ]).pipe(
        Effect.map(
          (tables) =>
            !tables.some((table) =>
              listeningPortsFromProcTable(table).has(port),
            ),
        ),
      )
    : Effect.succeed(true);

const checks: readonly ((port: number) => Effect.Effect<boolean>)[] = [
  (port) => connectRefused(port, "127.0.0.1"),
  (port) => connectRefused(port, "::1"),
  loopbackBinds,
  absentFromListenTables,
];

/** The real probe: a port is free when every check agrees, stopping at the first that disagrees. */
export const probePortFree: PortBindProbe = (port) =>
  Effect.reduce(
    checks,
    () => true,
    (free, check) => (free ? check(port) : Effect.succeed(false)),
  );
