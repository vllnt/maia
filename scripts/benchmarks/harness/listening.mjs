import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

import { processTree } from "./measure-node.mjs";

/**
 * Where a process and its descendants listen, from the operating system's
 * own socket table: the TCP sockets in `LISTEN` state (`0A`) in
 * `/proc/<pid>/net/tcp` and `tcp6` whose inode one of their file
 * descriptors holds. Linux alone has it; `proc` lets a test give a
 * stand-in tree.
 */

/** The socket inodes a process's file descriptors hold. @param {string} proc @param {number} pid */
const socketInodes = (proc, pid) => {
  const folder = join(proc, String(pid), "fd");
  try {
    return readdirSync(folder).flatMap((fd) => {
      try {
        const inode = /^socket:\[(\d+)\]$/u.exec(
          readlinkSync(join(folder, fd)),
        )?.[1];
        return inode === undefined ? [] : [inode];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
};

/** An IPv4 address as `/proc` writes it: eight hex digits, least significant byte first. @param {string} hex */
const ipv4Of = (hex) =>
  [6, 4, 2, 0]
    .map((index) => Number.parseInt(hex.slice(index, index + 2), 16))
    .join(".");

/**
 * An IPv6 address as `/proc` writes it: four 32-bit words, each least
 * significant byte first; the longest run of zero groups becomes `::`.
 * @param {string} hex
 */
const ipv6Of = (hex) => {
  const bytes = [0, 1, 2, 3].flatMap((word) =>
    [6, 4, 2, 0].map((index) =>
      hex.slice(word * 8 + index, word * 8 + index + 2),
    ),
  );
  const groups = [0, 1, 2, 3, 4, 5, 6, 7].map((group) =>
    Number.parseInt(
      `${bytes[group * 2] ?? ""}${bytes[group * 2 + 1] ?? ""}`,
      16,
    ).toString(16),
  );
  const runs = [...groups.join(":").matchAll(/(?:^|:)0(?::0)+(?::|$)/gu)];
  const longest = runs.toSorted((a, b) => b[0].length - a[0].length)[0];
  return longest === undefined
    ? groups.join(":")
    : groups.join(":").replace(longest[0], "::");
};

/**
 * The listening sockets of one table, by inode: `<address>:<port>`, with
 * an IPv6 address in brackets.
 * @param {string} proc @param {number} pid @param {"tcp" | "tcp6"} table
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
const listeningIn = (proc, pid, table) => {
  let text = "";
  try {
    text = readFileSync(join(proc, String(pid), "net", table), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const fields = line.trim().split(/\s+/u);
      const [address = "", port = ""] = (fields[1] ?? "").split(":");
      const inode = fields[9];
      if (fields[3] !== "0A" || inode === undefined) return [];
      const host = table === "tcp" ? ipv4Of(address) : `[${ipv6Of(address)}]`;
      return [[inode, `${host}:${String(Number.parseInt(port, 16))}`]];
    });
};

/**
 * Every TCP address a process and its descendants listen on, sorted.
 * @param {number} pid @param {string} [proc] @returns {string[]}
 */
export const listeningSockets = (pid, proc = "/proc") => {
  const held = new Set(
    processTree(pid, proc).flatMap((each) => socketInodes(proc, each)),
  );
  return [
    ...new Set(
      [...listeningIn(proc, pid, "tcp"), ...listeningIn(proc, pid, "tcp6")]
        .filter(([inode]) => held.has(inode))
        .map(([, address]) => address),
    ),
  ].toSorted();
};
