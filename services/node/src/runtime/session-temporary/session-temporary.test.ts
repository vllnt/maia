import { describe, expect, it } from "vitest";

import {
  installedRuntimeDirectory,
  sandboxSocketBytes,
  sessionTemporaryDirectory,
  sessionTemporaryFolders,
  sessionTemporaryRoot,
  UNIX_SOCKET_PATH_BYTES,
} from "./index.js";

const hash = "0123456789abcdef";
const sessionId = `session_${"a".repeat(32)}`;
/** No owner: the layout beside the runtime folder, whatever its length. */
const owner = "none";

/** A runtime directory whose Claude socket path has the given length in bytes. */
const runtimeDirectoryOfSocketBytes = (bytes: number, filler = "x"): string => {
  const base = `/${filler}/maia/${hash}`;
  const excess =
    bytes - sandboxSocketBytes({ owner, runtimeDirectory: base, sessionId });
  return `/${filler.repeat(1 + excess)}/maia/${hash}`;
};

const bytes = (rootLength: number): number =>
  sandboxSocketBytes({
    owner,
    runtimeDirectory: installedRuntimeDirectory("/".padEnd(rootLength, "r")),
    sessionId,
  });

describe("sessionTemporaryDirectory", () => {
  it("sits beside the runtime directory, never inside it", () => {
    const runtimeDirectory = `/run/user/1000/maia/${hash}`;
    const folder = sessionTemporaryDirectory({ runtimeDirectory, sessionId });
    expect(folder).toMatch(
      new RegExp(`^/run/user/1000/maia/ct/${hash}/[\\da-f]{12}$`, "u"),
    );
    expect(folder.startsWith(`${runtimeDirectory}/`)).toBe(false);
  });

  it("is stable for a Session and distinct per Session and per profile", () => {
    const input = { runtimeDirectory: `/r/maia/${hash}`, sessionId };
    expect(sessionTemporaryDirectory(input)).toBe(
      sessionTemporaryDirectory(input),
    );
    expect(
      sessionTemporaryDirectory({ ...input, sessionId: "session_other" }),
    ).not.toBe(sessionTemporaryDirectory(input));
    expect(
      sessionTemporaryDirectory({
        ...input,
        runtimeDirectory: "/r/maia/fedcba9876543210",
      }),
    ).not.toBe(sessionTemporaryDirectory(input));
  });
});

describe("sessionTemporaryRoot", () => {
  it("holds the folders of every Session and every profile of a runtime root", () => {
    const root = sessionTemporaryRoot(`/r/maia/${hash}`, { owner });
    expect(root).toBe("/r/maia/ct");
    [`/r/maia/${hash}`, "/r/maia/fedcba9876543210"].forEach(
      (runtimeDirectory) => {
        expect(
          sessionTemporaryDirectory({ runtimeDirectory, sessionId }).startsWith(
            `${root}/`,
          ),
        ).toBe(true);
      },
    );
  });
});

describe("sandboxSocketBytes", () => {
  it("measures the full socket path", () => {
    const runtimeDirectory = `/r/maia/${hash}`;
    const folder = sessionTemporaryDirectory({ runtimeDirectory, sessionId });
    expect(sandboxSocketBytes({ runtimeDirectory, sessionId })).toBe(
      Buffer.byteLength(folder) + "/claude-socks-0000000000000000.sock".length,
    );
  });

  it("accepts exactly 107 bytes and counts 108 as too long", () => {
    const fits = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES);
    const over = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES + 1);
    expect(
      sandboxSocketBytes({ owner, runtimeDirectory: fits, sessionId }),
    ).toBe(107);
    expect(
      sandboxSocketBytes({ owner, runtimeDirectory: over, sessionId }),
    ).toBe(108);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const ascii = `/ab/maia/${hash}`;
    const wide = `/éé/maia/${hash}`;
    expect(
      sandboxSocketBytes({ runtimeDirectory: wide, sessionId }) -
        sandboxSocketBytes({ runtimeDirectory: ascii, sessionId }),
    ).toBe(2);
  });

  it("follows the runtime root alone, whatever the state folder is", () => {
    const short = sandboxSocketBytes({
      runtimeDirectory: `/run/user/1000/maia/${hash}`,
      sessionId,
    });
    expect(short).toBe(
      Buffer.byteLength(`/run/user/1000/maia/ct/${hash}/`) + 12 + 35,
    );
  });
});

describe("installedRuntimeDirectory", () => {
  it("gives the default remote root 92 bytes of socket path, with room to spare", () => {
    const runtimeDirectory = installedRuntimeDirectory("/home/example/.maia");
    expect(sandboxSocketBytes({ runtimeDirectory, sessionId })).toBe(
      "/home/example/.maia".length + 77,
    );
  });

  it("keeps the folder beside a root of 30 bytes and not beside one of 31", () => {
    expect(bytes(30)).toBeLessThanOrEqual(UNIX_SOCKET_PATH_BYTES);
    expect(bytes(31)).toBeGreaterThan(UNIX_SOCKET_PATH_BYTES);
  });
});

describe("the short per-user fallback", () => {
  const long = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES + 1);
  const fits = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES);

  it("moves the root to /tmp/maia-<uid> when the runtime folder would push a socket past 107 bytes", () => {
    const root = sessionTemporaryRoot(long, { owner: 1001 });
    expect(root).toMatch(/^\/tmp\/maia-1001\/ct-[\da-f]{12}$/u);
    expect(
      sandboxSocketBytes({ owner: 1001, runtimeDirectory: long, sessionId }),
    ).toBeLessThanOrEqual(UNIX_SOCKET_PATH_BYTES);
    const folder = sessionTemporaryDirectory({
      owner: 1001,
      runtimeDirectory: long,
      sessionId,
    });
    expect(folder.startsWith(`${root}/${hash}/`)).toBe(true);
  });

  it("keeps the root beside a runtime folder that fits, and has no fallback without a user", () => {
    expect(sessionTemporaryRoot(fits, { owner: 1001 })).toBe(
      sessionTemporaryRoot(fits, { owner: "none" }),
    );
    expect(sessionTemporaryRoot(long, { owner: "none" })).toBe(
      `${long.slice(0, long.lastIndexOf("/"))}/ct`,
    );
  });

  it("keeps runtime roots and users apart", () => {
    const other = long.replace(/^\/x/u, "/y");
    expect(sessionTemporaryRoot(other, { owner: 1001 })).not.toBe(
      sessionTemporaryRoot(long, { owner: 1001 }),
    );
    expect(sessionTemporaryRoot(long, { owner: 1002 })).toMatch(
      /^\/tmp\/maia-1002\/ct-/u,
    );
  });

  it("readies the per-user folder first, then the root, the profile's and the Session's", () => {
    const input = { owner: 1001, runtimeDirectory: long, sessionId };
    const folder = sessionTemporaryDirectory(input);
    const root = sessionTemporaryRoot(long, { owner: 1001 });
    expect(sessionTemporaryFolders(input)).toEqual([
      "/tmp/maia-1001",
      root,
      `${root}/${hash}`,
      folder,
    ]);
    const near = { owner: 1001, runtimeDirectory: fits, sessionId };
    expect(sessionTemporaryFolders(near)).toEqual([
      sessionTemporaryRoot(fits, { owner: 1001 }),
      `${sessionTemporaryRoot(fits, { owner: 1001 })}/${hash}`,
      sessionTemporaryDirectory(near),
    ]);
  });
});
