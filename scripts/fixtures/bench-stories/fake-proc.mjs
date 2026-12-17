import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in for Linux's `/proc`, as far as `listeningSockets` reads it:
 * each process's parent in `<pid>/stat`, its sockets as `fd/<n>` links to
 * `socket:[<inode>]`, and the network namespace's listening TCP sockets in
 * the first process's `net/tcp` and `net/tcp6`, as the kernel writes them.
 *
 * @typedef {Readonly<{ parent: number; pid: number; sockets: ReadonlyArray<string> }>} FakeProcess a process, its parent and the `<address>:<port>` sockets it listens on, IPv6 in brackets
 */

/** Two hex digits of a byte. @param {number} byte */
const hexOf = (byte) => byte.toString(16).toUpperCase().padStart(2, "0");

/** The colon-separated groups of half an IPv6 address. @param {string} text @returns {string[]} */
const groupsOf = (text) => (text === "" ? [] : text.split(":"));

/** The 16 bytes of an IPv6 address. @param {string} address */
const ipv6Bytes = (address) => {
  const [head = "", tail] = address.split("::");
  const missing = 8 - groupsOf(head).length - groupsOf(tail ?? "").length;
  const all = [
    ...groupsOf(head),
    ...Array.from({ length: tail === undefined ? 0 : missing }, () => "0"),
    ...groupsOf(tail ?? ""),
  ];
  return all.flatMap((group) => {
    const value = Number.parseInt(group, 16);
    return [Math.floor(value / 256), value % 256];
  });
};

/**
 * One socket as `/proc/net/tcp` or `tcp6` writes its local address: each
 * 32-bit word least significant byte first, then the port in hex.
 * @param {string} socket @returns {readonly ["tcp" | "tcp6", string]}
 */
const localOf = (socket) => {
  const at = socket.lastIndexOf(":");
  const [host, port] = [socket.slice(0, at), Number(socket.slice(at + 1))];
  const portHex = port.toString(16).toUpperCase().padStart(4, "0");
  if (!host.startsWith("["))
    return [
      "tcp",
      `${host.split(".").map(Number).toReversed().map(hexOf).join("")}:${portHex}`,
    ];
  const bytes = ipv6Bytes(host.slice(1, -1));
  const words = [0, 4, 8, 12].map((start) =>
    bytes
      .slice(start, start + 4)
      .toReversed()
      .map(hexOf)
      .join(""),
  );
  return ["tcp6", `${words.join("")}:${portHex}`];
};

/** The first socket inode the stand-in hands out. */
const FIRST_INODE = 7001;
/** The header line of `/proc/net/tcp` and `tcp6`. */
const HEADER = "  sl  local_address rem_address   st";

/**
 * The listening rows of `/proc/net/tcp` and `tcp6` for `sockets`, the nth
 * socket holding inode `FIRST_INODE + n`.
 * @param {ReadonlyArray<string>} sockets
 */
const tablesOf = (sockets) => {
  const rows = sockets.map((socket, index) => {
    const [table, local] = localOf(socket);
    const remote = table === "tcp" ? "00000000:0000" : `${"0".repeat(32)}:0000`;
    const inode = String(FIRST_INODE + index);
    return {
      line: `${local} ${remote} 0A 00000000:00000000 00:00000000 00000000 1000 0 ${inode} 1`,
      table,
    };
  });
  /** @param {"tcp" | "tcp6"} table */
  const text = (table) =>
    [
      HEADER,
      ...rows
        .filter((row) => row.table === table)
        .map(({ line }, index) => `${String(index)}: ${line}`),
      "",
    ].join("\n");
  return { tcp: text("tcp"), tcp6: text("tcp6") };
};

/**
 * Writes one process: its parent, a file descriptor for each of its
 * sockets, the first of them holding inode `first`, and the namespace's
 * tables.
 * @param {string} root @param {FakeProcess & Readonly<{ first: number }>} process @param {Readonly<Record<"tcp" | "tcp6", string>>} tables
 */
const writeProcess = (root, { first, parent, pid, sockets }, tables) => {
  const folder = join(root, String(pid));
  mkdirSync(join(folder, "fd"), { recursive: true });
  mkdirSync(join(folder, "net"), { recursive: true });
  writeFileSync(
    join(folder, "stat"),
    `${String(pid)} (node) S ${String(parent)} 0 0\n`,
  );
  sockets.forEach((_, index) => {
    symlinkSync(
      `socket:[${String(first + index)}]`,
      join(folder, "fd", String(index + 10)),
    );
  });
  writeFileSync(join(folder, "net", "tcp"), tables.tcp);
  writeFileSync(join(folder, "net", "tcp6"), tables.tcp6);
};

/**
 * Writes a stand-in `/proc` under `root`: `processes` with their sockets,
 * and `foreign` sockets no process of theirs holds.
 * @param {string} root @param {ReadonlyArray<FakeProcess>} processes
 * @param {ReadonlyArray<string>} [foreign]
 */
export const writeProc = (root, processes, foreign = []) => {
  const tables = tablesOf([
    ...processes.flatMap(({ sockets }) => sockets),
    ...foreign,
  ]);
  processes.reduce((first, each) => {
    writeProcess(root, { ...each, first }, tables);
    return first + each.sockets.length;
  }, FIRST_INODE);
  return root;
};
