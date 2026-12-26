import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createServer } from "node:net";

// Linux evidence of the sockets a process listens on, this one unless a pid is
// given: the socket inodes in /proc/<pid>/fd, matched to the LISTEN rows of
// /proc/net/tcp and tcp6.

const LISTEN_STATE = "0A";
const IPV6_WILDCARD = "0".repeat(32);
const IPV6_LOOPBACK = `${"0".repeat(24)}01000000`;

const ipv4 = (hex: string): string =>
  [6, 4, 2, 0]
    .map((index) => Number.parseInt(hex.slice(index, index + 2), 16))
    .join(".");

const ipv6 = (hex: string): string => {
  if (hex === IPV6_WILDCARD) return "[::]";
  return hex === IPV6_LOOPBACK ? "[::1]" : `[v6:${hex}]`;
};

const ownedSocketInodes = (owner: string): ReadonlySet<string> =>
  new Set(
    readdirSync(`/proc/${owner}/fd`).flatMap((descriptor) => {
      try {
        const inode = /^socket:\[(\d+)\]$/u.exec(
          readlinkSync(`/proc/${owner}/fd/${descriptor}`),
        )?.[1];
        return inode === undefined ? [] : [inode];
      } catch {
        // The descriptor closed between the listing and the read.
        return [];
      }
    }),
  );

const listenRows = (
  table: string,
  decode: (hex: string) => string,
  owned: ReadonlySet<string>,
): readonly string[] =>
  readFileSync(table, "utf8")
    .split("\n")
    .slice(1)
    .flatMap((row) => {
      const columns = row.trim().split(/\s+/u);
      const [address = "", port = ""] = (columns[1] ?? "").split(":");
      return columns[3] === LISTEN_STATE && owned.has(columns[9] ?? "")
        ? [`${decode(address)}:${String(Number.parseInt(port, 16))}`]
        : [];
    });

/** Every `address:port` this process, or the one with the given pid, listens on, in sorted order. */
export const listeningAddresses = (pid?: number): readonly string[] => {
  const owned = ownedSocketInodes(pid === undefined ? "self" : String(pid));
  return [
    ...listenRows("/proc/net/tcp", ipv4, owned),
    ...listenRows("/proc/net/tcp6", ipv6, owned),
  ].sort();
};

/** The listeners present now that `before` lacks. */
export const listenersSince = (before: readonly string[]): readonly string[] =>
  listeningAddresses().filter((address) => !before.includes(address));

/** A free port on the address, for a listener the test closes. */
export const freePort = (address: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen({ host: address, port: 0 }, () => {
      const bound = probe.address();
      const port = typeof bound === "object" && bound !== null ? bound.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
